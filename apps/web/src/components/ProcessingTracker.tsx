'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type {
  ProjectDTO,
  ProjectProgressEvent,
  ProjectStatus,
} from '@clipper/shared';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Loader2,
  Radio,
  RotateCcw,
  Sparkles,
  Waves,
} from 'lucide-react';
import { getProjectEventsUrl, reanalyzeProject } from '@/lib/api';

interface ProcessingTrackerProps {
  project: ProjectDTO;
  onReady: () => void;
  onProjectUpdate?: (status: ProjectStatus, message: string, progress: number) => void;
}

const PIPELINE_STEPS: Array<{
  stage: ProjectStatus;
  title: string;
  description: string;
}> = [
  {
    stage: 'UPLOADING',
    title: 'Mengunggah Audio',
    description: 'File dikirim langsung ke Object Storage via Presigned URL.',
  },
  {
    stage: 'PREPROCESSING',
    title: 'Preprocessing & Waveform',
    description: 'Membuat audio ASR ringan, waveform peaks, dan deteksi jeda hening.',
  },
  {
    stage: 'TRANSCRIBING',
    title: 'Transkripsi Otomatis',
    description: 'Ekstraksi teks dengan word-level timestamps akurat.',
  },
  {
    stage: 'ANALYZING',
    title: 'Deteksi Highlight AI',
    description: 'LLM memilih segmen menarik berbasis Segment-ID anti-halusinasi.',
  },
  {
    stage: 'SNAPPING',
    title: 'Penyelarasan Jeda Hening',
    description: 'Padding natural 0,3–0,5 detik agar kalimat tidak terpenggal.',
  },
  {
    stage: 'READY',
    title: 'Siap Diedit',
    description: 'Rekomendasi highlight dan editor waveform sudah siap digunakan.',
  },
];

const STAGE_ORDER = new Map<ProjectStatus, number>(
  PIPELINE_STEPS.map((s, idx) => [s.stage, idx]),
);

