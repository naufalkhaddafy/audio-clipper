'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  QUEUE_NAMES,
  type ExportDTO,
  type HighlightDTO,
  type ProjectProgressEvent,
  type SessionUserDTO,
  type TranscriptWord,
} from '@clipper/shared';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Download,
  FileArchive,
  Loader2,
  Sparkles,
} from 'lucide-react';
import { Header } from './Header';
import { HighlightCard } from './HighlightCard';
import { WaveformEditor } from './WaveformEditor';
import { TranscriptPanel } from './TranscriptPanel';
import { ExportPanel } from './ExportPanel';
import {
  createBatchZipExport,
  createSingleExport,
  getExport,
  getProjectEventsUrl,
  listExports,
  updateHighlight,
} from '@/lib/api';
import {
  LANGUAGE_LABELS,
  formatDurationLabel,
  roundTenth,
} from '@/lib/format';
import type { EditorDataDTO } from '@/lib/types';

interface EditorWorkspaceProps {
  initialData: EditorDataDTO;
  user?: SessionUserDTO | null;
}

export function EditorWorkspace({ initialData, user }: EditorWorkspaceProps) {
  const { project, media, transcript } = initialData;
  const [highlights, setHighlights] = useState<HighlightDTO[]>(initialData.highlights);
  const [activeId, setActiveId] = useState<string | null>(
    initialData.highlights[0]?.id ?? null,
  );
  const [currentTime, setCurrentTime] = useState(0);
  const [seekRequest, setSeekRequest] = useState<{ time: number; nonce: number } | null>(
    null,
  );
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');

  const [exportsList, setExportsList] = useState<ExportDTO[]>([]);
  const [exportsLoading, setExportsLoading] = useState(false);
  const [submittingExport, setSubmittingExport] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [batchFormat, setBatchFormat] = useState<'mp3' | 'wav'>('mp3');

  const saveTimerRef = useRef<number | null>(null);

  const activeHighlight =
    highlights.find((h) => h.id === activeId) ?? highlights[0] ?? null;

  const selectedHighlights = highlights.filter((h) => h.isSelected);
  const selectedCount = selectedHighlights.length;
  const totalDuration =
    project.durationSeconds ?? media.waveformMetadata.durationSeconds ?? 0;

  const refreshExports = useCallback(async () => {
    setExportsLoading(true);
    try {
      const items = await listExports(project.id);
      setExportsList(items);
    } catch {
      // Keep UI responsive
    } finally {
      setExportsLoading(false);
    }
  }, [project.id]);

  useEffect(() => {
    void refreshExports();
  }, [refreshExports]);

  // Listen to live `queue:export` SSE events so download buttons appear immediately.
  useEffect(() => {
    const source = new EventSource(getProjectEventsUrl(project.id), {
      withCredentials: true,
    });

    source.addEventListener('progress', (rawEvent) => {
      try {
        const evt = JSON.parse((rawEvent as MessageEvent).data) as ProjectProgressEvent;
        if (evt.queueName !== QUEUE_NAMES.EXPORT || !evt.exportId) return;

        if (evt.stage === 'READY' || evt.stage === 'FAILED') {
          void getExport(project.id, evt.exportId)
            .then((fresh) => {
              setExportsList((prev) => {
                const exists = prev.some((e) => e.id === fresh.id);
                if (!exists) return [fresh, ...prev];
                return prev.map((e) => (e.id === fresh.id ? fresh : e));
              });
            })
            .catch(() => {
              void refreshExports();
            });
          return;
        }

        setExportsList((prev) =>
          prev.map((e) =>
            e.id === evt.exportId
              ? {
                  ...e,
                  status: evt.stage as ExportDTO['status'],
                  progressPercent: evt.progressPercent,
                }
              : e,
          ),
        );
      } catch {
        // Ignore malformed event
      }
    });

    return () => {
      source.close();
    };
  }, [project.id, refreshExports]);

  // Gentle polling safety net while any export is active in case SSE reconnects.
  useEffect(() => {
    const hasActive = exportsList.some(
      (item) => item.status === 'QUEUED' || item.status === 'PROCESSING',
    );
    if (!hasActive) return;

    const timer = window.setInterval(() => {
      void refreshExports();
    }, 5000);

    return () => window.clearInterval(timer);
  }, [exportsList, refreshExports]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, []);

  const persistHighlightPatch = useCallback(
    (
      highlightId: string,
      patch: { userStartSec?: number; userEndSec?: number; isSelected?: boolean },
    ) => {
      setSaveState('saving');
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
      }
      saveTimerRef.current = window.setTimeout(async () => {
        try {
          const updated = await updateHighlight(project.id, highlightId, patch);
          setHighlights((prev) =>
            prev.map((h) => (h.id === updated.id ? updated : h)),
          );
          setSaveState('saved');
          window.setTimeout(() => setSaveState('idle'), 1800);
        } catch {
          setSaveState('error');
        }
      }, 300);
    },
    [project.id],
  );

  const handleRegionChange = useCallback(
    (start: number, end: number) => {
      if (!activeHighlight) return;
      const nextStart = roundTenth(start);
      const nextEnd = roundTenth(end);

      setHighlights((prev) =>
        prev.map((h) =>
          h.id === activeHighlight.id
            ? { ...h, userStartSec: nextStart, userEndSec: nextEnd }
            : h,
        ),
      );
      persistHighlightPatch(activeHighlight.id, {
        userStartSec: nextStart,
        userEndSec: nextEnd,
      });
    },
    [activeHighlight, persistHighlightPatch],
  );

  const handleResetToAi = () => {
    if (!activeHighlight) return;
    handleRegionChange(activeHighlight.snappedStartSec, activeHighlight.snappedEndSec);
  };

  const handleToggleSelect = (highlightId: string, selected: boolean) => {
    setHighlights((prev) =>
      prev.map((h) => (h.id === highlightId ? { ...h, isSelected: selected } : h)),
    );
    persistHighlightPatch(highlightId, { isSelected: selected });
  };

  const handleSeekToWord = (word: TranscriptWord) => {
    setSeekRequest({ time: word.start, nonce: Date.now() });
    setCurrentTime(word.start);
  };

  const flushActiveTrimBeforeExport = async (highlight: HighlightDTO) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await updateHighlight(project.id, highlight.id, {
        userStartSec: highlight.userStartSec,
        userEndSec: highlight.userEndSec,
      });
    }
  };

  const handleSingleExport = async (format: 'mp3' | 'wav' | 'mp4') => {
    if (!activeHighlight) return;
    setExportError(null);
    setSubmittingExport(format);

    try {
      await flushActiveTrimBeforeExport(activeHighlight);
      const created = await createSingleExport(project.id, activeHighlight.id, format);
      setExportsList((prev) => [created, ...prev.filter((e) => e.id !== created.id)]);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Gagal membuat job ekspor klip.',
      );
    } finally {
      setSubmittingExport(null);
    }
  };

  const handleBatchZipExport = async () => {
    if (selectedCount === 0) return;
    setExportError(null);
    setSubmittingExport('zip');

    try {
      if (activeHighlight) {
        await flushActiveTrimBeforeExport(activeHighlight);
      }
      const created = await createBatchZipExport(
        project.id,
        selectedHighlights.map((h) => h.id),
        batchFormat,
      );
      setExportsList((prev) => [created, ...prev.filter((e) => e.id !== created.id)]);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : 'Gagal membuat job ekspor batch ZIP.',
      );
    } finally {
      setSubmittingExport(null);
    }
  };

  return (
    <div className="min-h-screen bg-studio-bg pb-12">
      <Header
        user={user}
        rightSlot={
          <div className="flex items-center gap-2 sm:gap-3">
            {saveState === 'saving' && (
              <span className="inline-flex items-center gap-1.5 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                Menyimpan...
              </span>
            )}
            {saveState === 'saved' && (
              <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400">
                <CheckCircle2 className="h-3.5 w-3.5" />
                Tersimpan
              </span>
            )}
            {saveState === 'error' && (
              <span className="text-xs text-rose-400">Gagal menyimpan</span>
            )}
            <Link
              href="/dashboard"
              className="inline-flex items-center gap-1.5 rounded-lg border border-studio-border bg-studio-elevated px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:border-zinc-500"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Proyek Lain
            </Link>
          </div>
        }
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {/* Project Header & Export Bar */}
        <div className="mb-6 flex flex-col gap-4 rounded-2xl border border-studio-border bg-studio-panel p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold tracking-tight text-zinc-100 sm:text-xl">
              {project.title}
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-2.5 text-xs text-zinc-400">
              <span>{formatDurationLabel(project.durationSeconds)}</span>
              <span>•</span>
              <span>{LANGUAGE_LABELS[project.language]}</span>
              <span>•</span>
              <span className="inline-flex items-center gap-1 text-amber-300">
                <Sparkles className="h-3 w-3" />
                {highlights.length} highlight terdeteksi
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activeHighlight || submittingExport !== null}
              onClick={() => void handleSingleExport('mp3')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-studio-border bg-studio-elevated px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-50"
            >
              {submittingExport === 'mp3' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Ekspor MP3
            </button>
            <button
              type="button"
              disabled={!activeHighlight || submittingExport !== null}
              onClick={() => void handleSingleExport('wav')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-studio-border bg-studio-elevated px-3.5 py-2 text-xs font-semibold text-zinc-100 transition hover:border-amber-500/60 hover:text-amber-300 disabled:opacity-50"
            >
              {submittingExport === 'wav' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Ekspor WAV
            </button>
            <button
              type="button"
              disabled={!activeHighlight || submittingExport !== null}
              onClick={() => void handleSingleExport('mp4')}
              title="Video vertikal 1080x1920 + caption (siap Reels/TikTok/Shorts)"
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/50 bg-amber-500/10 px-3.5 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-50"
            >
              {submittingExport === 'mp4' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              Ekspor MP4 Vertikal
            </button>

            <div className="inline-flex items-center overflow-hidden rounded-xl border border-amber-500/50 bg-studio-elevated">
              <select
                value={batchFormat}
                onChange={(e) => setBatchFormat(e.target.value as 'mp3' | 'wav')}
                aria-label="Format klip di dalam ZIP"
                className="bg-transparent px-2.5 py-2 font-mono text-[11px] font-semibold uppercase text-amber-200 outline-none"
              >
                <option value="mp3" className="bg-studio-panel text-zinc-100">
                  MP3
                </option>
                <option value="wav" className="bg-studio-panel text-zinc-100">
                  WAV
                </option>
              </select>
              <button
                type="button"
                disabled={selectedCount === 0 || submittingExport !== null}
                onClick={() => void handleBatchZipExport()}
                className="inline-flex items-center gap-1.5 bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400 disabled:opacity-50"
              >
                {submittingExport === 'zip' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileArchive className="h-3.5 w-3.5" />
                )}
                Batch ZIP ({selectedCount})
              </button>
            </div>
          </div>
        </div>

        {exportError && (
          <div className="mb-5 flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
            <span>{exportError}</span>
          </div>
        )}

        <ExportPanel
          exportsList={exportsList}
          loading={exportsLoading}
          onRefresh={() => void refreshExports()}
        />

        {/* Main 2-column workspace */}
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Left: Highlights list */}
          <aside className="space-y-3 lg:col-span-4 xl:col-span-4">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-sm font-semibold text-zinc-100">
                Rekomendasi Highlight
              </h2>
              <span className="text-[11px] text-zinc-400">
                {selectedCount}/{highlights.length} dipilih
              </span>
            </div>

            <div className="max-h-[calc(100vh-220px)] space-y-3 overflow-y-auto pr-1">
              {highlights.map((highlight) => (
                <HighlightCard
                  key={highlight.id}
                  highlight={highlight}
                  isActive={highlight.id === activeHighlight?.id}
                  onActivate={() => {
                    setActiveId(highlight.id);
                    setSeekRequest({ time: highlight.userStartSec, nonce: Date.now() });
                  }}
                  onToggleSelect={(selected) => handleToggleSelect(highlight.id, selected)}
                />
              ))}
            </div>
          </aside>

          {/* Right: Waveform editor + Synced transcript */}
          <section className="min-w-0 space-y-6 lg:col-span-8 xl:col-span-8">
            {activeHighlight ? (
              <>
                <WaveformEditor
                  audioUrl={media.audioUrl}
                  peaksUrl={media.peaksUrl}
                  durationSeconds={totalDuration}
                  regionStart={activeHighlight.userStartSec}
                  regionEnd={activeHighlight.userEndSec}
                  snappedStart={activeHighlight.snappedStartSec}
                  snappedEnd={activeHighlight.snappedEndSec}
                  seekRequest={seekRequest}
                  onTimeUpdate={setCurrentTime}
                  onRegionChange={handleRegionChange}
                  onResetToAi={handleResetToAi}
                />

                {/* Active Highlight Info Strip */}
                <div className="rounded-xl border border-studio-border bg-studio-panel px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-amber-300">
                      Klip #{activeHighlight.rank}
                    </span>
                    <span className="font-mono text-[11px] text-zinc-500">
                      Segmen {activeHighlight.startSegmentId}–{activeHighlight.endSegmentId}
                    </span>
                    <h3 className="text-sm font-semibold text-zinc-100">
                      {activeHighlight.title}
                    </h3>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                    {activeHighlight.reasoning}
                  </p>
                </div>
              </>
            ) : (
              <div className="rounded-2xl border border-studio-border bg-studio-panel p-10 text-center text-sm text-zinc-400">
                Belum ada rekomendasi highlight untuk proyek ini.
              </div>
            )}

            <TranscriptPanel
              words={transcript?.words ?? []}
              segments={transcript?.segments ?? []}
              currentTime={currentTime}
              regionStart={activeHighlight?.userStartSec ?? 0}
              regionEnd={activeHighlight?.userEndSec ?? 0}
              onSeekToWord={handleSeekToWord}
            />
          </section>
        </div>
      </main>
    </div>
  );
}
