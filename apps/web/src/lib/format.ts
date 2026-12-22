import type { ProjectLanguage, ProjectStatus } from '@clipper/shared';

export function formatTimecode(seconds: number, includeTenths = true): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = Math.floor(safe % 60);
  const tenths = Math.floor((safe - Math.floor(safe)) * 10 + 1e-6);

  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  const base = hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
  return includeTenths ? `${base}.${tenths}` : base;
}

export function formatDurationLabel(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${seconds.toFixed(1).replace('.', ',')} dtk`;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}j ${m}m`;
  return `${m}m ${s}d`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

export const LANGUAGE_LABELS: Record<ProjectLanguage, string> = {
  auto: 'Otomatis (Auto)',
  ar: 'Bahasa Arab',
  id: 'Bahasa Indonesia',
  en: 'Bahasa Inggris',
  mixed: 'Campuran (AR/ID/EN)',
};

export const STATUS_LABELS: Record<ProjectStatus, string> = {
  UPLOADING: 'Mengunggah',
  PREPROCESSING: 'Preprocessing',
  TRANSCRIBING: 'Transkripsi',
  ANALYZING: 'Analisis AI',
  SNAPPING: 'Penyelarasan',
  READY: 'Siap Diedit',
  FAILED: 'Gagal',
  EXPIRED: 'Kedaluwarsa',
};

export function getScoreTone(score: number): string {
  if (score >= 85) {
    return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
  }
  if (score >= 70) {
    return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
  return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
}

export function getStatusBadgeTone(status: ProjectStatus): string {
  switch (status) {
    case 'READY':
      return 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30';
    case 'FAILED':
      return 'bg-rose-500/15 text-rose-300 border-rose-500/30';
    case 'EXPIRED':
      return 'bg-zinc-500/15 text-zinc-400 border-zinc-500/30';
    case 'UPLOADING':
      return 'bg-sky-500/15 text-sky-300 border-sky-500/30';
    default:
      return 'bg-amber-500/15 text-amber-300 border-amber-500/30';
  }
}
