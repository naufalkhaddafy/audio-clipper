import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { UnrecoverableError } from 'bullmq';
import type {
  FasterWhisperLanguage,
  ProjectLanguage,
  TranscriptWord,
} from '@clipper/shared';
import type { WorkerConfig } from '../../config.js';
import { splitAudioIntoChunks } from '../../media/ffmpeg.js';
import type {
  ASRProviderInterface,
  AsrSegmentMetadata,
  AsrTranscribeInput,
  AsrTranscribeResult,
} from './types.js';

const LOW_CONFIDENCE_LOGPROB = -1.0;
const HIGH_NO_SPEECH_PROB = 0.6;
// Chunk audio longer than 4 min into 180s segments to cut repeated per-chunk
// language-detection overhead by 3x while preserving live SSE progress updates.
const CHUNK_THRESHOLD_SECONDS = 240;
const CHUNK_DURATION_SECONDS = 180;

export interface FasterWhisperOverride {
  baseUrl: string;
  apiKey?: string;
  model: string;
  defaultLanguage: FasterWhisperLanguage;
  computeType?: string;
  vadEnabled?: boolean;
  timeoutSeconds?: number;
}

interface FasterWhisperWord {
  word: string;
  start: number;
  end: number;
  probability?: number;
}

interface FasterWhisperSegment {
  start: number;
  end: number;
  text: string;
  language?: string;
  avg_logprob?: number;
  no_speech_prob?: number;
  words?: FasterWhisperWord[];
}

interface FasterWhisperResponse {
  provider?: string;
  model?: string;
  language?: string | null;
  language_probability?: number | null;
  duration?: number | null;
  text?: string;
  segments?: FasterWhisperSegment[];
}

/**
 * Resolves project-level language into Faster-Whisper API parameter.
 * For 'auto' and 'mixed', returns 'auto' so Whisper detects dynamically
 * without forcing a single language or translating speech.
 */
export function resolveFasterWhisperLanguage(
  projectLanguage: ProjectLanguage,
  defaultLanguage: FasterWhisperLanguage,
): FasterWhisperLanguage {
  if (projectLanguage === 'ar') return 'ar';
  if (projectLanguage === 'id') return 'id';
  if (projectLanguage === 'auto' || projectLanguage === 'mixed') return 'auto';
  return defaultLanguage;
}

/**
 * Normalizes a raw Faster-Whisper service JSON payload into the unified
 * `AsrTranscribeResult` contract consumed by segmenter, LLM, and snapper.
 */
export function normalizeFasterWhisperResponse(
  response: FasterWhisperResponse,
  fallbackModel: string,
  meta: {
    latencyMs: number;
    sourceBytes: number;
    languageMode: string;
    chunkOffsetSec?: number;
  },
): AsrTranscribeResult {
  const offset = meta.chunkOffsetSec ?? 0;
  const words: TranscriptWord[] = [];
  const normalizedSegments: AsrSegmentMetadata[] = [];
  const textParts: string[] = [];

  for (const seg of response.segments ?? []) {
    const segText = (seg.text ?? '').trim();
    if (!segText) continue;

    textParts.push(segText);

    const segStart = Math.max(0, offset + Number(seg.start ?? 0));
    const segEnd = Math.max(
      segStart + 0.05,
      offset + Number(seg.end ?? seg.start ?? 0) + (seg.end === undefined ? 0.05 : 0),
    );
    const avgLogprob =
      typeof seg.avg_logprob === 'number' && Number.isFinite(seg.avg_logprob)
        ? Number(seg.avg_logprob.toFixed(4))
        : undefined;
    const noSpeechProb =
      typeof seg.no_speech_prob === 'number' && Number.isFinite(seg.no_speech_prob)
        ? Number(seg.no_speech_prob.toFixed(4))
        : undefined;

    const needsReview =
      (avgLogprob !== undefined && avgLogprob < LOW_CONFIDENCE_LOGPROB) ||
      (noSpeechProb !== undefined && noSpeechProb > HIGH_NO_SPEECH_PROB);

    // Do NOT fabricate per-segment language when provider did not supply it.
    const segLanguage =
      typeof seg.language === 'string' && seg.language.trim().length > 0
        ? seg.language.trim()
        : undefined;

    normalizedSegments.push({
      start: Number(segStart.toFixed(3)),
      end: Number(segEnd.toFixed(3)),
      text: segText,
      ...(segLanguage ? { language: segLanguage } : {}),
      ...(avgLogprob !== undefined ? { avgLogprob } : {}),
      ...(noSpeechProb !== undefined ? { noSpeechProb } : {}),
      ...(needsReview ? { needsReview: true } : {}),
    });

    if (Array.isArray(seg.words) && seg.words.length > 0) {
      for (const w of seg.words) {
        const token = (w.word ?? '').trim();
        if (!token) continue;
        const wStart = Math.max(0, offset + Number(w.start ?? seg.start ?? 0));
        const wEnd = Math.max(wStart, offset + Number(w.end ?? w.start ?? seg.start ?? 0));
        words.push({
          index: words.length,
          word: token,
          start: Number(wStart.toFixed(3)),
          end: Number(wEnd.toFixed(3)),
          ...(typeof w.probability === 'number' && Number.isFinite(w.probability)
            ? { probability: Number(w.probability.toFixed(4)) }
            : {}),
        });
      }
    } else {
      const tokens = segText.split(/\s+/).filter(Boolean);
      const step = (segEnd - segStart) / Math.max(1, tokens.length);
      for (let i = 0; i < tokens.length; i++) {
        words.push({
          index: words.length,
          word: tokens[i]!,
          start: Number((segStart + i * step).toFixed(3)),
          end: Number((segStart + (i + 1) * step).toFixed(3)),
        });
      }
    }
  }

  const fullText = (response.text ?? '').trim() || textParts.join(' ').trim();

  return {
    provider: 'faster-whisper',
    model: response.model ?? fallbackModel,
    detectedLanguage: response.language ?? null,
    fullText,
    words,
    segments: normalizedSegments,
    rawMetadata: {
      latencyMs: meta.latencyMs,
      sourceBytes: meta.sourceBytes,
      wordCount: words.length,
      segmentCount: normalizedSegments.length,
      languageMode: meta.languageMode,
      ...(typeof response.language_probability === 'number'
        ? { languageProbability: Number(response.language_probability.toFixed(4)) }
        : {}),
      flaggedReviewSegments: normalizedSegments.filter((s) => s.needsReview).length,
    },
  };
}

