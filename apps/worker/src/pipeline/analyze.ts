import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import {
  MEDIA_LIMITS,
  STORAGE_KEYS,
  type AnalyzeJobPayload,
  type AsrProviderSnapshot,
  type ProjectLanguage,
  type SilenceInterval,
  type TranscriptSegment,
  type TranscriptWord,
} from '@clipper/shared';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { WorkerStorage } from '../storage.js';
import { emitProjectProgress } from '../services/progress.js';
import {
  detectSilenceIntervals,
  probeAudioMetadata,
  transcodeForAsr,
} from '../media/ffmpeg.js';
import { generateWaveformPeaks } from '../media/waveform.js';
import { ASRProviderManager } from '../adapters/asr/index.js';
import { createLlmAdapter } from '../adapters/llm/index.js';
import {
  resolveUserAiCredentials,
  resolveUserLlmCredentials,
} from '../services/ai-credentials.js';
import { buildIndexedSegments } from './segmenter.js';
import { mapAndSnapHighlights } from './snapper.js';
import { audioMimeForExt, downloadAudioFromUrl } from '../media/ytdlp.js';

interface ProjectDbRow {
  id: string;
  user_id: string;
  title: string;
  original_filename: string;
  source_storage_key: string;
  source_url: string | null;
  file_size_bytes: string;
  language: ProjectLanguage;
  target_clip_min_sec: number;
  target_clip_max_sec: number;
  duration_seconds: string | null;
  silence_intervals: SilenceInterval[] | null;
  asr_provider_snapshot: AsrProviderSnapshot | null;
}

interface ExistingTranscriptRow {
  provider: string;
  model: string;
  detected_language: string | null;
  words: TranscriptWord[];
  segments: TranscriptSegment[];
}

export interface AnalyzeContext {
  config: WorkerConfig;
  pool: DbPool;
  redisPublisher: Redis;
  storage: WorkerStorage;
}

