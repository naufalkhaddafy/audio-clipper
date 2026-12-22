import type { ProjectLanguage, TranscriptWord } from '@clipper/shared';

export interface AsrSegmentMetadata {
  start: number;
  end: number;
  text: string;
  /** Optional reliable language emitted by provider (never fabricated). */
  language?: string;
  avgLogprob?: number;
  noSpeechProb?: number;
  needsReview?: boolean;
}

export interface AsrTranscribeInput {
  filePath: string;
  format: 'mp3' | 'ogg';
  language: ProjectLanguage;
  tempDir: string;
  durationSeconds?: number;
  onChunkProgress?: (completed: number, total: number) => Promise<void>;
}

export interface AsrTranscribeResult {
  provider: string;
  model: string;
  detectedLanguage: string | null;
  fullText: string;
  words: TranscriptWord[];
  /** Optional provider-level segment metadata used for review flags & Arabic punctuation. */
  segments?: AsrSegmentMetadata[];
  rawMetadata: Record<string, unknown>;
}

/**
 * Unified ASR provider interface so External APIs (Groq, OpenAI, Custom) and
 * Self-Hosted Faster-Whisper feed into the exact same downstream pipeline.
 */
export interface ASRProviderInterface {
  readonly providerName: string;
  readonly modelName: string;
  transcribe(input: AsrTranscribeInput): Promise<AsrTranscribeResult>;
}

// Backwards-compatible alias for existing imports.
export type AsrAdapter = ASRProviderInterface;