/**
 * Posts a multipart/form-data request using native `node:http`/`node:https`.
 * Unlike Node's global `fetch()` (undici), this has NO hidden 300-second
 * `headersTimeout` cap, preventing premature drops during CPU-only inference.
 */
function postMultipartNoUndiciTimeout(params: {
  url: string;
  apiKey: string;
  filePath: string;
  fileMimeType: string;
  fields: Record<string, string>;
  timeoutMs: number;
}): Promise<{ statusCode: number; statusMessage: string; body: string }> {
  return new Promise((resolve, reject) => {
    const parsedUrl = new URL(params.url);
    const transport = parsedUrl.protocol === 'https:' ? https : http;
    const boundary = `----ClipperBoundary${randomBytes(12).toString('hex')}`;
    const filename = path.basename(params.filePath).replace(/["\r\n]/g, '_');

    const headers: Record<string, string> = {
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    };
    if (params.apiKey) {
      headers.Authorization = `Bearer ${params.apiKey}`;
    }

    const req = transport.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'POST',
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            statusMessage: res.statusMessage ?? '',
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.setTimeout(params.timeoutMs, () => {
      req.destroy(
        new Error(`Faster-Whisper timeout setelah ${Math.round(params.timeoutMs / 1000)} detik.`),
      );
    });

    req.on('error', (err) => {
      reject(err);
    });

    for (const [key, value] of Object.entries(params.fields)) {
      req.write(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
      );
    }

    req.write(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${params.fileMimeType}\r\n\r\n`,
    );

    const stream = createReadStream(params.filePath);
    stream.on('error', (err) => req.destroy(err));
    stream.on('end', () => {
      req.write(`\r\n--${boundary}--\r\n`);
      req.end();
    });
    stream.pipe(req, { end: false });
  });
}

/**
 * Connects to the optional self-hosted FastAPI Faster-Whisper service (`whisper-asr`)
 * over the internal Docker network. Chunks long audio into 180s segments to balance
 * live SSE progress, mixed-language detection, and low per-chunk CPU overhead.
 */
export class FasterWhisperProvider implements ASRProviderInterface {
  readonly providerName = 'faster-whisper';
  readonly modelName: string;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly defaultLanguage: FasterWhisperLanguage;
  private readonly vadEnabled: boolean;
  private readonly timeoutMs: number;

  constructor(config: WorkerConfig, override?: FasterWhisperOverride) {
    this.baseUrl = (override?.baseUrl ?? config.FASTER_WHISPER_URL).replace(/\/+$/, '');
    this.apiKey = (override?.apiKey ?? config.FASTER_WHISPER_API_KEY).trim();
    this.modelName = override?.model ?? config.FASTER_WHISPER_MODEL;
    this.defaultLanguage = override?.defaultLanguage ?? config.FASTER_WHISPER_LANGUAGE;
    this.vadEnabled = override?.vadEnabled ?? true;
    this.timeoutMs = (override?.timeoutSeconds ?? config.FASTER_WHISPER_TIMEOUT) * 1000;
  }

  async transcribe(input: AsrTranscribeInput): Promise<AsrTranscribeResult> {
    const fileStats = await stat(input.filePath);
    const languageMode = resolveFasterWhisperLanguage(
      input.language,
      this.defaultLanguage,
    );

    const shouldChunk =
      input.durationSeconds !== undefined &&
      input.durationSeconds > CHUNK_THRESHOLD_SECONDS;

    const chunks = shouldChunk
      ? await splitAudioIntoChunks({
          inputPath: input.filePath,
          outputDir: path.join(input.tempDir, 'fw-chunks'),
          format: input.format,
          chunkDurationSeconds: CHUNK_DURATION_SECONDS,
        })
      : [{ filePath: input.filePath, offsetSeconds: 0, durationSeconds: input.durationSeconds ?? 0 }];

    const allWords: TranscriptWord[] = [];
    const allSegments: AsrSegmentMetadata[] = [];
    const textParts: string[] = [];
    let primaryLanguage: string | null = null;
    let totalLatencyMs = 0;
    let resolvedModel = this.modelName;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const chunkStarted = Date.now();
      const rawJson = await this.transcribeSingleChunk(
        chunk.filePath,
        input.format,
        languageMode,
      );
      const chunkLatency = Date.now() - chunkStarted;
      totalLatencyMs += chunkLatency;

      const normalized = normalizeFasterWhisperResponse(rawJson, this.modelName, {
        latencyMs: chunkLatency,
        sourceBytes: fileStats.size,
        languageMode,
        chunkOffsetSec: chunk.offsetSeconds,
      });

      resolvedModel = normalized.model;
      if (!primaryLanguage && normalized.detectedLanguage) {
        primaryLanguage = normalized.detectedLanguage;
      }

      if (normalized.fullText) {
        textParts.push(normalized.fullText);
      }

      for (const word of normalized.words) {
        allWords.push({
          ...word,
          index: allWords.length,
        });
      }

      if (normalized.segments) {
        for (const seg of normalized.segments) {
          const reliableLang =
            chunks.length > 1 &&
            languageMode === 'auto' &&
            typeof rawJson.language_probability === 'number' &&
            rawJson.language_probability >= 0.65 &&
            normalized.detectedLanguage
              ? normalized.detectedLanguage
              : seg.language;

          allSegments.push({
            ...seg,
            ...(reliableLang ? { language: reliableLang } : {}),
          });
        }
      }

      await input.onChunkProgress?.(i + 1, chunks.length);
    }

    return {
      provider: 'faster-whisper',
      model: resolvedModel,
      detectedLanguage: primaryLanguage,
      fullText: textParts.join(' ').trim(),
      words: allWords,
      segments: allSegments,
      rawMetadata: {
        chunkCount: chunks.length,
        latencyMs: totalLatencyMs,
        sourceBytes: fileStats.size,
        wordCount: allWords.length,
        segmentCount: allSegments.length,
        languageMode,
        flaggedReviewSegments: allSegments.filter((s) => s.needsReview).length,
      },
    };
  }

  private async transcribeSingleChunk(
    filePath: string,
    format: 'mp3' | 'ogg',
    languageMode: FasterWhisperLanguage,
  ): Promise<FasterWhisperResponse> {
    const mimeType = format === 'ogg' ? 'audio/ogg' : 'audio/mpeg';

    let response: { statusCode: number; statusMessage: string; body: string };
    try {
      response = await postMultipartNoUndiciTimeout({
        url: `${this.baseUrl}/transcribe`,
        apiKey: this.apiKey,
        filePath,
        fileMimeType: mimeType,
        fields: {
          language: languageMode,
          vad_filter: String(this.vadEnabled),
          word_timestamps: 'true',
        },
        timeoutMs: this.timeoutMs,
      });
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err
          ? String((err as { code?: unknown }).code ?? '')
          : '';
      if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
        throw new Error(
          `Tidak dapat terhubung ke service Faster-Whisper di ${this.baseUrl} (${code}). Pastikan container whisper-asr berjalan.`,
        );
      }
      throw new Error(
        `Koneksi ke Faster-Whisper gagal: ${err instanceof Error ? err.message : String(err)}${code ? ` (${code})` : ''}`,
      );
    }

    if (response.statusCode === 401 || response.statusCode === 403) {
      throw new UnrecoverableError(
        'API key Faster-Whisper ditolak (401/403). Periksa Pengaturan ASR Admin.',
      );
    }
    if (response.statusCode === 503) {
      throw new Error(
        'Service Faster-Whisper sedang sibuk memproses audio lain (503). Akan dicoba ulang.',
      );
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(
        `Faster-Whisper gagal (${response.statusCode} ${response.statusMessage}): ${response.body.slice(0, 400)}`,
      );
    }

    return JSON.parse(response.body) as FasterWhisperResponse;
  }
}
