import OpenAI from 'openai';
import { z } from 'zod';
import type {
  LlmHighlightCandidate,
  ProjectLanguage,
  TranscriptSegment,
} from '@clipper/shared';
import type { WorkerConfig } from '../../config.js';
import type {
  ExtractHighlightsInput,
  ExtractHighlightsResult,
  LlmAdapter,
} from './types.js';

const PROMPT_VERSION = 'v1.0-segment-id';
const MAX_WINDOW_CHARS = 42_000;
const WINDOW_OVERLAP_SEGMENTS = 12;
const MAX_FINAL_HIGHLIGHTS = 10;

const candidateSchema = z.object({
  start_segment_id: z.string().trim().regex(/^S\d+$/),
  end_segment_id: z.string().trim().regex(/^S\d+$/),
  title: z.string().trim().min(3).max(160),
  summary: z.string().trim().min(10).max(500),
  virality_score: z.coerce.number().int().min(1).max(100),
  reasoning: z.string().trim().min(10).max(600),
});

const llmResponseSchema = z.object({
  highlights: z.array(candidateSchema).min(1).max(12),
});

const HIGHLIGHT_JSON_SCHEMA = {
  name: 'highlight_extraction',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['highlights'],
    properties: {
      highlights: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: [
            'start_segment_id',
            'end_segment_id',
            'title',
            'summary',
            'virality_score',
            'reasoning',
          ],
          properties: {
            start_segment_id: {
              type: 'string',
              description: 'Exact segment ID where the highlight starts, e.g. S001',
            },
            end_segment_id: {
              type: 'string',
              description: 'Exact segment ID where the highlight ends, e.g. S008',
            },
            title: {
              type: 'string',
              description: 'Catchy, concise title for the clip',
            },
            summary: {
              type: 'string',
              description: '1-2 sentence summary of the insight or story',
            },
            virality_score: {
              type: 'integer',
              minimum: 1,
              maximum: 100,
              description: 'Engagement/shareability score from 1 to 100',
            },
            reasoning: {
              type: 'string',
              description: 'Why the opening hook, substance, and ending make this clip stand out',
            },
          },
        },
      },
    },
  },
} as const;

export class OpenAiCompatibleLlmAdapter implements LlmAdapter {
  readonly providerName = 'openai-compatible';
  readonly modelName: string;
  private readonly client: OpenAI;
  private readonly temperature: number;
  private readonly maxTokens: number;

  constructor(
    config: WorkerConfig,
    override?: { apiKey: string; baseUrl: string; model: string },
  ) {
    const apiKey = override?.apiKey ?? config.LLM_API_KEY;
    if (!apiKey || apiKey === 'your_llm_api_key_here') {
      throw new Error('LLM_API_KEY is missing or still set to the placeholder value.');
    }

    this.modelName = override?.model ?? config.LLM_MODEL;
    this.temperature = config.LLM_TEMPERATURE;
    this.maxTokens = config.LLM_MAX_TOKENS;
    this.client = new OpenAI({
      apiKey,
      baseURL: override?.baseUrl ?? config.LLM_BASE_URL,
      maxRetries: 2,
      timeout: 120_000,
    });
  }

  async extractHighlights(
    input: ExtractHighlightsInput,
  ): Promise<ExtractHighlightsResult> {
    if (input.segments.length === 0) {
      throw new Error('Cannot extract highlights from an empty transcript.');
    }

    const segmentIndexMap = new Map<string, number>();
    input.segments.forEach((seg, idx) => segmentIndexMap.set(seg.id, idx));

    const windows = buildSegmentWindows(input.segments);
    const collected: Array<LlmHighlightCandidate & { startIdx: number; endIdx: number }> = [];

    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    const minPerWindow = windows.length === 1 ? 3 : 2;
    const maxPerWindow = windows.length === 1 ? MAX_FINAL_HIGHLIGHTS : 5;

    for (const windowSegments of windows) {
      const result = await this.callModelForWindow({
        projectTitle: input.projectTitle,
        language: input.language,
        targetClipMinSec: input.targetClipMinSec,
        targetClipMaxSec: input.targetClipMaxSec,
        minHighlights: minPerWindow,
        maxHighlights: maxPerWindow,
        windowSegments,
      });

      promptTokens += result.usage.promptTokens;
      completionTokens += result.usage.completionTokens;
      totalTokens += result.usage.totalTokens;

      const windowIds = new Set(windowSegments.map((s) => s.id));
      for (const candidate of result.candidates) {
        // Strict anti-hallucination guard: discard any ID not present in this window.
        if (
          !windowIds.has(candidate.start_segment_id) ||
          !windowIds.has(candidate.end_segment_id)
        ) {
          continue;
        }

        const startIdx = segmentIndexMap.get(candidate.start_segment_id);
        const endIdx = segmentIndexMap.get(candidate.end_segment_id);
        if (startIdx === undefined || endIdx === undefined || endIdx < startIdx) {
          continue;
        }

        collected.push({
          ...candidate,
          startIdx,
          endIdx,
        });
      }
    }

    if (collected.length === 0) {
      throw new Error('LLM returned no valid highlight candidates matching transcript Segment IDs.');
    }

    const deduped = deduplicateAndRankCandidates(collected, MAX_FINAL_HIGHLIGHTS);

    return {
      provider: this.providerName,
      model: this.modelName,
      promptVersion: PROMPT_VERSION,
      candidates: deduped.map(({ startIdx: _s, endIdx: _e, ...rest }) => rest),
      usage: {
        promptTokens,
        completionTokens,
        totalTokens,
        windowCount: windows.length,
      },
    };
  }

