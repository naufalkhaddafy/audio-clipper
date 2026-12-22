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
        : params.language === 'ar'
          ? 'Write title, summary, and reasoning in natural Bahasa Indonesia (or clear Arabic when the entire discussion is purely Arabic lecture material). NEVER alter or fabricate Arabic quotations.'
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
      '9. MULTILINGUAL & RELIGIOUS CONTENT PRESERVATION: Transcripts may contain Arabic, Indonesian, or mixed Arabic-Indonesian speech (including Quranic verses, Hadith quotations, and Islamic terminology). NEVER translate, paraphrase, or alter Arabic religious quotations inside the transcript; keep original Arabic script intact alongside any Indonesian explanation or summary.',
    ].join('\n');

    const userPrompt = [
      `Project Title: ${params.projectTitle}`,
      `Available Segment IDs: ${params.windowSegments[0]!.id} through ${params.windowSegments[params.windowSegments.length - 1]!.id}`,
      '',
      'TRANSCRIPT:',
      formattedTranscript,
    ].join('\n');

    const effectiveMaxTokens = Math.max(this.maxTokens, 12_288);
    const jsonShapeHint =
      'Return ONLY a valid JSON object matching: { "highlights": [{ "start_segment_id": "S001", "end_segment_id": "S008", "title": "...", "summary": "...", "virality_score": 85, "reasoning": "..." }] }. Keep summary and reasoning concise (1-2 sentences each).';

    type StrategyName = 'json_schema' | 'json_object' | 'none';
    const strategies: Array<{
      name: StrategyName;
      systemContent: string;
      responseFormat?: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming['response_format'];
    }> = [
      {
        name: 'json_schema',
        systemContent: `${systemPrompt}\n\nKeep summary and reasoning concise (1-2 sentences each).`,
        responseFormat: {
          type: 'json_schema',
          json_schema: HIGHLIGHT_JSON_SCHEMA,
        },
      },
      {
        name: 'json_object',
        systemContent: `${systemPrompt}\n\n${jsonShapeHint}`,
        responseFormat: { type: 'json_object' },
      },
      {
        name: 'none',
        systemContent: `${systemPrompt}\n\n${jsonShapeHint} Do not wrap in markdown or add extra commentary.`,
      },
    ];

    let lastDiagnostic = '';
    let lastError: unknown = null;

    for (const strategy of strategies) {
      let maxTokensToUse = effectiveMaxTokens;
      let completion: OpenAI.Chat.Completions.ChatCompletion;

      try {
        try {
          completion = await this.createCompletion({
            systemContent: strategy.systemContent,
            userPrompt,
            maxTokens: maxTokensToUse,
            responseFormat: strategy.responseFormat,
          });
        } catch (err) {
          // If the endpoint rejects elevated max_tokens, retry once with configured maxTokens.
          if (maxTokensToUse > this.maxTokens && isMaxTokensLimitError(err)) {
            maxTokensToUse = this.maxTokens;
            completion = await this.createCompletion({
              systemContent: strategy.systemContent,
              userPrompt,
              maxTokens: maxTokensToUse,
              responseFormat: strategy.responseFormat,
            });
          } else {
            throw err;
          }
        }
      } catch (err) {
        lastError = err;
        lastDiagnostic = `strategy=${strategy.name}, error=${err instanceof Error ? err.message : String(err)}`;
        console.warn(
          JSON.stringify({
            event: 'llm_strategy_failed',
            model: this.modelName,
            strategy: strategy.name,
            maxTokens: maxTokensToUse,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        continue;
      }

      const choice = completion.choices?.[0];
      const diag = describeCompletionChoice(completion, choice);
      const extracted = extractMessageText(choice);

      if (!extracted) {
        lastError = new Error(
          `LLM returned an empty completion response (model=${completion.model ?? this.modelName}, strategy=${strategy.name}, finish_reason=${diag.finishReason ?? 'unknown'}, reasoning_tokens=${diag.reasoningTokens}).`,
        );
        lastDiagnostic = `strategy=${strategy.name}, finish_reason=${diag.finishReason ?? 'unknown'}, reasoning_tokens=${diag.reasoningTokens}, completion_tokens=${diag.completionTokens}`;
        console.warn(
          JSON.stringify({
            event: 'llm_empty_completion',
            requestedModel: this.modelName,
            responseModel: completion.model,
            strategy: strategy.name,
            maxTokens: maxTokensToUse,
            ...diag,
          }),
        );
        continue;
      }

      try {
        const jsonText = extractJsonPayload(extracted);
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
      } catch (parseErr) {
        lastError = parseErr;
        lastDiagnostic = `strategy=${strategy.name}, finish_reason=${diag.finishReason ?? 'unknown'}, parse_error=${parseErr instanceof Error ? parseErr.message : String(parseErr)}`;
        console.warn(
          JSON.stringify({
            event: 'llm_invalid_json',
            requestedModel: this.modelName,
            responseModel: completion.model,
            strategy: strategy.name,
            maxTokens: maxTokensToUse,
            ...diag,
            error: parseErr instanceof Error ? parseErr.message : String(parseErr),
          }),
        );
      }
    }

    if (lastError instanceof Error) {
      throw lastError;
    }
    throw new Error(`LLM returned an empty completion response (${lastDiagnostic}).`);
  }

  private createCompletion(params: {
    systemContent: string;
    userPrompt: string;
    maxTokens: number;
    responseFormat?: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming['response_format'];
  }): Promise<OpenAI.Chat.Completions.ChatCompletion> {
    const request: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
      model: this.modelName,
      temperature: this.temperature,
      max_tokens: params.maxTokens,
      messages: [
        { role: 'system', content: params.systemContent },
        { role: 'user', content: params.userPrompt },
      ],
    };
    if (params.responseFormat) {
      request.response_format = params.responseFormat;
    }
    return this.client.chat.completions.create(request);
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

function isMaxTokensLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('max_tokens') || msg.includes('max_completion_tokens') || msg.includes('token limit');
}

function describeCompletionChoice(
  completion: OpenAI.Chat.Completions.ChatCompletion,
  choice: OpenAI.Chat.Completions.ChatCompletion.Choice | undefined,
): {
  finishReason: string | null;
  promptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
  contentType: string;
  contentLen: number;
  hasReasoningContent: boolean;
} {
  const msg = choice?.message as
    | (OpenAI.Chat.Completions.ChatCompletionMessage & { reasoning_content?: unknown })
    | undefined;
  const content = msg?.content as unknown;
  const usageDetails = (completion.usage as {
    completion_tokens_details?: { reasoning_tokens?: number };
  } | null)?.completion_tokens_details;

  return {
    finishReason: choice?.finish_reason ?? null,
    promptTokens: completion.usage?.prompt_tokens ?? 0,
    completionTokens: completion.usage?.completion_tokens ?? 0,
    reasoningTokens: usageDetails?.reasoning_tokens ?? 0,
    contentType: Array.isArray(content) ? 'array' : typeof content,
    contentLen:
      typeof content === 'string'
        ? content.length
        : Array.isArray(content)
          ? content.length
          : 0,
    hasReasoningContent:
      typeof msg?.reasoning_content === 'string' && msg.reasoning_content.trim().length > 0,
  };
}

function extractMessageText(
  choice: OpenAI.Chat.Completions.ChatCompletion.Choice | undefined,
): string {
  if (!choice) return '';

  const msg = choice.message as
    | (OpenAI.Chat.Completions.ChatCompletionMessage & { reasoning_content?: unknown })
    | undefined;
  const rawContent = msg?.content as unknown;

  if (typeof rawContent === 'string' && rawContent.trim().length > 0) {
    return rawContent.trim();
  }

  if (Array.isArray(rawContent)) {
    const joined = rawContent
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part && typeof part.text === 'string') {
          return part.text;
        }
        return '';
      })
      .join('')
      .trim();
    if (joined.length > 0) return joined;
  }

  // Some OpenAI-compatible proxies emit legacy `choice.text`.
  const legacyText = (choice as unknown as { text?: unknown }).text;
  if (typeof legacyText === 'string' && legacyText.trim().length > 0) {
    return legacyText.trim();
  }

  // Last resort for reasoning proxies that place JSON solely in `reasoning_content`.
  if (typeof msg?.reasoning_content === 'string' && msg.reasoning_content.includes('"highlights"')) {
    const candidate = extractJsonPayload(msg.reasoning_content);
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      return candidate;
    }
  }

  return '';
}

function extractJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fencedMatch && fencedMatch[1]) {
    return fencedMatch[1].trim();
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1).trim();
  }

  return trimmed;
}
