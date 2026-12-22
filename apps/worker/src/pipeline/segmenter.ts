import type { TranscriptSegment, TranscriptWord } from '@clipper/shared';
import type { AsrSegmentMetadata } from '../adapters/asr/types.js';

export interface SegmenterOptions {
  /** Break into a new segment if gap between consecutive words >= this threshold. */
  pauseThresholdSec?: number;
  /** Maximum words per segment before forcing a natural boundary break. */
  maxWordsPerSegment?: number;
  /** Maximum duration (seconds) per segment before forcing a break. */
  maxSegmentDurationSec?: number;
  /** Optional provider-level segment metadata (for confidence flags / reliable language). */
  providerSegments?: AsrSegmentMetadata[];
}

// Includes both Latin (.!?…) and Arabic (؟ U+061F) strong sentence terminators.
const STRONG_PUNCTUATION_REGEX = /[.!?…؟]["'”’»)\]]*$/;
// Strips accidental whitespace before Latin or Arabic punctuation marks without altering letters/diacritics.
const SPACE_BEFORE_PUNCT_REGEX = /\s+([,.;:!?،؛؟])/g;

export function formatSegmentId(sequenceNumber: number): string {
  return `S${String(sequenceNumber).padStart(3, '0')}`;
}

/**
 * Groups word-level ASR timestamps into indexed sentence segments (`S001`, `S002`, ...)
 * so the LLM can cite segment boundaries without ever generating raw timestamps.
 *
 * Preserves Arabic script, Unicode diacritics, and punctuation without destructive normalization.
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
    providerSegments,
  } = options;

  const segments: TranscriptSegment[] = [];
  let startIdx = 0;

  const attachProviderMetadata = (
    segStart: number,
    segEnd: number,
  ): Pick<TranscriptSegment, 'language' | 'avgLogprob' | 'noSpeechProb' | 'needsReview'> => {
    if (!providerSegments || providerSegments.length === 0) return {};

    // Match overlapping provider segments by time range.
    const overlapping = providerSegments.filter(
      (ps) => ps.end >= segStart && ps.start <= segEnd,
    );
    if (overlapping.length === 0) return {};

    const uniqueLanguages = Array.from(
      new Set(overlapping.map((o) => o.language).filter((l): l is string => Boolean(l))),
    );
    const logprobs = overlapping
      .map((o) => o.avgLogprob)
      .filter((v): v is number => typeof v === 'number');
    const noSpeechProbs = overlapping
      .map((o) => o.noSpeechProb)
      .filter((v): v is number => typeof v === 'number');
    const needsReview = overlapping.some((o) => Boolean(o.needsReview));

    return {
      // Only attach segment language if provider gave one unambiguous value.
      ...(uniqueLanguages.length === 1 ? { language: uniqueLanguages[0] } : {}),
      ...(logprobs.length > 0 ? { avgLogprob: Math.min(...logprobs) } : {}),
      ...(noSpeechProbs.length > 0 ? { noSpeechProb: Math.max(...noSpeechProbs) } : {}),
      ...(needsReview ? { needsReview: true } : {}),
    };
  };

  const flush = (endIdx: number): void => {
    const startWord = words[startIdx]!;
    const endWord = words[endIdx]!;
    const text = words
      .slice(startIdx, endIdx + 1)
      .map((w) => w.word)
      .join(' ')
      .replace(SPACE_BEFORE_PUNCT_REGEX, '$1')
      .trim();

    if (!text) return;

    const start = Number(startWord.start.toFixed(3));
    const end = Number(endWord.end.toFixed(3));

    segments.push({
      id: formatSegmentId(segments.length + 1),
      text,
      start,
      end,
      startWordIdx: startWord.index,
      endWordIdx: endWord.index,
      ...attachProviderMetadata(start, end),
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
    const shouldSplitOnPunctuation =
      endsWithPunctuation && (wordCount >= 3 || isLastWord || hasLongPause);

    if (isLastWord || shouldSplitOnPunctuation || hasLongPause || reachedLimit) {
      flush(i);
      startIdx = i + 1;
    }
  }

  return segments;
}