  private async callModelForWindow(params: {
    projectTitle: string;
    language: ProjectLanguage;
    targetClipMinSec: number;
    targetClipMaxSec: number;
    minHighlights: number;
    maxHighlights: number;
    windowSegments: TranscriptSegment[];
  }): Promise<{
    candidates: LlmHighlightCandidate[];
    usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  }> {
    const formattedTranscript = params.windowSegments
      .map((s) => `[${s.id}] ${s.text}`)
      .join('\n');

    // Approximate word counts guide clip length without exposing numeric timestamps.
    const approxMinWords = Math.round(params.targetClipMinSec * 2.1);
    const approxMaxWords = Math.round(params.targetClipMaxSec * 2.7);

    const outputLangInstruction =
      params.language === 'en'
        ? 'Write title, summary, and reasoning in clear English (or matching the transcript tone).'
        : 'Write title, summary, and reasoning in natural Bahasa Indonesia.';

    const systemPrompt = [
      'You are an expert audio producer and viral short-form content editor.',
      'Your task is to select the most compelling, high-retention highlight clips from an indexed transcript.',
      '',
      'STRICT RULES:',
      '1. NEVER invent or output raw timestamps or seconds.',
      '2. Reference ONLY exact segment IDs visible in brackets, e.g. start_segment_id: "S012", end_segment_id: "S019".',
      '3. Every highlight MUST be self-contained: a listener with no prior context must understand it.',
      '4. Every highlight MUST open with a strong hook (curiosity, bold claim, relatable pain, or turning point).',
      '5. Every highlight MUST end on a complete thought/conclusion — never cut mid-argument or mid-sentence.',
      `6. Aim for ${params.minHighlights} to ${params.maxHighlights} non-overlapping highlights ranked by quality.`,
      `7. Target natural spoken length of roughly ${approxMinWords}-${approxMaxWords} words (corresponding to ~${params.targetClipMinSec}-${params.targetClipMaxSec} seconds).`,
      `8. ${outputLangInstruction}`,
    ].join('\n');

    const userPrompt = [
      `Project Title: ${params.projectTitle}`,
      `Available Segment IDs: ${params.windowSegments[0]!.id} through ${params.windowSegments[params.windowSegments.length - 1]!.id}`,
      '',
      'TRANSCRIPT:',
      formattedTranscript,
    ].join('\n');

    // Try strict JSON Schema structured outputs first; fall back to json_object if unsupported.
    let completion: OpenAI.Chat.Completions.ChatCompletion;
    try {
      completion = await this.client.chat.completions.create({
        model: this.modelName,
        temperature: this.temperature,
        max_tokens: this.maxTokens,
        response_format: {
          type: 'json_schema',
          json_schema: HIGHLIGHT_JSON_SCHEMA,
        },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      });
    } catch {
      completion = await this.client.chat.completions.create({
        model: this.modelName,
        temperature: this.temperature,
        max_tokens: this.maxTokens,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `${systemPrompt}\n\nReturn ONLY a valid JSON object matching: { "highlights": [{ "start_segment_id": "S001", "end_segment_id": "S008", "title": "...", "summary": "...", "virality_score": 85, "reasoning": "..." }] }`,
          },
          { role: 'user', content: userPrompt },
        ],
      });
    }

    const content = completion.choices[0]?.message?.content;
    if (!content) {
      throw new Error('LLM returned an empty completion response.');
    }

    const jsonText = extractJsonPayload(content);
    const parsedJson = JSON.parse(jsonText) as unknown;
    const validated = llmResponseSchema.parse(parsedJson);

    return {
      candidates: validated.highlights,
      usage: {
        promptTokens: completion.usage?.prompt_tokens ?? 0,
        completionTokens: completion.usage?.completion_tokens ?? 0,
        totalTokens: completion.usage?.total_tokens ?? 0,
      },
    };
  }
}

function buildSegmentWindows(segments: TranscriptSegment[]): TranscriptSegment[][] {
  const windows: TranscriptSegment[][] = [];
  let cursor = 0;

  while (cursor < segments.length) {
    let charCount = 0;
    let end = cursor;

    while (end < segments.length) {
      const seg = segments[end]!;
      const lineLen = seg.id.length + seg.text.length + 4;
      if (end > cursor && charCount + lineLen > MAX_WINDOW_CHARS) {
        break;
      }
      charCount += lineLen;
      end++;
    }

    windows.push(segments.slice(cursor, end));
    if (end >= segments.length) break;

    cursor = Math.max(cursor + 1, end - WINDOW_OVERLAP_SEGMENTS);
  }

  return windows;
}

function deduplicateAndRankCandidates<
  T extends LlmHighlightCandidate & { startIdx: number; endIdx: number },
>(candidates: T[], limit: number): T[] {
  const sorted = [...candidates].sort((a, b) => b.virality_score - a.virality_score);
  const selected: T[] = [];

  for (const candidate of sorted) {
    const overlapsExisting = selected.some((existing) => {
      const intersectionStart = Math.max(candidate.startIdx, existing.startIdx);
      const intersectionEnd = Math.min(candidate.endIdx, existing.endIdx);
      if (intersectionEnd < intersectionStart) return false;

      const intersectionLen = intersectionEnd - intersectionStart + 1;
      const candidateLen = candidate.endIdx - candidate.startIdx + 1;
      const existingLen = existing.endIdx - existing.startIdx + 1;
      const minLen = Math.min(candidateLen, existingLen);

      return intersectionLen / minLen >= 0.35;
    });

    if (!overlapsExisting) {
      selected.push(candidate);
      if (selected.length >= limit) break;
    }
  }

  return selected;
}

function extractJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fencedMatch && fencedMatch[1]) {
    return fencedMatch[1].trim();
  }
  return trimmed;
}
