import type { TranscriptSegment, TranscriptWord } from '@clipper/shared';

export interface SegmenterOptions {
  /** Break into a new segment if gap between consecutive words >= this threshold. */
  pauseThresholdSec?: number;
  /** Maximum words per segment before forcing a natural boundary break. */
  maxWordsPerSegment?: number;
  /** Maximum duration (seconds) per segment before forcing a break. */
  maxSegmentDurationSec?: number;
}

const STRONG_PUNCTUATION_REGEX = /[.!?…]["'”’)\]]*$/;

export function formatSegmentId(sequenceNumber: number): string {
  return `S${String(sequenceNumber).padStart(3, '0')}`;
}

/**
 * Groups word-level ASR timestamps into indexed sentence segments (`S001`, `S002`, ...)
 * so the LLM can cite segment boundaries without ever generating raw timestamps.
 */
export function buildIndexedSegments(
  words: TranscriptWord[],
  options: SegmenterOptions = {},
): TranscriptSegment[] {
  if (words.length === 0) return [];

  const {
    pauseThresholdSec = 0.9,
    maxWordsPerSegment = 28,
    maxSegmentDurationSec = 16,
  } = options;

  const segments: TranscriptSegment[] = [];
  let startIdx = 0;

  const flush = (endIdx: number): void => {
    const startWord = words[startIdx]!;
    const endWord = words[endIdx]!;
    const text = words
      .slice(startIdx, endIdx + 1)
      .map((w) => w.word)
      .join(' ')
      .replace(/\s+([,.;:!?])/g, '$1')
      .trim();

    if (!text) return;

    segments.push({
      id: formatSegmentId(segments.length + 1),
      text,
      start: Number(startWord.start.toFixed(3)),
      end: Number(endWord.end.toFixed(3)),
      startWordIdx: startWord.index,
      endWordIdx: endWord.index,
    });
  };

  for (let i = 0; i < words.length; i++) {
    const current = words[i]!;
    const next = words[i + 1];
    const startWord = words[startIdx]!;

    const wordCount = i - startIdx + 1;
    const duration = current.end - startWord.start;
    const gapToNext = next ? next.start - current.end : Infinity;

    const endsWithPunctuation = STRONG_PUNCTUATION_REGEX.test(current.word);
    const hasLongPause = gapToNext >= pauseThresholdSec;
    const reachedLimit =
      wordCount >= maxWordsPerSegment || duration >= maxSegmentDurationSec;
    const isLastWord = !next;

    // Avoid leaving tiny 1-2 word trailing fragments on punctuation when followed quickly.
    const shouldSplitOnPunctuation = endsWithPunctuation && (wordCount >= 3 || isLastWord || hasLongPause);

    if (isLastWord || shouldSplitOnPunctuation || hasLongPause || reachedLimit) {
      flush(i);
      startIdx = i + 1;
    }
  }

  return segments;
}