export function ProcessingTracker({
  project,
  onReady,
  onProjectUpdate,
}: ProcessingTrackerProps) {
  const [stage, setStage] = useState<ProjectStatus>(project.status);
  const [progress, setProgress] = useState<number>(project.progressPercent);
  const [message, setMessage] = useState<string>(
    project.statusMessage ?? 'Menghubungkan ke server progres real-time...',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    project.errorMessage,
  );
  const [connectionState, setConnectionState] = useState<'connecting' | 'live' | 'reconnecting'>(
    'connecting',
  );
  const [events, setEvents] = useState<ProjectProgressEvent[]>([]);
  const [streamNonce, setStreamNonce] = useState(0);
  const [retrying, setRetrying] = useState(false);

  const handleReanalyze = async () => {
    setRetrying(true);
    try {
      const res = await reanalyzeProject(project.id);
      setStage(res.project.status);
      setProgress(res.project.progressPercent);
      setMessage(
        res.project.statusMessage ??
          (res.reusedTranscript
            ? 'Menganalisis ulang highlight menggunakan transkrip tersimpan...'
            : 'Memproses ulang audio...'),
      );
      setErrorMessage(null);
      setConnectionState('connecting');
      setStreamNonce((n) => n + 1);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Gagal memulai analisis ulang.',
      );
    } finally {
      setRetrying(false);
    }
  };

  useEffect(() => {
    const source = new EventSource(getProjectEventsUrl(project.id), {
      withCredentials: true,
    });

    source.onopen = () => {
      setConnectionState('live');
    };

    source.onerror = () => {
      setConnectionState('reconnecting');
    };

    source.addEventListener('progress', (rawEvent) => {
      try {
        const parsed = JSON.parse((rawEvent as MessageEvent).data) as ProjectProgressEvent;
        const nextStage = parsed.stage as ProjectStatus;

        setStage(nextStage);
        setProgress(parsed.progressPercent);
        setMessage(parsed.message);
        setEvents((prev) => {
          if (parsed.eventId && prev.some((item) => item.eventId === parsed.eventId)) {
            return prev;
          }
          return [parsed, ...prev].slice(0, 12);
        });

        onProjectUpdate?.(nextStage, parsed.message, parsed.progressPercent);

        if (nextStage === 'FAILED') {
          setErrorMessage(parsed.message);
          source.close();
        } else if (nextStage === 'READY') {
          source.close();
          window.setTimeout(() => {
            onReady();
          }, 450);
        }
      } catch {
        // Ignore malformed SSE payload
      }
    });

    return () => {
      source.close();
    };
  }, [project.id, onReady, onProjectUpdate, streamNonce]);

  const currentIdx = STAGE_ORDER.get(stage) ?? 0;
  const isFailed = stage === 'FAILED';

  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
      <Link
        href="/dashboard"
        className="mb-6 inline-flex items-center gap-1.5 text-xs font-medium text-zinc-400 transition hover:text-zinc-100"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Kembali ke Daftar Proyek
      </Link>

      <div className="rounded-2xl border border-studio-border bg-studio-panel p-6 sm:p-8">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-studio-border bg-studio-elevated px-2.5 py-0.5 text-[11px] font-medium text-zinc-300">
                <Radio
                  className={`h-3 w-3 ${
                    isFailed
                      ? 'text-rose-400'
                      : connectionState === 'live'
                        ? 'animate-pulse text-emerald-400'
                        : 'text-amber-400'
                  }`}
                />
                {isFailed
                  ? 'Proses Berhenti'
                  : connectionState === 'live'
                    ? 'Terhubung Langsung (SSE)'
                    : connectionState === 'reconnecting'
                      ? 'Menghubungkan ulang...'
                      : 'Menghubungkan...'}
              </span>
            </div>
            <h1 className="mt-3 text-xl font-bold tracking-tight text-zinc-100">
              {project.title}
            </h1>
            <p className="mt-1 text-sm text-zinc-400">{message}</p>
          </div>

          <div className="text-right">
            <span
              className={`font-mono text-3xl font-bold ${
                isFailed ? 'text-rose-400' : 'text-amber-400'
              }`}
            >
              {isFailed ? '!' : `${progress}%`}
            </span>
            <p className="text-[11px] text-zinc-500">Progres Pipeline</p>
          </div>
        </div>

        {/* Main Progress Bar */}
        <div className="mt-6 h-2.5 overflow-hidden rounded-full bg-zinc-800">
          <div
            className={`h-full rounded-full transition-all duration-500 ${
              isFailed
                ? 'bg-rose-500'
                : 'bg-gradient-to-r from-amber-500 via-amber-400 to-emerald-400'
            }`}
            style={{ width: `${Math.max(4, isFailed ? 100 : progress)}%` }}
          />
        </div>

        {/* Failure Alert */}
        {isFailed && (
          <div className="mt-6 rounded-xl border border-rose-500/30 bg-rose-500/10 p-4">
            <div className="flex items-start gap-3">
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-rose-200">
                  Terjadi Kendala Saat Memproses Audio
                </h2>
                <p className="mt-1 text-xs leading-relaxed text-rose-300/90">
                  {errorMessage ?? 'Terjadi kesalahan internal pada worker.'}
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => void handleReanalyze()}
                    disabled={retrying}
                    className="inline-flex items-center gap-2 rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-60"
                  >
                    {retrying ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RotateCcw className="h-3.5 w-3.5" />
                    )}
                    {project.hasTranscript
                      ? 'Analisis Ulang (Gunakan Transkrip Tersimpan)'
                      : 'Coba Proses Ulang'}
                  </button>
                  <Link
                    href="/dashboard"
                    className="inline-flex items-center gap-2 rounded-lg bg-rose-500/20 px-3.5 py-2 text-xs font-medium text-rose-100 ring-1 ring-rose-500/40 transition hover:bg-rose-500/30"
                  >
                    Unggah Ulang File Audio
                  </Link>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Step-by-step Stages */}
        <ol className="mt-8 space-y-3">
          {PIPELINE_STEPS.map((step, idx) => {
            const isCompleted = !isFailed && (stage === 'READY' || idx < currentIdx);
            const isActive = !isFailed && stage !== 'READY' && idx === currentIdx;

            return (
              <li
                key={step.stage}
                className={`flex items-start gap-3.5 rounded-xl border p-3.5 transition ${
                  isActive
                    ? 'border-amber-500/40 bg-amber-500/10'
                    : isCompleted
                      ? 'border-emerald-500/25 bg-emerald-500/5'
                      : 'border-studio-border/60 bg-studio-elevated/40 opacity-60'
                }`}
              >
                <div className="mt-0.5 shrink-0">
                  {isCompleted ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : isActive ? (
                    <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
                  ) : step.stage === 'ANALYZING' ? (
                    <Sparkles className="h-5 w-5 text-zinc-500" />
                  ) : (
                    <Waves className="h-5 w-5 text-zinc-500" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-zinc-100">
                      {step.title}
                    </span>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-zinc-500">
                      {step.stage}
                    </span>
                  </div>
                  <p className="mt-0.5 text-xs text-zinc-400">{step.description}</p>
                </div>
              </li>
            );
          })}
        </ol>

        {/* Live Event Log */}
        {events.length > 0 && (
          <div className="mt-8 border-t border-studio-border pt-5">
            <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-400">
              Log Aktivitas Terbaru
            </h3>
            <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1 font-mono text-[11px]">
              {events.map((evt, idx) => (
                <li
                  key={evt.eventId ?? `${evt.stage}-${idx}`}
                  className="flex items-start gap-2 text-zinc-400"
                >
                  <span className="shrink-0 text-zinc-600">
                    {new Date(evt.createdAt).toLocaleTimeString('id-ID', {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })}
                  </span>
                  <span className="shrink-0 text-amber-400/90">[{evt.stage}]</span>
                  <span className="text-zinc-300">{evt.message}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
