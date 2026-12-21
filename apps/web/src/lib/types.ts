import type {
  HighlightDTO,
  ProjectDTO,
  TranscriptSegment,
  TranscriptWord,
} from '@clipper/shared';

export interface EditorDataDTO {
  project: ProjectDTO;
  media: {
    audioUrl: string;
    peaksUrl: string | null;
    waveformMetadata: {
      version?: number;
      channels?: number;
      sampleRate?: number;
      samplesPerPixel?: number;
      bits?: number;
      length?: number;
      durationSeconds?: number;
    };
    expiresInSeconds: number;
  };
  transcript: {
    provider: string;
    model: string;
    detectedLanguage: string | null;
    fullText: string;
    words: TranscriptWord[];
    segments: TranscriptSegment[];
  } | null;
  highlights: HighlightDTO[];
}
