'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { TranscriptSegment, TranscriptWord } from '@clipper/shared';
import { AlertTriangle } from 'lucide-react';
import { containsArabic, getSegmentDirection } from '@/lib/bidi';
import { formatTimecode } from '@/lib/format';

interface TranscriptPanelProps {
  words: TranscriptWord[];
  segments: TranscriptSegment[];
  currentTime: number;
  regionStart: number;
  regionEnd: number;
  onSeekToWord: (word: TranscriptWord) => void;
  onSetClipStart?: (timeSec: number) => void;
  onSetClipEnd?: (timeSec: number) => void;
}

export function TranscriptPanel({
  words,
  segments,
  currentTime,
  regionStart,
  regionEnd,
  onSeekToWord,
}: TranscriptPanelProps) {
  const activeWordRef = useRef<HTMLButtonElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const wordsByIndex = useMemo(() => {
    const map = new Map<number, TranscriptWord>();
    for (const w of words) {
      map.set(w.index, w);
    }
    return map;
  }, [words]);

  const activeWordIdx = useMemo(() => {
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      if (currentTime >= w.start && currentTime <= w.end + 0.05) {
        return w.index;
      }
    }
    return -1;
  }, [words, currentTime]);

  useEffect(() => {
    if (activeWordRef.current && containerRef.current) {
      const container = containerRef.current;
      const el = activeWordRef.current;
      const top = el.offsetTop - container.offsetTop;
      const bottom = top + el.offsetHeight;
      if (top < container.scrollTop + 40 || bottom > container.scrollTop + container.clientHeight - 40) {
        container.scrollTo({
          top: Math.max(0, top - container.clientHeight / 3),
          behavior: 'smooth',
        });
      }
    }
  }, [activeWordIdx]);

  if (words.length === 0) {
    return (
      <div className="rounded-2xl border border-studio-border bg-studio-panel p-6 text-center text-sm text-zinc-400">
        Transkrip tidak tersedia untuk proyek ini.
      </div>
    );
  }

  return (
    <div className="flex flex-col rounded-2xl border border-studio-border bg-studio-panel">
      <div className="flex items-center justify-between border-b border-studio-border px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-sm font-semibold text-zinc-100">
            Transkrip Tersinkronisasi
          </h2>
          <p className="text-[11px] text-zinc-400">
            Klik kata mana saja untuk memutar langsung dari posisi tersebut.
          </p>
        </div>
        <div className="hidden items-center gap-3 text-[11px] text-zinc-400 sm:flex">
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500/35 ring-1 ring-amber-500/50" />
            Dalam klip aktif
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-400" />
            Kata diputar
          </span>
        </div>
      </div>

      <div
        ref={containerRef}
        className="max-h-[420px] space-y-3 overflow-y-auto px-4 py-4 sm:px-5"
      >
        {segments.map((segment) => {
          const segmentWords: TranscriptWord[] = [];
          for (let idx = segment.startWordIdx; idx <= segment.endWordIdx; idx++) {
            const w = wordsByIndex.get(idx);
            if (w) segmentWords.push(w);
          }

          const segmentInRegion =
            segment.end >= regionStart && segment.start <= regionEnd;
          const segmentDir = getSegmentDirection(segment.text, segment.language);
          const isRtl = segmentDir === 'rtl';

          return (
            <div
              key={segment.id}
              className={`rounded-xl border px-3 py-2.5 transition ${
                segmentInRegion
                  ? 'border-amber-500/30 bg-amber-500/5'
                  : segment.needsReview
                    ? 'border-amber-500/20 bg-amber-500/[0.03]'
                    : 'border-transparent hover:border-studio-border/60 hover:bg-studio-elevated/30'
              }`}
            >
              <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-[10px] text-zinc-500">
                <span className="rounded bg-studio-elevated px-1.5 py-0.5 text-zinc-400">
                  {segment.id}
                </span>
                <span>{formatTimecode(segment.start)}</span>
                {segment.language && (
                  <span className="rounded bg-studio-elevated px-1.5 py-0.5 uppercase text-zinc-400">
                    {segment.language}
                  </span>
                )}
                {segment.needsReview && (
                  <span
                    className="inline-flex items-center gap-1 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-sans text-[10px] font-medium text-amber-300"
                    title="Confidence transkripsi segmen ini rendah; silakan periksa ulang audio aslinya."
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    Perlu Tinjau
                  </span>
                )}
              </div>
              <p
                dir={segmentDir}
                className={`flex flex-wrap gap-x-1 gap-y-1 text-sm leading-relaxed ${
                  isRtl ? 'text-right font-normal tracking-normal' : 'text-left'
                }`}
              >
                {segmentWords.map((word) => {
                  const isPlayingWord = word.index === activeWordIdx;
                  const isInsideRegion =
                    word.end >= regionStart && word.start <= regionEnd;
                  const wordIsArabic = containsArabic(word.word);

                  return (
                    <button
                      key={word.index}
                      ref={isPlayingWord ? activeWordRef : null}
                      type="button"
                      onClick={() => onSeekToWord(word)}
                      title={`${formatTimecode(word.start)} – ${formatTimecode(word.end)}`}
                      className={`rounded px-0.5 transition ${
                        isPlayingWord
                          ? 'bg-emerald-400 font-semibold text-zinc-950'
                          : isInsideRegion
                            ? 'bg-amber-500/20 text-amber-100 hover:bg-amber-500/35'
                            : 'text-zinc-300 hover:bg-studio-elevated hover:text-zinc-50'
                      } ${wordIsArabic ? 'text-[15px] leading-loose' : ''}`}
                    >
                      <bdi>{word.word}</bdi>
                    </button>
                  );
                })}
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
