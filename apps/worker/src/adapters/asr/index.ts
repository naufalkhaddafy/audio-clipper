import type { WorkerConfig } from '../../config.js';
import { GroqAsrAdapter } from './groq.js';
import type { AsrAdapter } from './types.js';

export type { AsrAdapter, AsrTranscribeInput, AsrTranscribeResult } from './types.js';

export function createAsrAdapter(
  config: WorkerConfig,
  override?: { apiKey: string; baseUrl: string; model: string },
): AsrAdapter {
  switch (config.ASR_PROVIDER) {
    case 'groq':
      return new GroqAsrAdapter(config, override);
    default: {
      const exhaustive: never = config.ASR_PROVIDER;
      throw new Error(`Unsupported ASR_PROVIDER: ${String(exhaustive)}`);
    }
  }
}
