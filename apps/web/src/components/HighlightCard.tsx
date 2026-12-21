'use client';

import type { HighlightDTO } from '@clipper/shared';
import { Check, Clock, Sparkles } from 'lucide-react';
import { formatTimecode, getScoreTone } from '@/lib/format';

interface HighlightCardProps {
  highlight: HighlightDTO;
  isActive: boolean;
  onActivate: () => void;
  onToggleSelect: (selected: boolean) => void;
}

export function HighlightCard({
  highlight,
  isActive,
  onActivate,
  onToggleSelect,
}: HighlightCardProps) {
  const duration = Math.max(0, highlight.userEndSec - highlight.userStartSec);

  return (
    <article
      onClick={onActivate}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onActivate();
        }
      }}
      className={`cursor-pointer rounded-xl border p-4 text-left transition ${
        isActive
          ? 'border-amber-500/70 bg-amber-500/10 shadow-[0_0_0_1px_rgba(245,158,11,0.2)]'
          : 'border-studio-border bg-studio-panel hover:border-zinc-500/70 hover:bg-studio-elevated/60'
      }`}
    >
      {/* Top row: rank, score, batch checkbox */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-studio-elevated px-1.5 font-mono text-[11px] font-semibold text-zinc-300 ring-1 ring-studio-border">
            #{highlight.rank}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold ${getScoreTone(highlight.viralityScore)}`}
            title="Skor Potensi Menarik (1–100)"
          >
            <Sparkles className="h-3 w-3" />
            {highlight.viralityScore}
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect(!highlight.isSelected);
          }}
          title={
            highlight.isSelected
              ? 'Hapus dari pilihan ekspor batch ZIP'
              : 'Pilih untuk ekspor batch ZIP'
          }
          className={`flex h-5 w-5 items-center justify-center rounded border transition ${
            highlight.isSelected
              ? 'border-amber-500 bg-amber-500 text-zinc-950'
              : 'border-zinc-600 bg-transparent text-transparent hover:border-zinc-400'
          }`}
        >
          <Check className="h-3.5 w-3.5 stroke-[3]" />
        </button>
      </div>

      {/* Title & Summary */}
      <h3 className="mt-2.5 text-sm font-semibold leading-snug text-zinc-100">
        {highlight.title}
      </h3>
      <p className="mt-1.5 text-xs leading-relaxed text-zinc-300">
        {highlight.summary}
      </p>

      {/* AI Reasoning */}
      <div className="mt-2.5 rounded-lg border border-studio-border/80 bg-studio-bg/60 px-2.5 py-2">
        <p className="text-[11px] leading-relaxed text-zinc-400">
          <span className="font-semibold text-amber-300/90">Alasan AI:</span>{' '}
          {highlight.reasoning}
        </p>
      </div>

      {/* Time bounds & segment IDs */}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-studio-border/60 pt-2.5 font-mono text-[11px] text-zinc-400">
        <span className="inline-flex items-center gap-1">
          <Clock className="h-3 w-3 text-zinc-500" />
          {formatTimecode(highlight.userStartSec)} – {formatTimecode(highlight.userEndSec)}
        </span>
        <span className="rounded bg-studio-elevated px-1.5 py-0.5 text-zinc-300">
          {duration.toFixed(1).replace('.', ',')} dtk
        </span>
      </div>
    </article>
  );
}
