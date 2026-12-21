import type { ProjectLanguage, TranscriptWord } from '@clipper/shared';

export interface AsrTranscribeInput {
  filePath: string;
  format: 'mp3' | 'ogg';
  language: ProjectLanguage;
  tempDir: string;
  onChunkProgress?: (completed: number, total: number) => Promise<void>;
}

export interface AsrTranscribeResult {
  provider: string;
  model: string;
  detectedLanguage: string | null;
  fullText: string;
  words: TranscriptWord[];
  rawMetadata: Record<string, unknown>;
}

/**
 * Adapter interface allowing ASR providers (Groq, Deepgram, OpenAI, self-hosted
 * Whisper) to be swapped purely via environment variables.
 */
export interface AsrAdapter {
  readonly providerName: string;
  readonly modelName: string;
  transcribe(input: AsrTranscribeInput): Promise<AsrTranscribeResult>;
}
