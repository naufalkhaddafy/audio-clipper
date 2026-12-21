import type {
  LlmHighlightCandidate,
  SilenceInterval,
  TranscriptSegment,
  TranscriptWord,
} from '@clipper/shared';

export interface SnapOptions {
  totalDurationSec: number;
  paddingStartSec: number;
  paddingEndSec: number;
  searchWindowSec?: number;
}

export interface SnapMetadata {
  startStrategy: 'silence' | 'neighbor_word' | 'padding_fallback' | 'file_start';
  endStrategy: 'silence' | 'neighbor_word' | 'padding_fallback' | 'file_end';
  appliedStartPaddingSec: number;
  appliedEndPaddingSec: number;
  matchedStartSilence: SilenceInterval | null;
  matchedEndSilence: SilenceInterval | null;
  warnings: string[];
}

export interface MappedHighlight {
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
  snapMetadata: SnapMetadata;
}

const round3 = (n: number): number => Number(n.toFixed(3));
const round1 = (n: number): number => Number(n.toFixed(1));

/**
 * Maps LLM Segment-ID candidates back to authoritative ASR word-level timestamps,
 * then applies silence-aware snapping + natural breathing padding (0.3-0.5s).
 */
export function mapAndSnapHighlights(params: {
  candidates: LlmHighlightCandidate[];
  segments: TranscriptSegment[];
  words: TranscriptWord[];
  silenceIntervals: SilenceInterval[];
  options: SnapOptions;
}): MappedHighlight[] {
  const { candidates, segments, words, silenceIntervals, options } = params;
  const searchWindow = options.searchWindowSec ?? 1.5;

  const segById = new Map<string, TranscriptSegment>();
  segments.forEach((seg) => segById.set(seg.id, seg));

  const wordByIndex = new Map<number, TranscriptWord>();
  words.forEach((w) => wordByIndex.set(w.index, w));

  const mapped: MappedHighlight[] = [];

  for (const candidate of candidates) {
    const startSeg = segById.get(candidate.start_segment_id);
    const endSeg = segById.get(candidate.end_segment_id);
    if (!startSeg || !endSeg) continue;

    const startWord = wordByIndex.get(startSeg.startWordIdx);
    const endWord = wordByIndex.get(endSeg.endWordIdx);

    const rawStartSec = Math.max(0, startWord ? startWord.start : startSeg.start);
    const rawEndSec = Math.min(
      options.totalDurationSec,
      Math.max(rawStartSec + 0.5, endWord ? endWord.end : endSeg.end),
    );

    const prevWord = wordByIndex.get(startSeg.startWordIdx - 1);
    const nextWord = wordByIndex.get(endSeg.endWordIdx + 1);

    const transcriptExcerpt = words
      .filter((w) => w.index >= startSeg.startWordIdx && w.index <= endSeg.endWordIdx)
      .map((w) => w.word)
      .join(' ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .trim();

    const warnings: string[] = [];

    // ---- Start boundary snapping ----
    let snappedStartSec = rawStartSec;
    let startStrategy: SnapMetadata['startStrategy'] = 'padding_fallback';
    let matchedStartSilence: SilenceInterval | null = null;

    if (rawStartSec <= 0.05) {
      snappedStartSec = 0;
      startStrategy = 'file_start';
    } else {
      const startSilence = findBestStartSilence(
        silenceIntervals,
        rawStartSec,
        searchWindow,
      );

      if (startSilence) {
        matchedStartSilence = startSilence;
        startStrategy = 'silence';
        // Step back into the silence pause by `paddingStartSec`, never crossing earlier than its midpoint/start.
        const safeFloor = Math.max(
          0,
          startSilence.start + Math.min(0.05, startSilence.duration * 0.25),
        );
        const anchor = Math.min(rawStartSec, startSilence.end);
        snappedStartSec = Math.max(safeFloor, anchor - options.paddingStartSec);
      } else if (prevWord && rawStartSec > prevWord.end) {
        startStrategy = 'neighbor_word';
        const gapMidpoint = prevWord.end + (rawStartSec - prevWord.end) * 0.5;
        snappedStartSec = Math.max(
          0,
          gapMidpoint,
          rawStartSec - options.paddingStartSec,
        );
        warnings.push('No silence interval near start; used midpoint from previous word.');
      } else {
        snappedStartSec = Math.max(0, rawStartSec - options.paddingStartSec);
        warnings.push('No silence interval near start; applied fixed start padding.');
      }
    }

    // ---- End boundary snapping ----
    let snappedEndSec = rawEndSec;
    let endStrategy: SnapMetadata['endStrategy'] = 'padding_fallback';
    let matchedEndSilence: SilenceInterval | null = null;

    if (rawEndSec >= options.totalDurationSec - 0.05) {
      snappedEndSec = options.totalDurationSec;
      endStrategy = 'file_end';
    } else {
      const endSilence = findBestEndSilence(
        silenceIntervals,
        rawEndSec,
        searchWindow,
      );

      if (endSilence) {
        matchedEndSilence = endSilence;
        endStrategy = 'silence';
        const safeCeil = Math.min(
          options.totalDurationSec,
          endSilence.end - Math.min(0.05, endSilence.duration * 0.25),
        );
        const anchor = Math.max(rawEndSec, endSilence.start);
        snappedEndSec = Math.min(safeCeil, anchor + options.paddingEndSec);
      } else if (nextWord && nextWord.start > rawEndSec) {
        endStrategy = 'neighbor_word';
        const gapMidpoint = rawEndSec + (nextWord.start - rawEndSec) * 0.5;
        snappedEndSec = Math.min(
          options.totalDurationSec,
          gapMidpoint,
          rawEndSec + options.paddingEndSec,
        );
        warnings.push('No silence interval near end; used midpoint to next word.');
      } else {
        snappedEndSec = Math.min(
          options.totalDurationSec,
          rawEndSec + options.paddingEndSec,
        );
        warnings.push('No silence interval near end; applied fixed end padding.');
      }
    }

    // Safety clamp ensuring positive duration within total media bounds.
    snappedStartSec = Math.max(0, Math.min(snappedStartSec, options.totalDurationSec - 0.5));
    snappedEndSec = Math.max(
      snappedStartSec + 0.5,
      Math.min(snappedEndSec, options.totalDurationSec),
    );

    const userStartSec = Math.max(0, round1(snappedStartSec));
    const userEndSec = Math.min(
      options.totalDurationSec,
      Math.max(userStartSec + 0.5, round1(snappedEndSec)),
    );

    mapped.push({
      rank: mapped.length + 1,
      startSegmentId: candidate.start_segment_id,
      endSegmentId: candidate.end_segment_id,
      title: candidate.title,
      summary: candidate.summary,
      viralityScore: Math.max(1, Math.min(100, Math.round(candidate.virality_score))),
      reasoning: candidate.reasoning,
      transcriptExcerpt: transcriptExcerpt || `${startSeg.text} ... ${endSeg.text}`,
      rawStartSec: round3(rawStartSec),
      rawEndSec: round3(rawEndSec),
      snappedStartSec: round3(snappedStartSec),
      snappedEndSec: round3(snappedEndSec),
      userStartSec: round3(userStartSec),
      userEndSec: round3(userEndSec),
      snapMetadata: {
        startStrategy,
        endStrategy,
        appliedStartPaddingSec: round3(Math.max(0, rawStartSec - snappedStartSec)),
        appliedEndPaddingSec: round3(Math.max(0, snappedEndSec - rawEndSec)),
        matchedStartSilence,
        matchedEndSilence,
        warnings,
      },
    });
  }

  return mapped;
}

function findBestStartSilence(
  intervals: SilenceInterval[],
  rawStartSec: number,
  windowSec: number,
): SilenceInterval | null {
  let best: SilenceInterval | null = null;
  let bestDistance = Infinity;

  for (const interval of intervals) {
    // Candidate silence should end near or slightly overlap rawStartSec.
    if (interval.end < rawStartSec - windowSec || interval.start > rawStartSec + 0.2) {
      continue;
    }

    const distance = Math.abs(rawStartSec - interval.end);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = interval;
    }
  }

  return best;
}

function findBestEndSilence(
  intervals: SilenceInterval[],
  rawEndSec: number,
  windowSec: number,
): SilenceInterval | null {
  let best: SilenceInterval | null = null;
  let bestDistance = Infinity;

  for (const interval of intervals) {
    // Candidate silence should start near or slightly overlap rawEndSec.
    if (interval.start > rawEndSec + windowSec || interval.end < rawEndSec - 0.2) {
      continue;
    }

    const distance = Math.abs(interval.start - rawEndSec);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = interval;
    }
  }

  return best;
}
