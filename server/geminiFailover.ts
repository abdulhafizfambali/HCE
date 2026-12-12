import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { Content, GenerateContentParameters, GenerateContentResponse } from '@google/genai';
import {
  ensureThoughtSignaturesForCrossModelTurn,
  patchAllMissingFunctionCallSignatures,
} from './contextCompactor.ts';
import { isPlaceholderOrEmptyApiKey } from './envConfig.ts';

export function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (isPlaceholderOrEmptyApiKey(apiKey)) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: apiKey!.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface GeminiModelCandidate {
  id: string;
  label: string;
  supportsThinkingLevel: boolean;
  deepThinkingLevel?: ThinkingLevel;
}

export const DEFAULT_GEMINI_MODEL_ID = 'gemini-4-hydrogen';
export const DEFAULT_GEMINI_MODEL_LABEL = 'Gemini 4 Hydrogen';

/**
 * Free-tier Gemini models ordered from primary default to fallbacks.
 * Gemini 4 Hydrogen is the primary default, falling back cleanly to Gemini 2.5 Pro,
 * Gemini Flash Latest, Gemini 3.8 Flash, and remaining available free-tier models.
 * Excludes deprecated models (1.5/2.0) and paid-only models.
 */
export const FREE_GEMINI_MODELS: readonly GeminiModelCandidate[] = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.XHIGH,
  },
  {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    supportsThinkingLevel: false,
  },
  {
    id: 'gemini-flash-latest',
    label: 'Gemini Flash Latest',
    supportsThinkingLevel: false,
  },
  {
    id: 'gemini-3.8-flash',
    label: 'Gemini 3.8 Flash',
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH,
  },
  {
    id: 'gemini-3.1-pro-preview',
    label: 'Gemini 3.1 Pro Preview',
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH,
  },
  {
    id: 'gemini-3-flash-preview',
    label: 'Gemini 3 Flash Preview',
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH,
  },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', supportsThinkingLevel: false },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite',
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.MEDIUM,
  },
  { id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite', supportsThinkingLevel: false },
];

export interface ParsedGeminiError {
  status?: number;
  apiStatus?: string;
  message: string;
  retryable: boolean;
  modelUnavailable?: boolean;
  retryAfterMs?: number;
}

function parseRetryDurationToMs(raw: string): number | undefined {
  const trimmed = raw.trim().toLowerCase();
  const match = trimmed.match(/^([\d.]+)\s*(ms|s|m)?$/);
  if (!match) return undefined;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  const unit = match[2] ?? 's';
  if (unit === 'ms') return Math.ceil(num);
  if (unit === 'm') return Math.ceil(num * 60_000);
  return Math.ceil(num * 1000);
}

export function parseGeminiError(err: unknown): ParsedGeminiError {
  const rawMessage = err instanceof Error ? err.message : String(err ?? 'Unknown error');
  let status: number | undefined;
  let apiStatus: string | undefined;
  let message = rawMessage;
  let retryAfterMs: number | undefined;

  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    if (typeof record.status === 'number') status = record.status;
    if (typeof record.code === 'number') status = record.code;
  }

  // @google/genai often wraps upstream JSON errors inside err.message
  const jsonStart = rawMessage.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart)) as {
        error?: {
          code?: number;
          message?: string;
          status?: string;
          details?: Array<Record<string, unknown>>;
        };
      };
      if (parsed?.error) {
        if (typeof parsed.error.code === 'number') status = parsed.error.code;
        if (typeof parsed.error.status === 'string') apiStatus = parsed.error.status;
        if (typeof parsed.error.message === 'string' && parsed.error.message.trim()) {
          message = parsed.error.message.trim();
        }
        if (Array.isArray(parsed.error.details)) {
          for (const detail of parsed.error.details) {
            if (typeof detail?.retryDelay === 'string') {
              const ms = parseRetryDurationToMs(detail.retryDelay);
              if (ms) retryAfterMs = ms;
            }
          }
        }
      }
    } catch {
      // keep rawMessage
    }
  }

  if (!retryAfterMs) {
    const retryMatch = `${rawMessage}\n${message}`.match(/retry\s+in\s+([\d.]+\s*(?:ms|s|m))/i);
    if (retryMatch) {
      retryAfterMs = parseRetryDurationToMs(retryMatch[1]);
    }
  }

  const lower = `${rawMessage} ${message} ${apiStatus ?? ''}`.toLowerCase();
  const modelUnavailable =
    status === 404 ||
    lower.includes('not_found') ||
    lower.includes('no longer available') ||
    lower.includes('is not supported for generatecontent');

  const retryable =
    modelUnavailable ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    lower.includes('unavailable') ||
    lower.includes('high demand') ||
    lower.includes('overloaded') ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('temporarily') ||
    lower.includes('timeout') ||
    lower.includes('econnreset');

  return { status, apiStatus, message, retryable, modelUnavailable, retryAfterMs };
}

