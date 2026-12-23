import { openAsBlob } from 'node:fs';
import path from 'node:path';
import { UnrecoverableError } from 'bullmq';
import type { ProjectLanguage } from '@clipper/shared';
import type { WorkerConfig } from '../../config.js';
import { GroqAsrAdapter, type GroqVerboseResponse } from './groq.js';

interface ElevenLabsWord {
  text?: string | null;
  start?: number | null;
  end?: number | null;
  type?: string | null;
}

interface ElevenLabsResponse {
  text?: string;
  language_code?: string | null;
  language?: string | null;
  words?: ElevenLabsWord[];
}

/**
 * ElevenLabs Scribe: reuses the OpenAI-compatible adapter for chunking and
 * word accumulation, but talks to `POST {base}/speech-to-text` with `xi-api-key`
 * and `model_id`, then maps `words[]` back to the Whisper verbose shape.
 */
export class ElevenLabsAsrAdapter extends GroqAsrAdapter {
  constructor(
    config: WorkerConfig,
    override: { provider?: string; apiKey: string; baseUrl: string; model: string },
  ) {
    super(config, { ...override, provider: 'elevenlabs' });
  }

  protected override async transcribeSingleFile(
    filePath: string,
    format: 'mp3' | 'ogg',
    language: ProjectLanguage,
  ): Promise<GroqVerboseResponse> {
    const mimeType = format === 'ogg' ? 'audio/ogg' : 'audio/mpeg';
    const blob = await openAsBlob(filePath, { type: mimeType });
    const form = new FormData();

    form.append('file', blob, path.basename(filePath));
    form.append('model_id', this.modelName);
    form.append('timestamps_granularity', 'word');
    if (language === 'id' || language === 'en' || language === 'ar') {
      form.append('language_code', language);
    }

    const endpoint = `${this.baseUrl}/speech-to-text`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'xi-api-key': this.apiKey },
      body: form,
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');

      if (response.status === 401 || response.status === 403) {
        throw new UnrecoverableError(
          'API key ElevenLabs ditolak (401/403). Periksa kembali key Anda di Pengaturan Kunci AI.',
        );
      }

      if (response.status === 429) {
        throw new UnrecoverableError(
          'Kuota/rate limit ElevenLabs terlampaui. Tunggu reset kuota atau cek plan akun ElevenLabs Anda.',
        );
      }

      throw new Error(
        `ASR (elevenlabs) request failed (${response.status} ${response.statusText}): ${errorBody.slice(0, 500)}`,
      );
    }

    const body = (await response.json()) as ElevenLabsResponse;
    const words = (body.words ?? [])
      .filter(
        (w) =>
          (w.type ?? 'word') === 'word' &&
          typeof w.text === 'string' &&
          Number.isFinite(w.start) &&
          Number.isFinite(w.end),
      )
      .map((w) => ({
        word: (w.text ?? '').trim(),
        start: Number(w.start),
        end: Number(w.end),
      }))
      .filter((w) => w.word.length > 0);

    return {
      text: body.text ?? '',
      language: body.language_code ?? body.language ?? undefined,
      words,
    };
  }
}
