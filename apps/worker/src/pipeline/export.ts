import { mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import type { Redis } from 'ioredis';
import { STORAGE_KEYS, type ExportJobPayload, type TranscriptWord } from '@clipper/shared';
import type { WorkerConfig } from '../config.js';
import type { DbPool } from '../db.js';
import type { WorkerStorage } from '../storage.js';
import { emitExportProgress } from '../services/progress.js';
import {
  createZipArchive,
  exportMasteredClip,
  sanitizeArchiveFilename,
  type ZipEntry,
} from '../media/exporter.js';
import { exportVerticalVideoClip } from '../media/video-exporter.js';

interface ExportDbRow {
  id: string;
  project_id: string;
  export_type: 'single' | 'batch_zip';
  format: 'mp3' | 'wav' | 'zip' | 'mp4';
  render_settings: {
    clipFormat?: 'mp3' | 'wav';
    targetLufs?: number;
    truePeakDb?: number;
    lra?: number;
    fadeMs?: number;
    outputFilename?: string;
  };
  source_storage_key: string;
}

interface HighlightCutRow {
  id: string;
  rank: number;
  title: string;
  user_start_sec: string;
  user_end_sec: string;
}

export interface ExportContext {
  config: WorkerConfig;
  pool: DbPool;
  redisPublisher: Redis;
  storage: WorkerStorage;
}

export async function runExportPipeline(
  ctx: ExportContext,
  payload: ExportJobPayload,
  jobId: string,
): Promise<void> {
  const { config, pool, redisPublisher, storage } = ctx;
  const { exportId, projectId, highlightIds } = payload;

  const exportResult = await pool.query<ExportDbRow>(
    `SELECT
       e.id,
       e.project_id,
       e.export_type,
       e.format,
       e.render_settings,
       p.source_storage_key
     FROM exports e
     INNER JOIN projects p ON p.id = e.project_id
     WHERE e.id = $1 AND e.project_id = $2
     LIMIT 1`,
    [exportId, projectId],
  );

  const exportRow = exportResult.rows[0];
  if (!exportRow) {
    throw new UnrecoverableError(`Export ${exportId} no longer exists.`);
  }

  const highlightsResult = await pool.query<HighlightCutRow>(
    `SELECT id, rank, title, user_start_sec, user_end_sec
     FROM highlights
     WHERE project_id = $1 AND id = ANY($2::uuid[])
     ORDER BY rank ASC`,
    [projectId, highlightIds],
  );

  if (highlightsResult.rows.length === 0) {
    throw new UnrecoverableError('Tidak ada highlight valid untuk diekspor.');
  }

  const settings = exportRow.render_settings ?? {};
  const singleFormat: 'mp3' | 'wav' | 'mp4' =
    exportRow.format === 'wav' ? 'wav' : exportRow.format === 'mp4' ? 'mp4' : 'mp3';
  const batchClipFormat: 'mp3' | 'wav' = settings.clipFormat === 'wav' ? 'wav' : 'mp3';

  const targetLufs = settings.targetLufs ?? config.EXPORT_TARGET_LUFS;
  const truePeakDb = settings.truePeakDb ?? config.EXPORT_TRUE_PEAK_DB;
  const lra = settings.lra ?? config.EXPORT_LRA;
  const fadeMs = settings.fadeMs ?? config.EXPORT_FADE_MS;

  const jobTempDir = path.join(
    config.WORKER_TEMP_DIR,
    `export-${exportId}-${jobId.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
  );
  await mkdir(jobTempDir, { recursive: true });

  try {
    await emitExportProgress(pool, redisPublisher, {
      exportId,
      projectId,
      status: 'PROCESSING',
      progressPercent: 10,
      message: 'Mengunduh file audio asli untuk pemotongan kualitas penuh...',
    });

    // ALWAYS cut from ORIGINAL audio source — never the compressed ASR copy.
    const sourceExt = path.extname(exportRow.source_storage_key).toLowerCase() || '.mp3';
    const localSourcePath = path.join(jobTempDir, `source${sourceExt}`);
    await storage.downloadToFile(exportRow.source_storage_key, localSourcePath);

    if (exportRow.export_type === 'single') {
      const hl = highlightsResult.rows[0]!;
      const startSec = Number(hl.user_start_sec);
      const endSec = Number(hl.user_end_sec);
      const durationSec = Math.max(0.5, endSec - startSec);

      await emitExportProgress(pool, redisPublisher, {
        exportId,
        projectId,
        status: 'PROCESSING',
        progressPercent: 45,
        message:
          singleFormat === 'mp4'
            ? `Memotong & normalisasi audio klip #${hl.rank} (persiapan video vertikal)...`
            : `Memotong & normalisasi (-14 LUFS, fade ${fadeMs} ms) klip #${hl.rank}...`,
      });

      let localOutputPath: string;
      let contentType: string;

      if (singleFormat === 'mp4') {
        // Master the audio first, then render a vertical video from the mastered
        // clip so loudness/fades match the audio-only export exactly.
        const masteredPath = path.join(jobTempDir, 'clip-mastered.mp3');
        await exportMasteredClip({
          inputPath: localSourcePath,
          outputPath: masteredPath,
          startSec,
          endSec,
          format: 'mp3',
          targetLufs,
          truePeakDb,
          lra,
          fadeMs,
        });

        const transcriptWords = await pool.query<{ words: TranscriptWord[] }>(
          `SELECT words FROM transcripts WHERE project_id = $1 LIMIT 1`,
          [projectId],
        );
        const words = Array.isArray(transcriptWords.rows[0]?.words)
          ? transcriptWords.rows[0]!.words
          : [];

        await emitExportProgress(pool, redisPublisher, {
          exportId,
          projectId,
          status: 'PROCESSING',
          progressPercent: 70,
          message: 'Merender video vertikal 1080x1920 + gelombang & caption...',
        });

        localOutputPath = path.join(jobTempDir, 'clip.mp4');
        await exportVerticalVideoClip({
          audioPath: masteredPath,
          outputPath: localOutputPath,
          words,
          clipStartSec: startSec,
          clipEndSec: endSec,
          jobTempDir,
          fontName: config.VIDEO_FONT_NAME,
        });
        contentType = 'video/mp4';
      } else {
        localOutputPath = path.join(jobTempDir, `clip.${singleFormat}`);
        await exportMasteredClip({
          inputPath: localSourcePath,
          outputPath: localOutputPath,
          startSec,
          endSec,
          format: singleFormat,
          targetLufs,
          truePeakDb,
          lra,
          fadeMs,
        });
        contentType = singleFormat === 'wav' ? 'audio/wav' : 'audio/mpeg';
      }

      const fileInfo = await stat(localOutputPath);
      const storageKey = STORAGE_KEYS.singleExport(projectId, exportId, singleFormat);

      await emitExportProgress(pool, redisPublisher, {
        exportId,
        projectId,
        status: 'PROCESSING',
        progressPercent: 85,
        message: 'Mengunggah klip ke storage...',
      });

      await storage.uploadFile({
        key: storageKey,
        filePath: localOutputPath,
        contentType,
      });

      await emitExportProgress(pool, redisPublisher, {
        exportId,
        projectId,
        status: 'READY',
        progressPercent: 100,
        message: `Klip #${hl.rank} (${singleFormat.toUpperCase()}) siap diunduh!`,
        storageKey,
        fileSizeBytes: fileInfo.size,
        durationSeconds: Number(durationSec.toFixed(3)),
      });
      return;
    }

    // Batch ZIP export
    const entries: ZipEntry[] = [];
    const total = highlightsResult.rows.length;
    let totalDurationSec = 0;

    for (let i = 0; i < total; i++) {
      const hl = highlightsResult.rows[i]!;
      const startSec = Number(hl.user_start_sec);
      const endSec = Number(hl.user_end_sec);
      totalDurationSec += Math.max(0.5, endSec - startSec);

      const archiveName = sanitizeArchiveFilename(hl.rank, hl.title, batchClipFormat);
      const localClipPath = path.join(jobTempDir, archiveName);

      const pct = 15 + Math.round((i / total) * 60);
      await emitExportProgress(pool, redisPublisher, {
        exportId,
        projectId,
        status: 'PROCESSING',
        progressPercent: pct,
        message: `Merender klip ${i + 1}/${total}: #${hl.rank} (${batchClipFormat.toUpperCase()})...`,
      });

      await exportMasteredClip({
        inputPath: localSourcePath,
        outputPath: localClipPath,
        startSec,
        endSec,
        format: batchClipFormat,
        targetLufs,
        truePeakDb,
        lra,
        fadeMs,
      });

      entries.push({ filePath: localClipPath, archiveName });
    }

    await emitExportProgress(pool, redisPublisher, {
      exportId,
      projectId,
      status: 'PROCESSING',
      progressPercent: 80,
      message: `Mengemas ${entries.length} klip ke dalam arsip ZIP...`,
    });

    const localZipPath = path.join(jobTempDir, 'batch-highlights.zip');
    await createZipArchive(entries, localZipPath);

    const zipInfo = await stat(localZipPath);
    const storageKey = STORAGE_KEYS.batchExport(projectId, exportId);

    await storage.uploadFile({
      key: storageKey,
      filePath: localZipPath,
      contentType: 'application/zip',
    });

    await emitExportProgress(pool, redisPublisher, {
      exportId,
      projectId,
      status: 'READY',
      progressPercent: 100,
      message: `Arsip ZIP (${entries.length} klip) siap diunduh!`,
      storageKey,
      fileSizeBytes: zipInfo.size,
      durationSeconds: Number(totalDurationSec.toFixed(3)),
    });
  } finally {
    await rm(jobTempDir, { recursive: true, force: true }).catch(() => {
      // Best-effort cleanup
    });
  }
}