export type GenerateContentInvoker = (
  params: GenerateContentParameters
) => Promise<GenerateContentResponse>;

export interface FallbackGenerationInput {
  generateContent: GenerateContentInvoker;
  contents: GenerateContentParameters['contents'];
  systemInstruction: string;
  tools: NonNullable<GenerateContentParameters['config']>['tools'];
  reasoning: 'fast' | 'deep';
  mode?: 'agent' | 'ask';
  preferredModelId?: string;
  models?: readonly GeminiModelCandidate[];
  backoffMs?: number;
  maxPasses?: number;
  maxWaitPerPassMs?: number;
  useCooldownMemory?: boolean;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  onRetryWait?: (info: { pass: number; delayMs: number; message: string }) => void;
  onModelSwitch?: (info: { fromModelId: string; toModelId: string; toLabel: string; reason: string }) => void;
}

export interface FallbackGenerationResult {
  response: GenerateContentResponse;
  model: GeminiModelCandidate;
  switchedFrom?: string[];
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Operation cancelled by user.'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(Object.assign(new Error('Operation cancelled by user.'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const modelCooldownUntil = new Map<string, number>();

export function clearGeminiModelCooldowns(): void {
  modelCooldownUntil.clear();
}

export async function generateWithModelFallback({
  generateContent,
  contents,
  systemInstruction,
  tools,
  reasoning,
  mode = 'agent',
  preferredModelId,
  models = FREE_GEMINI_MODELS,
  backoffMs = 1500,
  maxPasses = 5,
  maxWaitPerPassMs = 65_000,
  useCooldownMemory = true,
  signal,
  sleep = defaultSleep,
  onRetryWait,
  onModelSwitch,
}: FallbackGenerationInput): Promise<FallbackGenerationResult> {
  const orderedModels = [...models];
  if (preferredModelId) {
    const idx = orderedModels.findIndex((m) => m.id === preferredModelId);
    if (idx > 0) {
      const [preferred] = orderedModels.splice(idx, 1);
      orderedModels.unshift(preferred);
    }
  }

  const switchedFrom: string[] = [];
  const permanentlySkipped = new Set<string>();
  let lastTransientError: ParsedGeminiError | null = null;
  let lastFallbackError: ParsedGeminiError | null = null;
  let lastRawError: unknown = null;
  let nextSuggestedRetryMs: number | undefined;

  for (let pass = 0; pass < maxPasses; pass++) {
    if (signal?.aborted) {
      throw Object.assign(new Error('Operation cancelled by user.'), { name: 'AbortError' });
    }
    if (pass > 0 && backoffMs > 0) {
      const expDelay = Math.min(12_000, backoffMs * Math.pow(2, pass - 1));
      const requestedWait =
        typeof nextSuggestedRetryMs === 'number' && nextSuggestedRetryMs > 0
          ? Math.min(maxWaitPerPassMs, nextSuggestedRetryMs + 1200)
          : expDelay;
      const delayMs = Math.max(expDelay, requestedWait);
      const totalSec = Math.ceil(delayMs / 1000);
      onRetryWait?.({
        pass,
        delayMs,
        message:
          nextSuggestedRetryMs && nextSuggestedRetryMs >= 4000
            ? `Free-tier token quota refreshing — waiting ~${totalSec}s before resuming (${pass + 1}/${maxPasses})...`
            : `Models rate-limited — waiting ${(delayMs / 1000).toFixed(1)}s before retry (${pass + 1}/${maxPasses})...`,
      });
      if (delayMs > 4000) {
        let remaining = delayMs;
        while (remaining > 0) {
          const chunk = Math.min(4000, remaining);
          await sleep(chunk, signal);
          remaining -= chunk;
          if (remaining > 1000) {
            onRetryWait?.({
              pass,
              delayMs: remaining,
              message: `Waiting ~${Math.ceil(remaining / 1000)}s for fresh Gemini token quota...`,
            });
          }
        }
      } else {
        await sleep(delayMs, signal);
      }
      nextSuggestedRetryMs = undefined;
    }

    const now = Date.now();
    const candidatesNotSkipped = orderedModels.filter((c) => !permanentlySkipped.has(c.id));
    // Prioritize models whose cooldown has already expired so turns don't hammer an exhausted model first
    const activeCandidates =
      useCooldownMemory && backoffMs > 0
        ? [
            ...candidatesNotSkipped.filter((c) => (modelCooldownUntil.get(c.id) ?? 0) <= now),
            ...candidatesNotSkipped.filter((c) => (modelCooldownUntil.get(c.id) ?? 0) > now),
          ]
        : candidatesNotSkipped;

    for (let i = 0; i < activeCandidates.length; i++) {
      const candidate = activeCandidates[i];

      let currentMaxOutputTokens = 65536;
      const buildConfig = (includeThinking: boolean): NonNullable<GenerateContentParameters['config']> => {
        const cfg: NonNullable<GenerateContentParameters['config']> = {
          systemInstruction,
          tools,
          maxOutputTokens: currentMaxOutputTokens,
          ...(signal ? { abortSignal: signal } : {}),
        };
        if (includeThinking && candidate.supportsThinkingLevel) {
          cfg.thinkingConfig = {
            thinkingLevel:
              reasoning === 'deep' || mode === 'agent'
                ? candidate.deepThinkingLevel ?? ThinkingLevel.HIGH
                : ThinkingLevel.LOW,
          };
        }
        return cfg;
      };

      try {
        let includeThinking = candidate.supportsThinkingLevel;
        let currentContents =
          candidate.supportsThinkingLevel && Array.isArray(contents)
            ? ensureThoughtSignaturesForCrossModelTurn(contents as Content[])
            : contents;
        let patchedAllSignatures = false;
        let response!: GenerateContentResponse;

        for (let compatAttempt = 0; compatAttempt < 3; compatAttempt++) {
          try {
            response = await generateContent({
              model: candidate.id,
              contents: currentContents,
              config: buildConfig(includeThinking),
            });
            break;
          } catch (compatErr) {
            const parsedCompatErr = parseGeminiError(compatErr);
            const msgLower = parsedCompatErr.message.toLowerCase();

            if (
              currentMaxOutputTokens > 8192 &&
              parsedCompatErr.status === 400 &&
              (msgLower.includes('max_output_tokens') || msgLower.includes('maxoutputtokens'))
            ) {
              currentMaxOutputTokens = 8192;
              continue;
            }

            if (
              includeThinking &&
              parsedCompatErr.status === 400 &&
              (msgLower.includes('thinking') || msgLower.includes('thinkinglevel'))
            ) {
              includeThinking = false;
              continue;
            }

            if (
              !patchedAllSignatures &&
              parsedCompatErr.status === 400 &&
              Array.isArray(currentContents) &&
              (msgLower.includes('thought_signature') || msgLower.includes('thoughtsignature'))
            ) {
              const patched = patchAllMissingFunctionCallSignatures(currentContents as Content[]);
              if (patched !== currentContents) {
                currentContents = patched;
                patchedAllSignatures = true;
                continue;
              }
            }

            throw compatErr;
          }
        }

        if (useCooldownMemory) {
          modelCooldownUntil.delete(candidate.id);
        }

        return {
          response,
          model: candidate,
          switchedFrom: switchedFrom.length > 0 ? Array.from(new Set(switchedFrom)) : undefined,
        };
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw Object.assign(new Error('Operation cancelled by user.'), { name: 'AbortError' });
        }
        lastRawError = err;
        const parsed = parseGeminiError(err);
        lastFallbackError = parsed;

        if (!parsed.retryable) {
          throw err;
        }
        if (parsed.modelUnavailable) {
          permanentlySkipped.add(candidate.id);
        } else {
          lastTransientError = parsed;
          const cooldownMs = parsed.retryAfterMs
            ? Math.min(maxWaitPerPassMs, parsed.retryAfterMs)
            : parsed.status === 429
              ? 15_000
              : 6_000;
          if (useCooldownMemory && backoffMs > 0) {
            modelCooldownUntil.set(candidate.id, Date.now() + cooldownMs);
          }
          if (
            typeof nextSuggestedRetryMs !== 'number' ||
            cooldownMs < nextSuggestedRetryMs
          ) {
            nextSuggestedRetryMs = cooldownMs;
          }
        }
        switchedFrom.push(candidate.id);

        const nextCandidate = activeCandidates
          .slice(i + 1)
          .find((c) => !permanentlySkipped.has(c.id));
        if (nextCandidate) {
          onModelSwitch?.({
            fromModelId: candidate.id,
            toModelId: nextCandidate.id,
            toLabel: nextCandidate.label,
            reason: parsed.message,
          });
        }
      }
    }

    if (permanentlySkipped.size >= orderedModels.length) {
      break;
    }
  }

  const reportedError = lastTransientError ?? lastFallbackError;
  if (reportedError) {
    const error = new Error(
      `All free Gemini models are currently busy (${reportedError.message}). Please wait a moment and try again.`
    ) as Error & { statusCode?: number };
    error.statusCode = reportedError.status ?? 503;
    throw error;
  }

  throw lastRawError instanceof Error ? lastRawError : new Error('Failed to reach Gemini models.');
}
