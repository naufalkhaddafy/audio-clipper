import type { WorkerConfig } from '../../config.js';
import { OpenAiCompatibleLlmAdapter } from './openai-compatible.js';
import type { LlmAdapter } from './types.js';

export type {
  ExtractHighlightsInput,
  ExtractHighlightsResult,
  LlmAdapter,
} from './types.js';

export function createLlmAdapter(
  config: WorkerConfig,
  override?: { apiKey: string; baseUrl: string; model: string },
): LlmAdapter {
  switch (config.LLM_PROVIDER) {
    case 'openai-compatible':
      return new OpenAiCompatibleLlmAdapter(config, override);
    default: {
      const exhaustive: never = config.LLM_PROVIDER;
      throw new Error(`Unsupported LLM_PROVIDER: ${String(exhaustive)}`);
    }
  }
}
