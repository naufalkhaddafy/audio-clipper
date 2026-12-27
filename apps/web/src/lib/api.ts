import type {
  AdminExportDTO,
  AdminOverviewDTO,
  AdminProjectDTO,
  AdminUserDTO,
  AiProviderTarget,
  AiSettingsDTO,
  AiTestResultDTO,
  AppTheme,
  AsrHealthStatusDTO,
  AsrProviderType,
  AsrSelectionMode,
  CreateProjectResponseDTO,
  ExportDTO,
  FasterWhisperLanguage,
  HighlightDTO,
  ProjectDTO,
  ProjectLanguage,
  SessionUserDTO,
  SiteIconName,
  SiteIconType,
  SystemAsrSettingsDTO,
  SystemConfigDTO,
  UserRole,
} from '@clipper/shared';
import type { EditorDataDTO } from './types';

export const API_BASE_URL = (
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000'
).replace(/\/+$/, '');

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function parseErrorMessage(response: Response): Promise<{ message: string; code?: string }> {
  try {
    const body = (await response.json()) as {
      error?: string;
      message?: string;
    };
    return {
      code: body.error,
      message: body.message ?? body.error ?? `Permintaan gagal (${response.status})`,
    };
  } catch {
    return { message: `Permintaan gagal (${response.status})` };
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(`${API_BASE_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (!response.ok) {
    const err = await parseErrorMessage(response);
    throw new ApiError(err.message, response.status, err.code);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}

// ----------------------------------------------------------------------------
// Authentication (Required Login)
// ----------------------------------------------------------------------------

export async function getCurrentUser(): Promise<SessionUserDTO | null> {
  try {
    const data = await apiFetch<{ user: SessionUserDTO }>('/api/auth/me');
    return data.user;
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      return null;
    }
    throw err;
  }
}

export async function registerUser(params: {
  displayName: string;
  email: string;
  password: string;
}): Promise<SessionUserDTO> {
  const data = await apiFetch<{ user: SessionUserDTO }>('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return data.user;
}

export async function loginUser(params: {
  email: string;
  password: string;
}): Promise<SessionUserDTO> {
  const data = await apiFetch<{ user: SessionUserDTO }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(params),
  });
  return data.user;
}

export async function logoutUser(): Promise<void> {
  await apiFetch<void>('/api/auth/logout', { method: 'POST' });
}

// ----------------------------------------------------------------------------
// BYOK AI Settings (AES-256-GCM encrypted at rest)
// ----------------------------------------------------------------------------

export async function getAiSettings(): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>('/api/settings/ai');
  return data.settings;
}

export async function saveAiSettings(payload: {
  asrSelection?: AsrSelectionMode;
  asr?: { provider?: AsrProviderType; baseUrl?: string; model?: string; apiKey?: string };
  llm?: { baseUrl?: string; model?: string; apiKey?: string };
}): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>('/api/settings/ai', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return data.settings;
}

export async function revealLlmKey(keyId?: string): Promise<string> {
  const data = await apiFetch<{ apiKey: string }>('/api/settings/ai/llm/reveal', {
    method: 'POST',
    body: JSON.stringify(keyId ? { keyId } : {}),
  });
  return data.apiKey;
}

export async function createLlmKey(payload: {
  label?: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  activate?: boolean;
}): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>('/api/settings/ai/llm/keys', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.settings;
}

export async function updateLlmKey(
  id: string,
  payload: { label?: string; baseUrl?: string; model?: string; apiKey?: string },
): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>(`/api/settings/ai/llm/keys/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  });
  return data.settings;
}

export async function activateLlmKey(id: string): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>(
    `/api/settings/ai/llm/keys/${id}/activate`,
    { method: 'POST' },
  );
  return data.settings;
}

export async function deleteLlmKey(id: string): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>(`/api/settings/ai/llm/keys/${id}`, {
    method: 'DELETE',
  });
  return data.settings;
}

export async function deleteAiKey(target: AiProviderTarget): Promise<AiSettingsDTO> {
  const data = await apiFetch<{ settings: AiSettingsDTO }>(`/api/settings/ai/${target}`, {
    method: 'DELETE',
  });
  return data.settings;
}