export async function runAnalyzePipeline(
  ctx: AnalyzeContext,
  payload: AnalyzeJobPayload,
  jobId: string,
  attempt = 1,
): Promise<void> {
  const { config, pool, redisPublisher, storage } = ctx;
  const { projectId } = payload;

  const projectResult = await pool.query<ProjectDbRow>(
    `SELECT
       id,
       user_id,
       title,
       original_filename,
       source_storage_key,
       source_url,
       file_size_bytes,
       language,
       target_clip_min_sec,
       target_clip_max_sec,
       duration_seconds,
       silence_intervals,
       asr_provider_snapshot
     FROM projects
     WHERE id = $1
     LIMIT 1`,
    [projectId],
  );

  const project = projectResult.rows[0];
  if (!project) {
    throw new UnrecoverableError(`Project ${projectId} no longer exists.`);
  }

  // Reuse an already-saved transcript when explicitly requested OR on automatic retries
  // so LLM failures never force another long Faster-Whisper / ASR run.
  let reusableTranscript: ExistingTranscriptRow | null = null;
  if (payload.reuseTranscript || attempt > 1) {
    const existingRes = await pool.query<ExistingTranscriptRow>(
      `SELECT provider, model, detected_language, words, segments
       FROM transcripts
       WHERE project_id = $1
       LIMIT 1`,
      [projectId],
    );
    const candidate = existingRes.rows[0];
    if (
      candidate &&
      project.duration_seconds !== null &&
      Array.isArray(candidate.words) &&
      candidate.words.length > 0 &&
      Array.isArray(candidate.segments) &&
      candidate.segments.length > 0
    ) {
      reusableTranscript = candidate;
    }
  }

  let llmCredentials;
  let durationSeconds: number;
  let silenceIntervals: SilenceInterval[];
  let words: TranscriptWord[];
  let segments: TranscriptSegment[];
  let jobTempDir: string | null = null;

  if (reusableTranscript) {
    // Only LLM credentials are needed when skipping Stage 1 & Stage 2.
    llmCredentials = await resolveUserLlmCredentials(pool, config, project.user_id);
    durationSeconds = Number(project.duration_seconds);
    silenceIntervals = Array.isArray(project.silence_intervals) ? project.silence_intervals : [];
    words = reusableTranscript.words;
    segments = reusableTranscript.segments;
    console.log(
      JSON.stringify({
        event: 'analyze_reusing_transcript',
        projectId,
        attempt,
        explicitReuse: Boolean(payload.reuseTranscript),
        provider: reusableTranscript.provider,
        model: reusableTranscript.model,
        segmentCount: segments.length,
        wordCount: words.length,
      }),
    );
  } else {
    // Fail fast before heavy FFmpeg preprocessing if mandatory credentials are missing.
    const aiCredentials = await resolveUserAiCredentials(
      pool,
      config,
      project.user_id,
      project.asr_provider_snapshot,
    );
    llmCredentials = aiCredentials.llm;
    const asrManager = new ASRProviderManager(config, aiCredentials.asrSelection);

    jobTempDir = path.join(
      config.WORKER_TEMP_DIR,
      `analyze-${projectId}-${jobId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
    );
    await mkdir(jobTempDir, { recursive: true });

    try {
      // ----------------------------------------------------------------------
      // Stage 1: PREPROCESSING (download original, ffprobe, ASR copy, peaks, silence)
      // ----------------------------------------------------------------------
      await emitProjectProgress(pool, redisPublisher, {
        projectId,
        stage: 'PREPROCESSING',
        progressPercent: 10,
        message: 'Mengunduh audio asli dan memvalidasi metadata...',
      });

      let localSourcePath: string;
      // Only fetch from the remote URL on the very first attempt: a real
      // download updates file_size_bytes (>1), so retries reuse object storage.
      if (project.source_url && Number(project.file_size_bytes) <= 1) {
        // URL import: download remote media via yt-dlp, then re-upload the
        // original so all downstream exports cut from the full-quality source.
        const { filePath: downloadedPath } = await downloadAudioFromUrl({
          url: project.source_url,
          outputDir: jobTempDir,
          bin: config.YTDLP_BIN,
          timeoutSec: config.YTDLP_TIMEOUT_SEC,
        });
        const sourceExt = path.extname(downloadedPath).toLowerCase() || '.mp3';
        localSourcePath = path.join(jobTempDir, `original${sourceExt}`);
        await rename(downloadedPath, localSourcePath);

        const fileInfo = await stat(localSourcePath);
        if (fileInfo.size > MEDIA_LIMITS.MAX_UPLOAD_BYTES) {
          throw new UnrecoverableError(
            `Audio hasil unduhan (${fileInfo.size} byte) melebihi batas ${MEDIA_LIMITS.MAX_UPLOAD_BYTES} byte.`,
          );
        }

        const sourceKey = STORAGE_KEYS.sourceAudio(projectId, sourceExt);
        const contentType = audioMimeForExt(sourceExt);
        await storage.uploadFile({ key: sourceKey, filePath: localSourcePath, contentType });
        await pool.query(
          `UPDATE projects
           SET source_storage_key = $1,
               file_size_bytes = $2,
               mime_type = $3,
               original_filename = $4
           WHERE id = $5`,
          [sourceKey, fileInfo.size, contentType, path.basename(localSourcePath), projectId],
        );
      } else {
        const sourceExt = path.extname(project.source_storage_key).toLowerCase() || '.mp3';
        localSourcePath = path.join(jobTempDir, `original${sourceExt}`);
        await storage.downloadToFile(project.source_storage_key, localSourcePath);
      }

      let audioMeta;
      try {
        audioMeta = await probeAudioMetadata(localSourcePath);
      } catch (err) {
        throw new UnrecoverableError(
          `Invalid audio file: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      if (audioMeta.durationSeconds > config.MAX_DURATION_SECONDS) {
        throw new UnrecoverableError(
          `Durasi audio (${Math.round(audioMeta.durationSeconds)} detik) melebihi batas maksimal ${config.MAX_DURATION_SECONDS} detik.`,
        );
      }

      await emitProjectProgress(pool, redisPublisher, {
        projectId,
        stage: 'PREPROCESSING',
        progressPercent: 20,
        message: 'Membuat audio ASR ringan, waveform peaks, dan mendeteksi jeda hening...',
      });

      const localAsrPath = path.join(jobTempDir, `asr.${config.ASR_AUDIO_FORMAT}`);
      const localPeaksPath = path.join(jobTempDir, 'peaks.json');

      // Run transcoding, BBC audiowaveform peak extraction, and silencedetect in parallel.
      const [, waveformMeta, detectedSilences] = await Promise.all([
        transcodeForAsr({
          inputPath: localSourcePath,
          outputPath: localAsrPath,
          format: config.ASR_AUDIO_FORMAT,
          sampleRate: config.ASR_AUDIO_SAMPLE_RATE,
          channels: config.ASR_AUDIO_CHANNELS,
          bitrate: config.ASR_AUDIO_BITRATE,
        }),
        generateWaveformPeaks({
          inputPath: localSourcePath,
          outputJsonPath: localPeaksPath,
          pixelsPerSecond: config.WAVEFORM_PIXELS_PER_SECOND,
          bits: config.WAVEFORM_BITS,
        }),
        detectSilenceIntervals({
          inputPath: localSourcePath,
          noiseDb: config.SILENCE_NOISE_DB,
          minDurationSec: config.SILENCE_MIN_DURATION_SEC,
          totalDurationSec: audioMeta.durationSeconds,
        }),
      ]);

      durationSeconds = audioMeta.durationSeconds;
      silenceIntervals = detectedSilences;

      const asrKey = STORAGE_KEYS.asrAudio(projectId, config.ASR_AUDIO_FORMAT);
      const peaksKey = STORAGE_KEYS.waveformPeaks(projectId);

      await Promise.all([
        storage.uploadFile({
          key: asrKey,
          filePath: localAsrPath,
          contentType: config.ASR_AUDIO_FORMAT === 'ogg' ? 'audio/ogg' : 'audio/mpeg',
        }),
        storage.uploadFile({
          key: peaksKey,
          filePath: localPeaksPath,
          contentType: 'application/json',
        }),
      ]);

      await pool.query(
        `UPDATE projects
         SET duration_seconds = $1,
             asr_storage_key = $2,
             peaks_storage_key = $3,
             source_audio_meta = $4::jsonb,
             waveform_metadata = $5::jsonb,
             silence_intervals = $6::jsonb
         WHERE id = $7`,
        [
          durationSeconds,
          asrKey,
          peaksKey,
          JSON.stringify(audioMeta),
          JSON.stringify({ ...waveformMeta, durationSeconds }),
          JSON.stringify(silenceIntervals),
          projectId,
        ],
      );

      // ----------------------------------------------------------------------
      // Stage 2: TRANSCRIBING (ASR adapter with word-level timestamps)
      // ----------------------------------------------------------------------
      await emitProjectProgress(pool, redisPublisher, {
        projectId,
        stage: 'TRANSCRIBING',
        progressPercent: 40,
        message: `Mentranskrip audio menggunakan ${asrManager.providerName} (${asrManager.modelName})...`,
      });

      const asrResult = await asrManager.transcribe(
        {
          filePath: localAsrPath,
          format: config.ASR_AUDIO_FORMAT,
          language: project.language,
          tempDir: jobTempDir,
          durationSeconds,
          onChunkProgress: async (completed, total) => {
            if (total > 1) {
              const pct = 40 + Math.round((completed / total) * 25);
              await emitProjectProgress(pool, redisPublisher, {
                projectId,
                stage: 'TRANSCRIBING',
                progressPercent: pct,
                message: `Transkripsi bagian ${completed} dari ${total}...`,
              });
            }
          },
        },
        { projectId, attempt },
      );

      if (asrResult.words.length === 0) {
        throw new UnrecoverableError(
          'Transkripsi menghasilkan teks kosong. Pastikan audio mengandung percakapan yang jelas.',
        );
      }

      words = asrResult.words;
      segments = buildIndexedSegments(asrResult.words, {
        providerSegments: asrResult.segments,
      });

      // Upsert transcript so retries are 100% idempotent.
      await pool.query(
        `INSERT INTO transcripts (
           project_id,
           provider,
           model,
           detected_language,
           full_text,
           words,
           segments,
           raw_metadata
         )
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)
         ON CONFLICT (project_id) DO UPDATE SET
           provider = EXCLUDED.provider,
           model = EXCLUDED.model,
           detected_language = EXCLUDED.detected_language,
           full_text = EXCLUDED.full_text,
           words = EXCLUDED.words,
           segments = EXCLUDED.segments,
           raw_metadata = EXCLUDED.raw_metadata`,
        [
          projectId,
          asrResult.provider,
          asrResult.model,
          asrResult.detectedLanguage,
          asrResult.fullText,
          JSON.stringify(words),
          JSON.stringify(segments),
          JSON.stringify(asrResult.rawMetadata),
        ],
      );
    } finally {
      await rm(jobTempDir, { recursive: true, force: true }).catch(() => {
        // Best-effort cleanup
      });
    }
  }

  // ------------------------------------------------------------------------
  // Stage 3: ANALYZING (LLM adapter with anti-hallucination Segment-ID output)
  // ------------------------------------------------------------------------
  await emitProjectProgress(pool, redisPublisher, {
    projectId,
    stage: 'ANALYZING',
    progressPercent: 72,
    message: reusableTranscript
      ? `Menggunakan transkrip tersimpan (${segments.length} segmen). Menganalisis highlight dengan AI...`
      : `Menganalisis ${segments.length} segmen transkrip untuk menemukan highlight terbaik...`,
  });

  const llmAdapter = createLlmAdapter(config, llmCredentials);
  const llmResult = await llmAdapter.extractHighlights({
    segments,
    language: project.language,
    targetClipMinSec: project.target_clip_min_sec,
    targetClipMaxSec: project.target_clip_max_sec,
    projectTitle: project.title,
  });

  // ------------------------------------------------------------------------
  // Stage 4: SNAPPING (Segment-ID mapping + silencedetect + padding 0.35-0.45s)
  // ------------------------------------------------------------------------
  await emitProjectProgress(pool, redisPublisher, {
    projectId,
    stage: 'SNAPPING',
    progressPercent: 88,
    message: 'Memetakan Segment-ID ke word-level timestamp & menyelaraskan jeda hening...',
  });

  const snappedHighlights = mapAndSnapHighlights({
    candidates: llmResult.candidates,
    segments,
    words,
    silenceIntervals,
    options: {
      totalDurationSec: durationSeconds,
      paddingStartSec: config.SNAP_PADDING_START_SEC,
      paddingEndSec: config.SNAP_PADDING_END_SEC,
    },
  });

  if (snappedHighlights.length === 0) {
    throw new UnrecoverableError(
      'Tidak ada segmen highlight valid yang dapat dipetakan ke timestamp transkrip.',
    );
  }

  const llmMetadata = {
    provider: llmResult.provider,
    model: llmResult.model,
    promptVersion: llmResult.promptVersion,
    usage: llmResult.usage,
  };

  // Replace highlights atomically so retries never duplicate rows.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM highlights WHERE project_id = $1', [projectId]);

    for (const h of snappedHighlights) {
      await client.query(
        `INSERT INTO highlights (
           project_id,
           rank,
           start_segment_id,
           end_segment_id,
           title,
           summary,
           virality_score,
           reasoning,
           transcript_excerpt,
           raw_start_sec,
           raw_end_sec,
           snapped_start_sec,
           snapped_end_sec,
           user_start_sec,
           user_end_sec,
           snap_metadata,
           llm_metadata,
           is_selected
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10, $11, $12, $13, $14, $15, $16::jsonb, $17::jsonb, TRUE
         )`,
        [
          projectId,
          h.rank,
          h.startSegmentId,
          h.endSegmentId,
          h.title,
          h.summary,
          h.viralityScore,
          h.reasoning,
          h.transcriptExcerpt,
          h.rawStartSec,
          h.rawEndSec,
          h.snappedStartSec,
          h.snappedEndSec,
          h.userStartSec,
          h.userEndSec,
          JSON.stringify(h.snapMetadata),
          JSON.stringify(llmMetadata),
        ],
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // ------------------------------------------------------------------------
  // Stage 5: READY
  // ------------------------------------------------------------------------
  await emitProjectProgress(pool, redisPublisher, {
    projectId,
    stage: 'READY',
    progressPercent: 100,
    message: `Selesai! ${snappedHighlights.length} rekomendasi highlight siap ditinjau.`,
    payload: {
      highlightCount: snappedHighlights.length,
      durationSeconds,
      segmentCount: segments.length,
    },
  });
}
