'use client';

import Link from 'next/link';
import type { ProjectDTO } from '@clipper/shared';
import { ArrowRight, Clock, FileAudio2, Trash2 } from 'lucide-react';
import {
  LANGUAGE_LABELS,
  STATUS_LABELS,
  formatBytes,
  formatDurationLabel,
  getStatusBadgeTone,
} from '@/lib/format';

interface ProjectListProps {
  projects: ProjectDTO[];
  loading: boolean;
  onDelete: (projectId: string) => void;
}

export function ProjectList({ projects, loading, onDelete }: ProjectListProps) {
  if (loading) {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        {[1, 2].map((idx) => (
          <div
            key={idx}
            className="h-28 animate-pulse rounded-xl border border-studio-border bg-studio-panel"
          />
        ))}
      </div>
    );
  }

  if (projects.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-studio-border bg-studio-panel/60 px-6 py-10 text-center">
        <FileAudio2 className="mx-auto h-8 w-8 text-zinc-600" />
        <p className="mt-2 text-sm font-medium text-zinc-300">Belum ada proyek audio</p>
        <p className="mt-1 text-xs text-zinc-500">
          Unggah rekaman pertama Anda di atas untuk mulai memotong highlight otomatis.
        </p>
      </div>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {projects.map((project) => (
        <div
          key={project.id}
          className="group flex flex-col justify-between rounded-xl border border-studio-border bg-studio-panel p-4 transition hover:border-amber-500/40"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h3 className="truncate text-sm font-semibold text-zinc-100">
                {project.title}
              </h3>
              <p className="mt-0.5 truncate text-xs text-zinc-500">
                {project.originalFilename}
              </p>
            </div>
            <span
              className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${getStatusBadgeTone(project.status)}`}
            >
              {STATUS_LABELS[project.status]}
            </span>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-studio-border/70 pt-3">
            <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-zinc-400">
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" />
                {formatDurationLabel(project.durationSeconds)}
              </span>
              <span>•</span>
              <span>{formatBytes(project.fileSizeBytes)}</span>
              <span>•</span>
              <span>{LANGUAGE_LABELS[project.language]}</span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onDelete(project.id)}
                title="Hapus proyek"
                className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-rose-500/15 hover:text-rose-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
              <Link
                href={`/projects/${project.id}`}
                className="inline-flex items-center gap-1 rounded-lg bg-studio-elevated px-3 py-1.5 text-xs font-medium text-zinc-100 ring-1 ring-studio-border transition hover:bg-amber-500 hover:text-zinc-950 hover:ring-amber-500"
              >
                {project.status === 'READY' ? 'Buka Editor' : 'Lihat Progres'}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
