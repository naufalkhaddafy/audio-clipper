import { openAsBlob } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import type { ProjectLanguage, TranscriptWord } from '@clipper/shared';
import type { WorkerConfig } from '../../config.js';
import { splitAudioIntoChunks } from '../../media/ffmpeg.js';
import type { AsrAdapter, AsrTranscribeInput, AsrTranscribeResult } from './types.js';

// Groq enforces a 25 MB upload limit per transcription request; split conservatively at 24 MB.
const MAX_GROQ_CHUNK_BYTES = 24 * 1024 * 1024;
// Also split audio longer than 15 minutes (900s) so per-request duration stays safe.
const MAX_GROQ_CHUNK_DURATION_SECONDS = 15 * 60;
const CHUNK_DURATION_SECONDS = 12 * 60;

export interface GroqWord {
  word: string;
  start: number;
  end: number;
  probability?: number;
}

export interface GroqVerboseResponse {
  text?: string;
  language?: string;
  duration?: number;
  words?: GroqWord[];
  segments?: Array<{
    text?: string;
    start?: number;
    end?: number;
  }>;
}

export class GroqAsrAdapter implements AsrAdapter {
  readonly providerName: string;
  readonly modelName: string;
  protected readonly apiKey: string;
  protected readonly baseUrl: string;

  constructor(
    config: WorkerConfig,
    override?: { provider?: string; apiKey: string; baseUrl: string; model: string },
  ) {
    const apiKey = override?.apiKey ?? config.GROQ_API_KEY;
    if (!apiKey || apiKey === 'your_groq_api_key_here') {
      throw new Error('ASR API key is missing or still set to the placeholder value.');
    }
    this.apiKey = apiKey;
    this.baseUrl = (override?.baseUrl ?? config.GROQ_API_BASE_URL).replace(/\/+$/, '');
    this.modelName = override?.model ?? config.GROQ_ASR_MODEL;
    this.providerName =
      override?.provider ??
      (this.baseUrl.toLowerCase().includes('api.groq.com') ? 'groq' : 'openai-compatible');
  }

  async transcribe(input: AsrTranscribeInput): Promise<AsrTranscribeResult> {
    const fileStats = await stat(input.filePath);
    const shouldChunk =
      fileStats.size > MAX_GROQ_CHUNK_BYTES ||
      (input.durationSeconds !== undefined &&
        input.durationSeconds > MAX_GROQ_CHUNK_DURATION_SECONDS);

    const chunks = shouldChunk
      ? await splitAudioIntoChunks({
          inputPath: input.filePath,
          outputDir: path.join(input.tempDir, 'asr-chunks'),
          format: input.format,
          chunkDurationSeconds: CHUNK_DURATION_SECONDS,
        })
      : [{ filePath: input.filePath, offsetSeconds: 0, durationSeconds: 0 }];

    const allWords: TranscriptWord[] = [];
    const textParts: string[] = [];
    let detectedLanguage: string | null = null;
    let totalLatencyMs = 0;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i]!;
      const startedAt = Date.now();
      const response = await this.transcribeSingleFile(
        chunk.filePath,
        input.format,
        input.language,
      );
      totalLatencyMs += Date.now() - startedAt;

      if (!detectedLanguage && response.language) {
        detectedLanguage = response.language;
      }

      if (response.text?.trim()) {
        textParts.push(response.text.trim());
      }

      const rawWords = response.words ?? [];
      for (const w of rawWords) {
        const cleaned = w.word?.trim();
        if (!cleaned) continue;

        const start = Number((chunk.offsetSeconds + Number(w.start)).toFixed(3));
        const end = Number((chunk.offsetSeconds + Number(w.end)).toFixed(3));
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

        allWords.push({
          index: allWords.length,
          word: cleaned,
          start: Math.max(0, start),
          end: Math.max(start, end),
          ...(typeof w.probability === 'number'
            ? { probability: Number(w.probability.toFixed(4)) }
            : {}),
        });
      }

