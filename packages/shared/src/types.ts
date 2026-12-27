// ============================================================================
// Shared domain types matching the PostgreSQL schema and SSE contracts
// ============================================================================

export type AppTheme = 'dark' | 'light';
export type SiteIconType = 'preset' | 'custom';
export type SiteIconName =
  | 'audio-lines'
  | 'mic'
  | 'radio'
  | 'scissors'
  | 'waves'
  | 'headphones';

export interface SystemConfigDTO {
  siteTitle: string;
  siteTagline: string;
  siteDescription: string;
  siteIconType: SiteIconType;
  siteIconName: SiteIconName;
  siteIconDataUrl: string | null;
  defaultTheme: AppTheme;
  updatedAt: string;
}

export type ProjectLanguage = 'id' | 'en' | 'ar' | 'auto' | 'mixed';
export type FasterWhisperLanguage = 'auto' | 'ar' | 'id';
export type AsrSelectionMode = 'external' | 'faster-whisper';

export type ProjectStatus =
  | 'UPLOADING'
  | 'PREPROCESSING'
  | 'TRANSCRIBING'
  | 'ANALYZING'
  | 'SNAPPING'
  | 'READY'
  | 'FAILED'
  | 'EXPIRED';

export type ExportType = 'single' | 'batch_zip';
export type ExportFormat = 'mp3' | 'wav' | 'zip' | 'mp4';
export type ExportStatus = 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED' | 'EXPIRED';

export interface TranscriptWord {
  index: number;
  word: string;
  start: number;
  end: number;
  probability?: number;
}

/**
 * Indexed sentence segment sent to the LLM for anti-hallucination mapping.
 * The LLM ONLY references `id` (e.g. "S001"), never raw timestamps.
 */
export interface TranscriptSegment {
  id: string; // e.g., "S001", "S002"
  text: string;
  start: number;
  end: number;
  startWordIdx: number;
  endWordIdx: number;
  /** Optional reliable segment-level language emitted by provider (never fabricated). */
  language?: string;
  /** Optional average log probability from Whisper segment metadata. */
  avgLogprob?: number;
  /** Optional no-speech probability from Whisper segment metadata. */
  noSpeechProb?: number;
  /** True when transcription confidence is uncertain and needs human review. */
  needsReview?: boolean;
}

export interface SilenceInterval {
  start: number;
  end: number;
  duration: number;
}

/**
 * Structured output schema contract expected from the LLM adapter.
 */
export interface LlmHighlightCandidate {
  start_segment_id: string;
  end_segment_id: string;
  title: string;
  summary: string;
  virality_score: number; // 1-100
  reasoning: string;
}

export interface AnalyzeJobPayload {
  projectId: string;
  userId: string;
  /** Skip preprocessing and ASR when a saved transcript already exists in PostgreSQL. */
  reuseTranscript?: boolean;
}

export interface ExportJobPayload {
  exportId: string;
  projectId: string;
  userId: string;
  exportType: ExportType;
  format: ExportFormat;
  highlightIds: string[];
}

