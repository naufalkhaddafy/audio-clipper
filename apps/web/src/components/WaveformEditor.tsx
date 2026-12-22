'use client';

import { useEffect, useRef, useState } from 'react';
import WaveSurfer from 'wavesurfer.js';
import RegionsPlugin, { type Region } from 'wavesurfer.js/dist/plugins/regions.esm.js';
import {
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatTimecode, roundTenth } from '@/lib/format';
import { normalizeAudiowaveformPeaks } from '@/lib/peaks';
import { useSystemConfig } from '@/components/SystemConfigProvider';

interface WaveformEditorProps {
  audioUrl: string;
  peaksUrl: string | null;
  durationSeconds: number;
  regionStart: number;
  regionEnd: number;
  snappedStart: number;
  snappedEnd: number;
  seekRequest: { time: number; nonce: number } | null;
  onTimeUpdate: (currentTime: number) => void;
  onRegionChange: (start: number, end: number) => void;
  onResetToAi: () => void;
}

export function WaveformEditor({
  audioUrl,
  peaksUrl,
  durationSeconds,
  regionStart,
  regionEnd,
  snappedStart,
  snappedEnd,
  seekRequest,
  onTimeUpdate,
  onRegionChange,
  onResetToAi,
}: WaveformEditorProps) {
  const { theme } = useSystemConfig();
  const containerRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const wsRef = useRef<WaveSurfer | null>(null);
  const regionRef = useRef<Region | null>(null);
  const suppressRegionEmitRef = useRef(false);
  const loopRegionRef = useRef(false);
  const boundsRef = useRef({ start: regionStart, end: regionEnd });
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onRegionChangeRef = useRef(onRegionChange);

  const [isReady, setIsReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [loopRegion, setLoopRegion] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [zoom, setZoom] = useState(12);
  const [peaksStatus, setPeaksStatus] = useState<'loading' | 'ready' | 'fallback'>('loading');

  useEffect(() => {
    boundsRef.current = { start: regionStart, end: regionEnd };
  }, [regionStart, regionEnd]);

  useEffect(() => {
    loopRegionRef.current = loopRegion;
  }, [loopRegion]);

  useEffect(() => {
    onTimeUpdateRef.current = onTimeUpdate;
  }, [onTimeUpdate]);

  useEffect(() => {
    onRegionChangeRef.current = onRegionChange;
  }, [onRegionChange]);

  // Keep Wavesurfer canvas colors crisp when switching between Light and Dark themes.
  useEffect(() => {
    wsRef.current?.setOptions({
      waveColor: theme === 'light' ? '#94a3b8' : '#3f465e',
      progressColor: theme === 'light' ? '#d97706' : '#f59e0b',
      cursorColor: theme === 'light' ? '#18181b' : '#fef3c7',
    });
  }, [theme]);

  // Initialize Wavesurfer with pre-computed BBC audiowaveform peaks + <audio> streaming.
  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      if (!containerRef.current || !audioRef.current) return;

      let normalizedPeaks: number[] | undefined;
      if (peaksUrl) {
        try {
          const response = await fetch(peaksUrl);
          if (response.ok) {
            const json = (await response.json()) as {
              bits?: number;
              channels?: number;
              length?: number;
              data?: number[];
            };
            const peaks = normalizeAudiowaveformPeaks(json);
            if (peaks.length > 0) {
              normalizedPeaks = peaks;
            }
          }
        } catch {
          // Graceful fallback if peaks URL temporarily fails
        }
      }

      if (cancelled || !containerRef.current || !audioRef.current) return;

      setPeaksStatus(normalizedPeaks ? 'ready' : 'fallback');

      const regionsPlugin = RegionsPlugin.create();

      const ws = WaveSurfer.create({
        container: containerRef.current,
        media: audioRef.current,
        // Passing pre-computed peaks + MediaElement prevents decoding 200 MB audio in RAM.
        peaks: normalizedPeaks ? [normalizedPeaks] : undefined,
        duration: durationSeconds > 0 ? durationSeconds : undefined,
        height: 112,
        normalize: true,
        waveColor: theme === 'light' ? '#94a3b8' : '#3f465e',
        progressColor: theme === 'light' ? '#d97706' : '#f59e0b',
        cursorColor: theme === 'light' ? '#18181b' : '#fef3c7',
        cursorWidth: 2,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        minPxPerSec: 12,
        autoScroll: true,
        autoCenter: true,
        plugins: [regionsPlugin],
      });

      wsRef.current = ws;

      const createActiveRegion = () => {
        regionsPlugin.clearRegions();
        const region = regionsPlugin.addRegion({
          id: 'active-highlight',
          start: boundsRef.current.start,
          end: boundsRef.current.end,
          color: 'rgba(245, 158, 11, 0.22)',
          drag: true,
          resize: true,
          minLength: 1,
        });
        regionRef.current = region;

        region.on('update-end', () => {
          if (suppressRegionEmitRef.current) return;
          const nextStart = Math.max(0, roundTenth(region.start));
          const maxDur = durationSeconds > 0 ? durationSeconds : ws.getDuration();
          const nextEnd = Math.min(maxDur, Math.max(nextStart + 1, roundTenth(region.end)));
          onRegionChangeRef.current(nextStart, nextEnd);
        });
      };

      ws.on('ready', () => {
        if (cancelled) return;
        setIsReady(true);
        createActiveRegion();
      });

      // With pre-computed peaks + MediaElement, immediately allow editing even before buffering metadata completes.
      if (normalizedPeaks && durationSeconds > 0) {
        setIsReady(true);
        createActiveRegion();
      }

      ws.on('play', () => setIsPlaying(true));
      ws.on('pause', () => setIsPlaying(false));
      ws.on('finish', () => setIsPlaying(false));

      ws.on('timeupdate', (time) => {
        setCurrentTime(time);
        onTimeUpdateRef.current(time);

        if (loopRegionRef.current && time >= boundsRef.current.end) {
          ws.setTime(boundsRef.current.start);
        }
      });
    };

    void init();

    return () => {
      cancelled = true;
      regionRef.current = null;
      if (wsRef.current) {
        wsRef.current.destroy();
        wsRef.current = null;
      }
      setIsReady(false);
    };
  }, [audioUrl, peaksUrl, durationSeconds]);

  // Sync Wavesurfer active region when highlight changes or user nudges start/end.
  useEffect(() => {
    const region = regionRef.current;
    const ws = wsRef.current;
    if (!region) return;

    const differs =
      Math.abs(region.start - regionStart) > 0.04 ||
      Math.abs(region.end - regionEnd) > 0.04;

    if (differs) {
      suppressRegionEmitRef.current = true;
      region.setOptions({ start: regionStart, end: regionEnd });
      suppressRegionEmitRef.current = false;
    }

    if (ws && !isPlaying) {
      const current = ws.getCurrentTime();
      if (current < regionStart - 0.5 || current > regionEnd + 0.5) {
        ws.setTime(regionStart);
      }
    }
  }, [regionStart, regionEnd, isPlaying]);

  // Handle transcript click-to-seek requests.
  useEffect(() => {
    if (!seekRequest || !wsRef.current) return;
    wsRef.current.setTime(Math.max(0, seekRequest.time));
    setCurrentTime(seekRequest.time);
  }, [seekRequest]);

  // Handle zoom updates cleanly.
  useEffect(() => {
    if (wsRef.current && isReady) {
      try {
        wsRef.current.zoom(zoom);
      } catch {
        // Ignore zoom call if media hasn't settled yet
      }
    }
  }, [zoom, isReady]);

  const togglePlay = () => {
    if (!wsRef.current) return;
    void wsRef.current.playPause();
  };

  const playClipFromStart = () => {
    if (!wsRef.current) return;
    setLoopRegion(true);
    wsRef.current.setTime(regionStart);
    void wsRef.current.play();
  };

  const nudgeStart = (delta: number) => {
    const nextStart = Math.max(0, Math.min(regionEnd - 1, roundTenth(regionStart + delta)));
    onRegionChange(nextStart, regionEnd);
  };

  const nudgeEnd = (delta: number) => {
    const nextEnd = Math.min(
      durationSeconds,
      Math.max(regionStart + 1, roundTenth(regionEnd + delta)),
    );
    onRegionChange(regionStart, nextEnd);
  };

  const clipDuration = Math.max(0, regionEnd - regionStart);
  const isModifiedFromAi =
    Math.abs(regionStart - roundTenth(snappedStart)) >= 0.1 ||
    Math.abs(regionEnd - roundTenth(snappedEnd)) >= 0.1;

  return (
    <div className="rounded-2xl border border-studio-border bg-studio-panel p-4 sm:p-5">
      {/* Native streaming audio element (no full-file RAM decode) */}
      <audio ref={audioRef} src={audioUrl} preload="metadata" className="hidden" />

      {/* Top metadata bar */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-zinc-400">
          <span className="font-semibold text-zinc-200">Editor Waveform</span>
          <span className="rounded-full border border-studio-border bg-studio-elevated px-2 py-0.5 text-[10px]">
            {peaksStatus === 'ready'
              ? 'Peaks Pre-Computed'
              : peaksStatus === 'loading'
                ? 'Memuat Peaks...'
                : 'Streaming Audio'}
          </span>
        </div>

        <div className="flex items-center gap-1.5 font-mono text-zinc-300">
          <span className="text-amber-400">{formatTimecode(currentTime)}</span>
          <span className="text-zinc-600">/</span>
          <span className="text-zinc-400">{formatTimecode(durationSeconds)}</span>
        </div>
      </div>

      {/* Waveform container */}
      <div className="relative overflow-x-auto rounded-xl border border-studio-border bg-studio-bg px-3 py-4">
        <div ref={containerRef} className="min-h-[112px] w-full" />
      </div>

      {/* Transport & precision 0.1s trim controls */}
      <div className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        {/* Playback controls */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={togglePlay}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-amber-500 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
          >
            {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {isPlaying ? 'Jeda' : 'Putar'}
          </button>

          <button
            type="button"
            onClick={playClipFromStart}
            className="inline-flex h-10 items-center gap-1.5 rounded-xl border border-studio-border bg-studio-elevated px-3 text-xs font-medium text-zinc-200 transition hover:border-amber-500/50 hover:text-amber-300"
          >
            <Play className="h-3.5 w-3.5" />
            Putar Klip
          </button>

          <button
            type="button"
            onClick={() => setLoopRegion((v) => !v)}
            title="Ulangi hanya area klip aktif"
            className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition ${
              loopRegion
                ? 'border-amber-500/70 bg-amber-500/15 text-amber-300'
                : 'border-studio-border bg-studio-elevated text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            Loop Klip
          </button>
        </div>

        {/* Fine 0.1s trim controls */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-xl border border-studio-border bg-studio-elevated px-2 py-1.5">
            <span className="mr-1 text-[10px] uppercase tracking-wider text-zinc-500">
              Awal
            </span>
            <button
              type="button"
              onClick={() => nudgeStart(-0.1)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100"
              title="Geser awal -0,1 detik"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[60px] text-center font-mono text-xs font-semibold text-zinc-100">
              {formatTimecode(regionStart)}
            </span>
            <button
              type="button"
              onClick={() => nudgeStart(0.1)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100"
              title="Geser awal +0,1 detik"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1 rounded-xl border border-studio-border bg-studio-elevated px-2 py-1.5">
            <span className="mr-1 text-[10px] uppercase tracking-wider text-zinc-500">
              Akhir
            </span>
            <button
              type="button"
              onClick={() => nudgeEnd(-0.1)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100"
              title="Geser akhir -0,1 detik"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <span className="min-w-[60px] text-center font-mono text-xs font-semibold text-zinc-100">
              {formatTimecode(regionEnd)}
            </span>
            <button
              type="button"
              onClick={() => nudgeEnd(0.1)}
              className="rounded p-1 text-zinc-400 hover:bg-zinc-700/60 hover:text-zinc-100"
              title="Geser akhir +0,1 detik"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>

          <span className="rounded-lg bg-amber-500/15 px-2.5 py-1.5 font-mono text-xs font-semibold text-amber-300 ring-1 ring-amber-500/30">
            {clipDuration.toFixed(1).replace('.', ',')} dtk
          </span>

          {isModifiedFromAi && (
            <button
              type="button"
              onClick={onResetToAi}
              className="inline-flex items-center gap-1 rounded-lg border border-studio-border bg-studio-elevated px-2.5 py-1.5 text-[11px] font-medium text-zinc-300 transition hover:border-amber-500/50 hover:text-amber-300"
              title="Kembalikan ke batas hasil snapping AI"
            >
              <RotateCcw className="h-3 w-3" />
              Reset AI
            </button>
          )}
        </div>
      </div>

      {/* Zoom bar */}
      <div className="mt-3 flex items-center justify-end gap-2 border-t border-studio-border/60 pt-3 text-xs text-zinc-400">
        <ZoomOut className="h-3.5 w-3.5" />
        <input
          type="range"
          min={4}
          max={80}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          className="h-1.5 w-28 cursor-pointer accent-amber-500"
          aria-label="Zoom waveform"
        />
        <ZoomIn className="h-3.5 w-3.5" />
        <span className="ml-1 font-mono text-[10px] text-zinc-500">
          Geser tepi klip untuk trim 0,1 dtk
        </span>
      </div>
    </div>
  );
}