export async function testAiSettings(payload: {
  target: AiProviderTarget;
  keyId?: string;
  baseUrl?: string;
  model?: string;
  apiKey?: string;
}): Promise<AiTestResultDTO> {
  const data = await apiFetch<{ result: AiTestResultDTO }>('/api/settings/ai/test', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return data.result;
}

// ----------------------------------------------------------------------------
// Projects & Uploads
// ----------------------------------------------------------------------------

export async function listProjects(): Promise<ProjectDTO[]> {
  const data = await apiFetch<{ projects: ProjectDTO[] }>('/api/projects');
  return data.projects;
}

export async function getProject(projectId: string): Promise<ProjectDTO> {
  const data = await apiFetch<{ project: ProjectDTO }>(`/api/projects/${projectId}`);
  return data.project;
}

export async function createProject(params: {
  title?: string;
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  language: ProjectLanguage;
  targetClipMinSec: number;
  targetClipMaxSec: number;
}): Promise<CreateProjectResponseDTO> {
  return apiFetch<CreateProjectResponseDTO>('/api/projects', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

export async function createProjectFromUrl(params: {
  url: string;
  title?: string;
  language: ProjectLanguage;
  targetClipMinSec: number;
  targetClipMaxSec: number;
}): Promise<{ project: ProjectDTO; jobId: string }> {
  return apiFetch<{ project: ProjectDTO; jobId: string }>('/api/projects/from-url', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

/**
 * Upload to the same-origin API proxy with XHR so we can report accurate
 * byte-level progress (0-100%). No CORS involved: the API streams to storage.
 */
export function uploadProjectFile(params: {
  url: string;
  file: File;
  headers: Record<string, string>;
  onProgress: (percent: number) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', params.url, true);

    Object.entries(params.headers).forEach(([key, value]) => {
      xhr.setRequestHeader(key, value);
    });

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        params.onProgress(pct);
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        params.onProgress(100);
        resolve();
      } else {
        // Try to surface the API's own JSON error message when available.
        let detail = `HTTP ${xhr.status}`;
        try {
          const body = JSON.parse(xhr.responseText) as { error?: string; message?: string };
          detail = body.message ?? body.error ?? detail;
        } catch {
          /* non-JSON response, keep the status code */
        }
        reject(new Error(`Gagal mengunggah audio: ${detail}`));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Koneksi ke server terputus saat mengunggah. Periksa koneksi jaringan lalu coba lagi.'));
    };

    xhr.send(params.file);
  });
}

export async function confirmProjectUpload(
  projectId: string,
  durationSeconds?: number,
): Promise<ProjectDTO> {
  const data = await apiFetch<{ project: ProjectDTO }>(
    `/api/projects/${projectId}/confirm-upload`,
    {
      method: 'POST',
      body: JSON.stringify(durationSeconds ? { durationSeconds } : {}),
    },
  );
  return data.project;
}

export async function reanalyzeProject(
  projectId: string,
): Promise<{ project: ProjectDTO; jobId: string; reusedTranscript: boolean }> {
  return apiFetch<{ project: ProjectDTO; jobId: string; reusedTranscript: boolean }>(
    `/api/projects/${projectId}/reanalyze`,
    {
      method: 'POST',
    },
  );
}

export async function getEditorData(projectId: string): Promise<EditorDataDTO> {
  return apiFetch<EditorDataDTO>(`/api/projects/${projectId}/editor-data`);
}

export async function updateHighlight(
  projectId: string,
  highlightId: string,
  patch: {
    title?: string;
    userStartSec?: number;
    userEndSec?: number;
    isSelected?: boolean;
  },
): Promise<HighlightDTO> {
  const data = await apiFetch<{ highlight: HighlightDTO }>(
    `/api/projects/${projectId}/highlights/${highlightId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
    },
  );
  return data.highlight;
}

export async function deleteProject(projectId: string): Promise<void> {
  await apiFetch<void>(`/api/projects/${projectId}`, {
    method: 'DELETE',
  });
}

export function getProjectEventsUrl(projectId: string): string {
  return `${API_BASE_URL}/api/projects/${projectId}/events`;
}

// ----------------------------------------------------------------------------
// Exports (`queue-export`)
// ----------------------------------------------------------------------------

export async function createSingleExport(
  projectId: string,
  highlightId: string,
  format: 'mp3' | 'wav' | 'mp4',
): Promise<ExportDTO> {
  const data = await apiFetch<{ export: ExportDTO }>(`/api/projects/${projectId}/exports`, {
    method: 'POST',
    body: JSON.stringify({ exportType: 'single', highlightId, format }),
  });
  return data.export;
}

export async function createBatchZipExport(
  projectId: string,
  highlightIds: string[],
  clipFormat: 'mp3' | 'wav',
): Promise<ExportDTO> {
  const data = await apiFetch<{ export: ExportDTO }>(`/api/projects/${projectId}/exports`, {
    method: 'POST',
    body: JSON.stringify({ exportType: 'batch_zip', highlightIds, clipFormat }),
  });
  return data.export;
}

export async function listExports(projectId: string): Promise<ExportDTO[]> {
  const data = await apiFetch<{ exports: ExportDTO[] }>(`/api/projects/${projectId}/exports`);
  return data.exports;
}

export async function getExport(projectId: string, exportId: string): Promise<ExportDTO> {
  const data = await apiFetch<{ export: ExportDTO }>(
    `/api/projects/${projectId}/exports/${exportId}`,
  );
  return data.export;
}

// ----------------------------------------------------------------------------
// Admin Panel (Role: admin)
// ----------------------------------------------------------------------------

export async function getAdminOverview(): Promise<AdminOverviewDTO> {
  const data = await apiFetch<{ overview: AdminOverviewDTO }>('/api/admin/overview');
  return data.overview;
}

export async function listAdminUsers(): Promise<AdminUserDTO[]> {
  const data = await apiFetch<{ users: AdminUserDTO[] }>('/api/admin/users');
  return data.users;
}

export async function updateAdminUserRole(
  userId: string,
  role: UserRole,
): Promise<{ id: string; role: UserRole }> {
  const data = await apiFetch<{ user: { id: string; role: UserRole } }>(
    `/api/admin/users/${userId}/role`,
    {
      method: 'PATCH',
      body: JSON.stringify({ role }),
    },
  );
  return data.user;
}

export async function deleteAdminUser(userId: string): Promise<void> {
  await apiFetch<void>(`/api/admin/users/${userId}`, {
    method: 'DELETE',
  });
}

export async function listAdminProjects(): Promise<AdminProjectDTO[]> {
  const data = await apiFetch<{ projects: AdminProjectDTO[] }>('/api/admin/projects');
  return data.projects;
}

export async function deleteAdminProject(projectId: string): Promise<void> {
  await apiFetch<void>(`/api/admin/projects/${projectId}`, {
    method: 'DELETE',
  });
}

export async function listAdminExports(): Promise<AdminExportDTO[]> {
  const data = await apiFetch<{ exports: AdminExportDTO[] }>('/api/admin/exports');
  return data.exports;
}

export async function getAdminAsrSettings(): Promise<{
  settings: SystemAsrSettingsDTO;
  health: AsrHealthStatusDTO;
}> {
  return apiFetch<{ settings: SystemAsrSettingsDTO; health: AsrHealthStatusDTO }>(
    '/api/admin/asr-settings',
  );
}

export async function saveAdminAsrSettings(payload: {
  asrDefaultProvider?: AsrSelectionMode;
  allowSelfHostedAsr?: boolean;
  fasterWhisperUrl?: string;
  apiKey?: string;
  model?: string;
  language?: FasterWhisperLanguage;
  computeType?: string;
  vadEnabled?: boolean;
}): Promise<{ settings: SystemAsrSettingsDTO; health: AsrHealthStatusDTO }> {
  return apiFetch<{ settings: SystemAsrSettingsDTO; health: AsrHealthStatusDTO }>(
    '/api/admin/asr-settings',
    {
      method: 'PUT',
      body: JSON.stringify(payload),
    },
  );
}

export async function deleteAdminAsrApiKey(): Promise<SystemAsrSettingsDTO> {
  const data = await apiFetch<{ settings: SystemAsrSettingsDTO }>(
    '/api/admin/asr-settings/api-key',
    { method: 'DELETE' },
  );
  return data.settings;
}

export async function testAdminAsrHealth(
  fasterWhisperUrl?: string,
): Promise<AsrHealthStatusDTO> {
  const data = await apiFetch<{ health: AsrHealthStatusDTO }>(
    '/api/admin/asr-settings/test',
    {
      method: 'POST',
      body: JSON.stringify(fasterWhisperUrl ? { fasterWhisperUrl } : {}),
    },
  );
  return data.health;
}

// ----------------------------------------------------------------------------
// Global System Configuration (branding & default theme)
// ----------------------------------------------------------------------------

export async function getSystemConfig(): Promise<SystemConfigDTO> {
  const data = await apiFetch<{ config: SystemConfigDTO }>('/api/system-config');
  return data.config;
}

export async function saveAdminSystemConfig(payload: {
  siteTitle: string;
  siteTagline: string;
  siteDescription: string;
  siteIconType: SiteIconType;
  siteIconName: SiteIconName;
  siteIconDataUrl?: string | null;
  defaultTheme: AppTheme;
}): Promise<SystemConfigDTO> {
  const data = await apiFetch<{ config: SystemConfigDTO }>('/api/admin/system-config', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return data.config;
}

export async function resetAdminSystemIcon(): Promise<SystemConfigDTO> {
  const data = await apiFetch<{ config: SystemConfigDTO }>('/api/admin/system-config/icon', {
    method: 'DELETE',
  });
  return data.config;
}