export interface ProjectProgressEvent {
  eventId?: number;
  projectId: string;
  exportId?: string | null;
  queueName: string;
  stage: ProjectStatus | ExportStatus;
  progressPercent: number;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

// ----------------------------------------------------------------------------
// API Data Transfer Objects (DTOs)
// ----------------------------------------------------------------------------

export type UserRole = 'user' | 'admin';

export interface SessionUserDTO {
  id: string;
  email: string | null;
  displayName: string | null;
  role: UserRole;
  isGuest: boolean;
  asrSelection: AsrSelectionMode;
  hasAsrKey: boolean;
  hasLlmKey: boolean;
  selfHostedAsrAvailable: boolean;
  aiReady: boolean;
  createdAt: string;
}

export interface AdminQueueStatsDTO {
  waiting: number;
  active: number;
  delayed: number;
  completed: number;
  failed: number;
}

export interface AdminOverviewDTO {
  users: {
    total: number;
    admins: number;
    byokReady: number;
  };
  projects: {
    total: number;
    storageBytes: number;
    byStatus: Record<string, number>;
  };
  exports: {
    total: number;
    ready: number;
    failed: number;
    storageBytes: number;
  };
  queues: {
    analyze: AdminQueueStatsDTO;
    export: AdminQueueStatsDTO;
  };
}

export interface AdminUserDTO {
  id: string;
  email: string | null;
  displayName: string | null;
  role: UserRole;
  asrSelection: AsrSelectionMode;
  activeAsrProvider: AsrProviderType;
  activeAsrModel: string | null;
  asrReady: boolean;
  aiReady: boolean;
  hasAsrKey: boolean;
  hasLlmKey: boolean;
  asrModel: string | null;
  llmModel: string | null;
  asrVerifiedAt: string | null;
  llmVerifiedAt: string | null;
  projectCount: number;
  exportCount: number;
  storageBytes: number;
  createdAt: string;
}

export interface AdminProjectDTO {
  id: string;
  title: string;
  originalFilename: string;
  ownerEmail: string | null;
  ownerName: string | null;
  status: ProjectStatus;
  progressPercent: number;
  fileSizeBytes: number;
  durationSeconds: number | null;
  language: ProjectLanguage;
  highlightCount: number;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminExportDTO {
  id: string;
  projectId: string;
  projectTitle: string;
  ownerEmail: string | null;
  exportType: ExportType;
  format: ExportFormat;
  status: ExportStatus;
  fileSizeBytes: number | null;
  errorMessage: string | null;
  createdAt: string;
  completedAt: string | null;
}

export type AiProviderTarget = 'asr' | 'llm';
export type AsrProviderType = 'groq' | 'openai-compatible' | 'elevenlabs' | 'faster-whisper';

export interface SelfHostedAsrPublicInfoDTO {
  enabled: boolean;
  available: boolean;
  model: string;
  defaultLanguage: FasterWhisperLanguage;
}

export interface SystemAsrSettingsDTO {
  asrDefaultProvider: AsrSelectionMode;
  allowSelfHostedAsr: boolean;
  fasterWhisperUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  model: string;
  language: FasterWhisperLanguage;
  computeType: string;
  vadEnabled: boolean;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface AsrHealthStatusDTO {
  ok: boolean;
  provider: 'faster-whisper';
  status: string;
  model?: string;
  computeType?: string;
  device?: string;
  latencyMs: number;
  message: string;
}

export interface AsrProviderSnapshot {
  selection: AsrSelectionMode;
  provider: AsrProviderType;
  model: string;
  languageMode: ProjectLanguage;
}

export interface AiSettingsDTO {
  asrSelection: AsrSelectionMode;
  selfHostedAsr: SelfHostedAsrPublicInfoDTO;
  asr: {
    provider: AsrProviderType;
    baseUrl: string;
    model: string;
    hasKey: boolean;
    keyHint: string | null;
    verifiedAt: string | null;
  };
  llm: {
    provider: 'openai-compatible';
    baseUrl: string;
    model: string;
    hasKey: boolean;
    keyHint: string | null;
    verifiedAt: string | null;
  };
  /** All saved LLM keys for this user; one of them is the active key. */
  llmKeys: LlmKeyDTO[];
  activeLlmKeyId: string | null;
  aiReady: boolean;
  updatedAt: string | null;
}

export interface LlmKeyDTO {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  keyHint: string;
  verifiedAt: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface AiTestResultDTO {
  target: AiProviderTarget;
  ok: boolean;
  message: string;
  latencyMs: number;
  modelFound?: boolean;
  /** Label of the saved LLM key that was tested, when known. */
  label?: string | null;
}

export interface ProjectDTO {
  id: string;
  title: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  language: ProjectLanguage;
  targetClipMinSec: number;
  targetClipMaxSec: number;
  status: ProjectStatus;
  progressPercent: number;
  statusMessage: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  expiresAt: string;
  processedAt: string | null;
  hasTranscript?: boolean;
  /** Origin of the source media: direct browser upload or remote URL import. */
  sourceKind?: 'upload' | 'url';
  /** Original remote URL when the project was created via URL import. */
  sourceUrl?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface HighlightDTO {
  id: string;
  projectId: string;
  rank: number;
  startSegmentId: string;
  endSegmentId: string;
  title: string;
  summary: string;
  viralityScore: number;
  reasoning: string;
  transcriptExcerpt: string;
  rawStartSec: number;
  rawEndSec: number;
  snappedStartSec: number;
  snappedEndSec: number;
  userStartSec: number;
  userEndSec: number;
  isSelected: boolean;
  updatedAt: string;
}

export interface CreateProjectResponseDTO {
  project: ProjectDTO;
  upload: {
    method: 'PUT';
    url: string;
    headers: Record<string, string>;
    storageKey: string;
    expiresInSeconds: number;
  };
}

export interface ExportDTO {
  id: string;
  projectId: string;
  highlightId: string | null;
  exportType: ExportType;
  format: ExportFormat;
  status: ExportStatus;
  progressPercent: number;
  fileSizeBytes: number | null;
  durationSeconds: number | null;
  downloadUrl: string | null;
  downloadFilename: string | null;
  errorMessage: string | null;
  renderSettings: Record<string, unknown>;
  expiresAt: string;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

