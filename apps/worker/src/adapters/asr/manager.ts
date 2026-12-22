import type { AsrSelectionMode } from '@clipper/shared';
import type { WorkerConfig } from '../../config.js';
import { ExternalASRProvider, type ExternalAsrOverride } from './external.js';
import { FasterWhisperProvider, type FasterWhisperOverride } from './faster-whisper.js';
import type {
  ASRProviderInterface,
  AsrTranscribeInput,
  AsrTranscribeResult,
} from './types.js';

export interface AsrSelectionConfig {
  selection: AsrSelectionMode;
  external?: ExternalAsrOverride;
  fasterWhisper?: FasterWhisperOverride;
}

export interface AsrLogContext {
  projectId: string;
  attempt: number;
}

/**
 * Selects the configured ASR provider, routes transcription, emits structured
 * non-sensitive observability logs, and enforces no silent provider fallback.
 */
export class ASRProviderManager {
  private readonly provider: ASRProviderInterface;
  private readonly selection: AsrSelectionMode;

  constructor(config: WorkerConfig, selectionConfig: AsrSelectionConfig) {
    this.selection = selectionConfig.selection;

    if (selectionConfig.selection === 'faster-whisper') {
      this.provider = new FasterWhisperProvider(config, selectionConfig.fasterWhisper);
    } else {
      this.provider = new ExternalASRProvider(config, selectionConfig.external);
    }
  }

  get providerName(): string {
    return this.provider.providerName;
  }

  get modelName(): string {
    return this.provider.modelName;
  }

  async transcribe(
    input: AsrTranscribeInput,
    logCtx: AsrLogContext,
  ): Promise<AsrTranscribeResult> {
    const startedAt = Date.now();
    try {
      const result = await this.provider.transcribe(input);
      const processingMs = Date.now() - startedAt;

      // Structured telemetry log (never logs API keys, raw audio, or full transcript text).
      console.log(
        JSON.stringify({
          event: 'asr_transcription_completed',
          projectId: logCtx.projectId,
          selection: this.selection,
          provider: result.provider,
          model: result.model,
          audioDurationSec: input.durationSeconds ?? null,
          processingMs,
          languageMode: input.language,
          detectedLanguage: result.detectedLanguage,
          wordCount: result.words.length,
          flaggedReviewSegments: result.rawMetadata?.flaggedReviewSegments ?? 0,
          attempt: logCtx.attempt,
          status: 'ok',
        }),
      );

      return result;
    } catch (err) {
      const processingMs = Date.now() - startedAt;
      console.error(
        JSON.stringify({
          event: 'asr_transcription_failed',
          projectId: logCtx.projectId,
          selection: this.selection,
          provider: this.provider.providerName,
          model: this.provider.modelName,
          audioDurationSec: input.durationSeconds ?? null,
          processingMs,
          languageMode: input.language,
          attempt: logCtx.attempt,
          status: 'failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      throw err;
    }
  }
}
