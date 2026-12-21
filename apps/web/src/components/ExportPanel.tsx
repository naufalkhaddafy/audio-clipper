'use client';

import type { ExportDTO } from '@clipper/shared';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileArchive,
  FileAudio2,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import { formatBytes, formatDurationLabel } from '@/lib/format';

interface ExportPanelProps {
  exportsList: ExportDTO[];
  loading: boolean;
  onRefresh: () => void;
}

const EXPORT_STATUS_LABEL = {
  QUEUED: 'Dalam Antrean',
  PROCESSING: 'Memproses FFmpeg',
  READY: 'Siap Diunduh',
  FAILED: 'Gagal',
  EXPIRED: 'Kedaluwarsa',
} as const;

export function ExportPanel({
  exportsList,
  loading,
  onRefresh,
}: ExportPanelProps) {
  if (exportsList.length === 0 && !loading) {
    return null;
  }

  return (
    <div className="mb-6 rounded-2xl border border-studio-border bg-studio-panel p-4 sm:p-5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">
            Riwayat & Antrean Ekspor
          </h2>
          <p className="text-[11px] text-zinc-400">
            Dipotong dari file audio asli • Normalisasi -14 LUFS • Fade-in/out 150 ms
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1 rounded-lg border border-studio-border bg-studio-elevated px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-zinc-500"
          title="Muat ulang daftar ekspor"
        >
          <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
          Segarkan
        </button>
      </div>

      <div className="space-y-2.5">
        {exportsList.map((item) => {
          const isActive = item.status === 'QUEUED' || item.status === 'PROCESSING';
          const isReady = item.status === 'READY';
          const isFailed = item.status === 'FAILED';
          const label =
            typeof item.renderSettings?.label === 'string'
              ? item.renderSettings.label
              : item.downloadFilename ?? item.format.toUpperCase();

          return (
            <div
              key={item.id}
              className={`flex flex-col gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                isReady
                  ? 'border-emerald-500/30 bg-emerald-500/5'
                  : isFailed
                    ? 'border-rose-500/30 bg-rose-500/10'
                    : 'border-amber-500/30 bg-amber-500/5'
              }`}
            >
              <div className="flex min-w-0 items-start gap-3">
                <div className="mt-0.5 shrink-0">
                  {item.exportType === 'batch_zip' ? (
                    <FileArchive className="h-5 w-5 text-amber-400" />
                  ) : (
                    <FileAudio2 className="h-5 w-5 text-sky-400" />
                  )}
                </div>

                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-xs font-semibold text-zinc-100">
                      {label}
                    </span>
                    <span className="rounded bg-studio-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase text-zinc-300">
                      {item.format}
                    </span>
                  </div>

                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-400">
                    {isActive && (
                      <span className="inline-flex items-center gap-1 text-amber-300">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        {EXPORT_STATUS_LABEL[item.status]} ({item.progressPercent}%)
                      </span>
                    )}
                    {isReady && (
                      <span className="inline-flex items-center gap-1 text-emerald-300">
                        <CheckCircle2 className="h-3 w-3" />
                        {EXPORT_STATUS_LABEL[item.status]}
                      </span>
                    )}
                    {isFailed && (
                      <span className="inline-flex items-center gap-1 text-rose-300">
                        <AlertCircle className="h-3 w-3" />
                        {item.errorMessage ?? 'Ekspor gagal.'}
                      </span>
                    )}
                    {item.fileSizeBytes !== null && (
                      <>
                        <span>•</span>
                        <span>{formatBytes(item.fileSizeBytes)}</span>
                      </>
                    )}
                    {item.durationSeconds !== null && (
                      <>
                        <span>•</span>
                        <span>{formatDurationLabel(item.durationSeconds)}</span>
                      </>
                    )}
                  </div>

                  {isActive && (
                    <div className="mt-2 h-1.5 w-48 overflow-hidden rounded-full bg-zinc-800 sm:w-64">
                      <div
                        className="h-full rounded-full bg-amber-400 transition-all duration-300"
                        style={{ width: `${Math.max(8, item.progressPercent)}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>

              {isReady && item.downloadUrl && (
                <a
                  href={item.downloadUrl}
                  download={item.downloadFilename ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-emerald-400"
                >
                  <Download className="h-3.5 w-3.5" />
                  Unduh
                </a>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
