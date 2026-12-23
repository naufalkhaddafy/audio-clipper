import type { WorkerConfig } from '../../config.js';
import { ElevenLabsAsrAdapter } from './elevenlabs.js';
import { GroqAsrAdapter } from './groq.js';
import type {
  ASRProviderInterface,
  AsrAdapter,
  AsrTranscribeInput,
  AsrTranscribeResult,
} from './types.js';

export interface ExternalAsrOverride {
  provider?: string;
  apiKey: string;
  baseUrl: string;
  model: string;
}

/**
 * Wraps the existing OpenAI-compatible external ASR integration (Groq, OpenAI,
 * custom proxies) without altering its proven request/response behavior.
 */
export class ExternalASRProvider implements ASRProviderInterface {
  private readonly delegate: AsrAdapter;

  get providerName(): string {
    return this.delegate.providerName;
  }

  get modelName(): string {
    return this.delegate.modelName;
  }

  constructor(config: WorkerConfig, override?: ExternalAsrOverride) {
    this.delegate =
      override?.provider === 'elevenlabs'
        ? new ElevenLabsAsrAdapter(config, override)
        : new GroqAsrAdapter(config, override);
  }

  async transcribe(input: AsrTranscribeInput): Promise<AsrTranscribeResult> {
    return this.delegate.transcribe(input);
  }
}
