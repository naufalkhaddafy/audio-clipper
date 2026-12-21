import type {
  LlmHighlightCandidate,
  ProjectLanguage,
  TranscriptSegment,
} from '@clipper/shared';

export interface ExtractHighlightsInput {
  segments: TranscriptSegment[];
  language: ProjectLanguage;
  targetClipMinSec: number;
  targetClipMaxSec: number;
  projectTitle: string;
}

export interface ExtractHighlightsResult {
  provider: string;
  model: string;
  promptVersion: string;
  candidates: LlmHighlightCandidate[];
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    windowCount: number;
  };
}

/**
 * Adapter interface allowing LLM providers (Gemini, DeepSeek, OpenAI, OpenRouter,
 * local Ollama) to be swapped purely via environment variables.
 */
export interface LlmAdapter {
  readonly providerName: string;
  readonly modelName: string;
  extractHighlights(input: ExtractHighlightsInput): Promise<ExtractHighlightsResult>;
}