      if (rawWords.length === 0 && response.segments && response.segments.length > 0) {
        // Fallback if a model omits word timestamps: distribute words across segment bounds.
        for (const seg of response.segments) {
          const tokens = (seg.text ?? '').trim().split(/\s+/).filter(Boolean);
          if (tokens.length === 0) continue;
          const segStart = chunk.offsetSeconds + Number(seg.start ?? 0);
          const segEnd = Math.max(segStart + 0.1, chunk.offsetSeconds + Number(seg.end ?? segStart + 0.1));
          const step = (segEnd - segStart) / tokens.length;

          for (let t = 0; t < tokens.length; t++) {
            allWords.push({
              index: allWords.length,
              word: tokens[t]!,
              start: Number((segStart + t * step).toFixed(3)),
              end: Number((segStart + (t + 1) * step).toFixed(3)),
            });
          }
        }
      }

      await input.onChunkProgress?.(i + 1, chunks.length);
    }

    return {
      provider: this.providerName,
      model: this.modelName,
      detectedLanguage,
      fullText: textParts.join(' ').trim(),
      words: allWords,
      rawMetadata: {
        chunkCount: chunks.length,
        wordCount: allWords.length,
        latencyMs: totalLatencyMs,
        sourceBytes: fileStats.size,
      },
    };
  }

  protected async transcribeSingleFile(
    filePath: string,
    format: 'mp3' | 'ogg',
    language: ProjectLanguage,
  ): Promise<GroqVerboseResponse> {
    const mimeType = format === 'ogg' ? 'audio/ogg' : 'audio/mpeg';
    const blob = await openAsBlob(filePath, { type: mimeType });
    const form = new FormData();

    form.append('file', blob, path.basename(filePath));
    form.append('model', this.modelName);
    form.append('response_format', 'verbose_json');
    form.append('temperature', '0');
    form.append('timestamp_granularities[]', 'word');
    form.append('timestamp_granularities[]', 'segment');

    // Pass explicit ISO language only for single-language modes.
    // Omit for 'auto' and 'mixed' so Whisper auto-detects without forcing one language.
    if (language === 'id' || language === 'en' || language === 'ar') {
      form.append('language', language);
    }

    const endpoint = `${this.baseUrl}/audio/transcriptions`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: form,
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      const lowerBody = errorBody.toLowerCase();

      if (
        (response.status === 413 || response.status === 429) &&
        (lowerBody.includes('asph') || lowerBody.includes('seconds of audio per hour'))
      ) {
        const limitMatch = /limit\s+(\d+)/i.exec(errorBody);
        const reqMatch = /requested\s+(\d+)/i.exec(errorBody);
        const limitMin = limitMatch ? Math.round(Number(limitMatch[1]) / 60) : 30;
        const reqMin = reqMatch ? Math.round(Number(reqMatch[1]) / 60) : null;
        const reqInfo = reqMin ? ` (file Anda ~${reqMin} menit)` : '';
        throw new UnrecoverableError(
          `Kuota durasi audio per jam (ASPH) Groq Free Tier terlampaui: batas ${limitMin} menit/jam untuk model ${this.modelName}${reqInfo}. Solusi: gunakan audio ≤ ${limitMin} menit, tunggu reset kuota jam, ganti model ke whisper-large-v3 di Pengaturan Kunci AI, atau upgrade akun Groq ke Dev Tier.`,
        );
      }

      if (response.status === 401 || response.status === 403) {
        throw new UnrecoverableError(
          `API key ASR (${this.providerName}) ditolak (401/403). Periksa kembali API key Anda di Pengaturan Kunci AI.`,
        );
      }

      throw new Error(
        `ASR (${this.providerName}) request failed (${response.status} ${response.statusText}): ${errorBody.slice(0, 500)}`,
      );
    }

    return (await response.json()) as GroqVerboseResponse;
  }
}
