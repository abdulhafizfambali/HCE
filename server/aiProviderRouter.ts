import type {
  Content,
  FunctionCall,
  GenerateContentParameters,
  GenerateContentResponse,
  Part,
  Schema,
  Tool,
} from '@google/genai';
import {
  getAllAiProviderConfigStatus,
  redactProviderSecrets,
  type AiProviderId,
  type EnvConfigOptions,
} from './envConfig.ts';
import {
  AI_PROVIDER_LABELS,
  getAiRoutingConfig,
  normalizePriorityOrder,
  resolveModelCandidatesForProvider,
  type ProviderModelEntry,
} from './aiRoutingConfig.ts';
import {
  createGeminiClient,
  FREE_GEMINI_MODELS,
  generateWithModelFallback,
  parseGeminiError,
} from './geminiFailover.ts';

export interface CanonicalAiRequest {
  contents: GenerateContentParameters['contents'];
  systemInstruction: string;
  tools?: NonNullable<GenerateContentParameters['config']>['tools'];
  reasoning: 'fast' | 'deep';
  mode?: 'agent' | 'ask';
  needsTools?: boolean;
  needsImages?: boolean;
  needsStructuredOutput?: boolean;
  providerOverride?: 'auto' | AiProviderId;
  modelOverride?: string;
  priorityOrderOverride?: AiProviderId[];
  signal?: AbortSignal;
  envOptions?: EnvConfigOptions;
  customGeminiClient?: {
    models: {
      generateContent: (params: GenerateContentParameters) => Promise<GenerateContentResponse>;
    };
  } | null;
  forceInjectedGeminiClient?: boolean;
  backoffMs?: number;
  maxPasses?: number;
  fetchImpl?: typeof fetch;
  onStatus?: (message: string) => void;
  onModelSwitch?: (info: {
    fromProviderId?: AiProviderId;
    toProviderId: AiProviderId;
    fromModelId: string;
    toModelId: string;
    toLabel: string;
    reason: string;
  }) => void;
}

export interface CanonicalAiResult {
  response: GenerateContentResponse;
  providerId: AiProviderId;
  providerLabel: string;
  model: ProviderModelEntry;
  switchedFrom?: string[];
}

export class AiProviderRoutingError extends Error {
  public readonly statusCode: number;
  public readonly providerId?: AiProviderId;
  public readonly isCredentialError: boolean;
  public readonly isAborted: boolean;

  constructor(
    message: string,
    opts: {
      statusCode?: number;
      providerId?: AiProviderId;
      isCredentialError?: boolean;
      isAborted?: boolean;
    } = {}
  ) {
    super(redactProviderSecrets(message));
    this.name = opts.isAborted ? 'AbortError' : 'AiProviderRoutingError';
    this.statusCode = opts.statusCode ?? 503;
    this.providerId = opts.providerId;
    this.isCredentialError = Boolean(opts.isCredentialError);
    this.isAborted = Boolean(opts.isAborted);
  }
}

interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiContentPart {
  type: 'text' | 'image_url';
  text?: string;
  image_url?: { url: string };
}

interface OpenAiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | OpenAiContentPart[] | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

const providerModelCooldownUntil = new Map<string, number>();

export function clearProviderRoutingCooldowns(): void {
  providerModelCooldownUntil.clear();
}

export function isAbortLikeError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object' && err !== null) {
    const rec = err as { name?: string; code?: string; isAborted?: boolean };
    if (rec.isAborted || rec.name === 'AbortError' || rec.code === 'ABORT_ERR') {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\babort(ed)?\b|\bcancel(led)?\b/i.test(msg);
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new AiProviderRoutingError('Operation cancelled by user.', {
      statusCode: 499,
      isAborted: true,
    });
  }
}

export async function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    throwIfAborted(signal);
    return;
  }
  throwIfAborted(signal);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(
        new AiProviderRoutingError('Operation cancelled by user.', {
          statusCode: 499,
          isAborted: true,
        })
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeJsonSchemaNode(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  const s = schema as Schema & Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (typeof s.type === 'string') {
    const lower = s.type.toLowerCase();
    out.type =
      lower === 'object' ||
      lower === 'string' ||
      lower === 'number' ||
      lower === 'integer' ||
      lower === 'boolean' ||
      lower === 'array'
        ? lower
        : 'string';
  }
  if (typeof s.description === 'string' && s.description) {
    out.description = s.description;
  }
  if (Array.isArray(s.enum)) {
    out.enum = s.enum;
  }
  if (s.properties && typeof s.properties === 'object') {
    const props: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(s.properties)) {
      props[key] = normalizeJsonSchemaNode(val);
    }
    out.properties = props;
    if (!out.type) out.type = 'object';
  }
  if (Array.isArray(s.required)) {
    out.required = s.required.filter((x): x is string => typeof x === 'string');
  }
  if (s.items !== undefined) {
    out.items = normalizeJsonSchemaNode(s.items);
    if (!out.type) out.type = 'array';
  }
  if (typeof s.nullable === 'boolean') {
    // Omit Google-specific nullable if unsupported, or keep JSON Schema clean
  }
  return out;
}

export function canonicalToolsToOpenAi(
  tools: NonNullable<GenerateContentParameters['config']>['tools']
): OpenAiToolDefinition[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const defs: OpenAiToolDefinition[] = [];
  for (const item of tools as Tool[]) {
    if (!item || !Array.isArray(item.functionDeclarations)) continue;
    for (const fn of item.functionDeclarations) {
      if (!fn?.name) continue;
      defs.push({
        type: 'function',
        function: {
          name: fn.name,
          description: fn.description || undefined,
          parameters: fn.parameters
            ? normalizeJsonSchemaNode(fn.parameters)
            : { type: 'object', properties: {} },
        },
      });
    }
  }
  return defs;
}

function normalizeContentsList(contents: GenerateContentParameters['contents']): Content[] {
  if (Array.isArray(contents)) {
    return contents as Content[];
  }
  if (contents && typeof contents === 'object') {
    if ('parts' in (contents as Record<string, unknown>)) {
      const c = contents as Content;
      return [{ role: c.role || 'user', parts: c.parts ?? [] }];
    }
  }
  if (typeof contents === 'string') {
    return [{ role: 'user', parts: [{ text: contents }] }];
  }
  return [];
}

export function contentsRequireImages(contents: GenerateContentParameters['contents']): boolean {
  const list = normalizeContentsList(contents);
  for (const turn of list) {
    for (const part of turn.parts ?? []) {
      const inline = (part as Part & { inlineData?: { mimeType?: string } }).inlineData;
      if (inline?.mimeType?.startsWith('image/')) {
        return true;
      }
    }
  }
  return false;
}

export function canonicalContentsToOpenAiMessages(
  contents: GenerateContentParameters['contents'],
  systemInstruction: string
): OpenAiChatMessage[] {
  const messages: OpenAiChatMessage[] = [];
  if (systemInstruction && systemInstruction.trim()) {
    messages.push({
      role: 'system',
      content: systemInstruction,
    });
  }

  const list = normalizeContentsList(contents);
  let synthIdCounter = 0;
  const pendingCallIdsByName = new Map<string, string[]>();

  for (const turn of list) {
    const role = turn.role === 'model' ? 'assistant' : 'user';
    const parts = Array.isArray(turn.parts) ? turn.parts : [];

    if (role === 'assistant') {
      const textParts: string[] = [];
      const toolCalls: OpenAiToolCall[] = [];
      for (const part of parts) {
        const p = part as Part & { thought?: boolean };
        if (p.thought) continue;
        if (typeof p.text === 'string' && p.text) {
          textParts.push(p.text);
        } else if (p.functionCall?.name) {
          const id =
            (p.functionCall.id && String(p.functionCall.id).trim()) ||
            `call_hce_${++synthIdCounter}`;
          const queue = pendingCallIdsByName.get(p.functionCall.name) ?? [];
          queue.push(id);
          pendingCallIdsByName.set(p.functionCall.name, queue);
          toolCalls.push({
            id,
            type: 'function',
            function: {
              name: p.functionCall.name,
              arguments: JSON.stringify(p.functionCall.args ?? {}),
            },
          });
        }
      }

      if (textParts.length > 0 || toolCalls.length > 0) {
        const msg: OpenAiChatMessage = {
          role: 'assistant',
          content: textParts.length > 0 ? textParts.join('\n') : toolCalls.length > 0 ? null : '',
        };
        if (toolCalls.length > 0) {
          msg.tool_calls = toolCalls;
        }
        messages.push(msg);
      }
      continue;
    }

    // User turn: may contain tool functionResponses and/or text/images
    const fnResponses = parts.filter((p) => Boolean((p as Part).functionResponse));
    for (const part of fnResponses) {
      const fr = (part as Part).functionResponse!;
      const name = fr.name || 'tool';
      const queue = pendingCallIdsByName.get(name);
      const matchedId =
        (fr.id && String(fr.id).trim()) ||
        (queue && queue.length > 0 ? queue.shift()! : `call_hce_${++synthIdCounter}`);
      const payload =
        fr.response !== undefined
          ? typeof fr.response === 'string'
            ? fr.response
            : JSON.stringify(fr.response)
          : '{}';
      messages.push({
        role: 'tool',
        tool_call_id: matchedId,
        name,
        content: payload,
      });
    }

    const userContentParts: OpenAiContentPart[] = [];
    let hasMedia = false;
    for (const part of parts) {
      const p = part as Part;
      if (p.functionResponse) continue;
      if (typeof p.text === 'string' && p.text) {
        userContentParts.push({ type: 'text', text: p.text });
      } else if (p.inlineData?.data && p.inlineData?.mimeType?.startsWith('image/')) {
        hasMedia = true;
        userContentParts.push({
          type: 'image_url',
          image_url: {
            url: `data:${p.inlineData.mimeType};base64,${p.inlineData.data}`,
          },
        });
      }
    }

    if (userContentParts.length > 0) {
      if (hasMedia) {
        messages.push({ role: 'user', content: userContentParts });
      } else {
        messages.push({
          role: 'user',
          content: userContentParts.map((cp) => cp.text ?? '').join('\n\n'),
        });
      }
    }
  }

  return messages;
}

function safeParseToolArguments(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw !== 'string' || !raw.trim()) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function normalizeOpenAiResponseToCanonical(payload: unknown): GenerateContentResponse {
  const data = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const first = choices[0] ?? {};
  const message =
    first.message && typeof first.message === 'object'
      ? (first.message as Record<string, unknown>)
      : {};

  let textOut = '';
  if (typeof message.content === 'string') {
    textOut = message.content;
  } else if (Array.isArray(message.content)) {
    textOut = (message.content as Array<{ type?: string; text?: string }>)
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .join('');
  }

  const rawToolCalls = Array.isArray(message.tool_calls)
    ? (message.tool_calls as Array<{
        id?: string;
        type?: string;
        function?: { name?: string; arguments?: unknown };
      }>)
    : [];

  const functionCalls: FunctionCall[] = rawToolCalls
    .filter((tc) => Boolean(tc?.function?.name))
    .map((tc, idx) => ({
      id: (tc.id && String(tc.id)) || `call_oa_${Date.now()}_${idx}`,
      name: tc.function!.name!,
      args: safeParseToolArguments(tc.function!.arguments),
    }));

  const parts: Part[] = [];
  if (textOut) parts.push({ text: textOut });
  for (const fc of functionCalls) {
    parts.push({ functionCall: fc });
  }

  const rawFinish = typeof first.finish_reason === 'string' ? first.finish_reason.toLowerCase() : 'stop';
  const finishReason = rawFinish === 'length' ? 'MAX_TOKENS' : 'STOP';

  return {
    text: textOut,
    functionCalls: functionCalls.length > 0 ? functionCalls : undefined,
    candidates: [
      {
        content: {
          role: 'model',
          parts,
        },
        finishReason,
      },
    ],
  } as unknown as GenerateContentResponse;
}

interface ClassifiedProviderError {
  status: number;
  message: string;
  isCredentialError: boolean;
  isModelCapabilityError: boolean;
  isRetryableFailover: boolean;
  retryAfterMs?: number;
}

export function classifyUpstreamProviderError(
  providerId: AiProviderId,
  status: number,
  rawBody: string
): ClassifiedProviderError {
  const providerLabel = AI_PROVIDER_LABELS[providerId];
  let extractedMsg = rawBody.trim();
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string; code?: string | number } | string;
      errors?: Array<{ message?: string; code?: number }>;
      message?: string;
    };
    if (typeof parsed.error === 'string' && parsed.error.trim()) {
      extractedMsg = parsed.error.trim();
    } else if (parsed.error && typeof parsed.error === 'object' && typeof parsed.error.message === 'string') {
      extractedMsg = parsed.error.message.trim();
    } else if (Array.isArray(parsed.errors) && parsed.errors[0]?.message) {
      extractedMsg = parsed.errors[0].message.trim();
    } else if (typeof parsed.message === 'string' && parsed.message.trim()) {
      extractedMsg = parsed.message.trim();
    }
  } catch {
    // keep rawBody
  }
  const cleanMsg = redactProviderSecrets(extractedMsg || `HTTP ${status}`);
  const lower = cleanMsg.toLowerCase();

  const isCredentialError =
    status === 401 ||
    status === 403 ||
    lower.includes('invalid api key') ||
    lower.includes('invalid authentication credentials') ||
    lower.includes('authentication error') ||
    lower.includes('unauthorized') ||
    lower.includes('api key not valid') ||
    lower.includes('incorrect api key') ||
    lower.includes('unable to authenticate');

  const isModelCapabilityError =
    status === 404 ||
    (status === 400 &&
      (lower.includes('does not support tools') ||
        lower.includes('tool use is not supported') ||
        lower.includes('tool calling is not supported') ||
        lower.includes('tools is not supported') ||
        lower.includes('not a multimodal model') ||
        lower.includes('does not support image') ||
        lower.includes('model not found') ||
        lower.includes('unknown model') ||
        lower.includes('is not a valid model') ||
        lower.includes('decommissioned') ||
        lower.includes('no endpoints found')));

  const isRetryableFailover =
    status === 408 ||
    status === 429 ||
    status >= 500 ||
    isModelCapabilityError ||
    lower.includes('rate limit') ||
    lower.includes('quota') ||
    lower.includes('overloaded') ||
    lower.includes('temporarily unavailable') ||
    lower.includes('capacity');

  const formattedMsg = isCredentialError
    ? `${providerLabel} credential authentication failed (${status}): ${cleanMsg}. Check your credentials in HCE Settings.`
    : `${providerLabel} error (${status}): ${cleanMsg}`;

  return {
    status,
    message: formattedMsg,
    isCredentialError,
    isModelCapabilityError,
    isRetryableFailover,
  };
}

function buildProviderEndpointRequest(params: {
  providerId: Exclude<AiProviderId, 'gemini'>;
  model: ProviderModelEntry;
  messages: OpenAiChatMessage[];
  openAiTools: OpenAiToolDefinition[];
  reasoning: 'fast' | 'deep';
}): { url: string; headers: Record<string, string>; body: Record<string, unknown> } {
  const { providerId, model, messages, openAiTools, reasoning } = params;

  const baseBody: Record<string, unknown> = {
    model: model.id,
    messages,
    temperature: reasoning === 'deep' ? 0.2 : 0.3,
    max_tokens: providerId === 'groq' ? 8192 : 16384,
  };
  if (openAiTools.length > 0 && model.supportsTools) {
    baseBody.tools = openAiTools;
    baseBody.tool_choice = 'auto';
  }

  if (providerId === 'openrouter') {
    const key = (process.env.OPENROUTER_API_KEY || '').trim();
    return {
      url: 'https://openrouter.ai/api/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
        'X-Title': 'Hafiz Code Editor (HCE)',
      },
      body: baseBody,
    };
  }

  if (providerId === 'groq') {
    const key = (process.env.GROQ_API_KEY || '').trim();
    return {
      url: 'https://api.groq.com/openai/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: baseBody,
    };
  }

  throw new AiProviderRoutingError(`Unsupported non-Gemini AI provider: ${String(providerId)}`, {
    statusCode: 400,
  });
}

function createCombinedTimeoutAndAbortSignal(
  callerSignal: AbortSignal | undefined,
  timeoutMs: number
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`Provider request timed out after ${Math.round(timeoutMs / 1000)}s.`));
  }, timeoutMs);

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new Error('Cancelled by user.'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}

async function executeOpenAiCompatibleModel(params: {
  providerId: Exclude<AiProviderId, 'gemini'>;
  model: ProviderModelEntry;
  messages: OpenAiChatMessage[];
  openAiTools: OpenAiToolDefinition[];
  reasoning: 'fast' | 'deep';
  signal?: AbortSignal;
  fetchImpl: typeof fetch;
}): Promise<GenerateContentResponse> {
  throwIfAborted(params.signal);
  const reqSpec = buildProviderEndpointRequest({
    providerId: params.providerId,
    model: params.model,
    messages: params.messages,
    openAiTools: params.openAiTools,
    reasoning: params.reasoning,
  });

  const { signal, cleanup } = createCombinedTimeoutAndAbortSignal(params.signal, 90_000);
  try {
    const resp = await params.fetchImpl(reqSpec.url, {
      method: 'POST',
      headers: reqSpec.headers,
      body: JSON.stringify(reqSpec.body),
      signal,
    });

    const rawText = await resp.text();
    throwIfAborted(params.signal);

    if (!resp.ok) {
      const classified = classifyUpstreamProviderError(params.providerId, resp.status, rawText);
      const retryAfterHeader = resp.headers.get('retry-after');
      if (retryAfterHeader && /^\d+$/.test(retryAfterHeader.trim())) {
        classified.retryAfterMs = Number(retryAfterHeader.trim()) * 1000;
      }
      const err = new AiProviderRoutingError(classified.message, {
        statusCode: classified.status,
        providerId: params.providerId,
        isCredentialError: classified.isCredentialError,
      }) as AiProviderRoutingError & {
        isModelCapabilityError?: boolean;
        isRetryableFailover?: boolean;
        retryAfterMs?: number;
      };
      err.isModelCapabilityError = classified.isModelCapabilityError;
      err.isRetryableFailover = classified.isRetryableFailover;
      err.retryAfterMs = classified.retryAfterMs;
      throw err;
    }

    let parsedJson: unknown;
    try {
      parsedJson = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new AiProviderRoutingError(
        `${AI_PROVIDER_LABELS[params.providerId]} returned non-JSON response.`,
        { statusCode: 502, providerId: params.providerId }
      );
    }

    const canonical = normalizeOpenAiResponseToCanonical(parsedJson);
    return canonical;
  } catch (err) {
    if (params.signal?.aborted || isAbortLikeError(err)) {
      if (params.signal?.aborted) {
        throw new AiProviderRoutingError('Operation cancelled by user.', {
          statusCode: 499,
          providerId: params.providerId,
          isAborted: true,
        });
      }
      // Upstream timeout -> retryable failover
      const timeoutErr = new AiProviderRoutingError(
        `${AI_PROVIDER_LABELS[params.providerId]} request timed out.`,
        { statusCode: 504, providerId: params.providerId }
      ) as AiProviderRoutingError & { isRetryableFailover?: boolean };
      timeoutErr.isRetryableFailover = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    cleanup();
  }
}

export async function generateWithProviderRouting(
  request: CanonicalAiRequest
): Promise<CanonicalAiResult> {
  throwIfAborted(request.signal);

  // If unit tests injected a custom aiClientFactory explicitly, preserve 100% compatibility
  if (
    request.forceInjectedGeminiClient &&
    request.customGeminiClient &&
    (!request.providerOverride || request.providerOverride === 'auto' || request.providerOverride === 'gemini')
  ) {
    const geminiRes = await generateWithModelFallback({
      generateContent: (p) => request.customGeminiClient!.models.generateContent(p),
      contents: request.contents,
      systemInstruction: request.systemInstruction,
      tools: request.tools,
      reasoning: request.reasoning,
      mode: request.mode ?? 'agent',
      preferredModelId: request.modelOverride,
      signal: request.signal,
      backoffMs: request.backoffMs ?? 0,
      maxPasses: request.maxPasses ?? 2,
      onRetryWait: ({ message }) => request.onStatus?.(message),
      onModelSwitch: (info) =>
        request.onModelSwitch?.({
          fromProviderId: 'gemini',
          toProviderId: 'gemini',
          fromModelId: info.fromModelId,
          toModelId: info.toModelId,
          toLabel: info.toLabel,
          reason: info.reason,
        }),
    });
    return {
      response: geminiRes.response,
      providerId: 'gemini',
      providerLabel: AI_PROVIDER_LABELS.gemini,
      model: {
        id: geminiRes.model.id,
        label: geminiRes.model.label,
        providerId: 'gemini',
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: true,
        freeTier: true,
      },
      switchedFrom: geminiRes.switchedFrom,
    };
  }

  const routingConfig = getAiRoutingConfig(request.envOptions);
  const providerStatuses = getAllAiProviderConfigStatus(request.envOptions);
  const effectivePriority = normalizePriorityOrder(
    request.priorityOrderOverride ?? routingConfig.priorityOrder
  );
  const requestedProvider = request.providerOverride ?? routingConfig.selectedProvider ?? 'auto';
  const needsImages = Boolean(request.needsImages || contentsRequireImages(request.contents));
  const needsTools = Boolean(
    request.needsTools ?? (Array.isArray(request.tools) && request.tools.length > 0)
  );
  const fetchImpl = request.fetchImpl ?? fetch;

  let orderedProviders: AiProviderId[];
  if (requestedProvider !== 'auto') {
    const status = providerStatuses.providers[requestedProvider];
    if (!status?.configured) {
      throw new AiProviderRoutingError(
        `${AI_PROVIDER_LABELS[requestedProvider]} is selected manually, but its credentials are not configured in HCE Settings.`,
        { statusCode: 400, providerId: requestedProvider, isCredentialError: true }
      );
    }
    orderedProviders = [requestedProvider];
  } else {
    orderedProviders = effectivePriority.filter(
      (pid) => providerStatuses.providers[pid]?.configured
    );
    if (orderedProviders.length === 0) {
      throw new AiProviderRoutingError(
        'No AI provider credentials configured. Add OPENROUTER_API_KEY, GROQ_API_KEY, or GEMINI_API_KEY in HCE Settings -> AI & Backend Configuration.',
        { statusCode: 500, isCredentialError: true }
      );
    }
  }

  const openAiTools = needsTools ? canonicalToolsToOpenAi(request.tools) : [];
  const openAiMessages = canonicalContentsToOpenAiMessages(
    request.contents,
    request.systemInstruction
  );

  const switchedFrom: string[] = [];
  const errorsEncountered: string[] = [];
  let lastStatusCode = 503;

  for (let pIdx = 0; pIdx < orderedProviders.length; pIdx++) {
    throwIfAborted(request.signal);
    const providerId = orderedProviders[pIdx];
    const providerLabel = AI_PROVIDER_LABELS[providerId];
    const preferredModelForProvider =
      request.providerOverride === providerId || requestedProvider === providerId
        ? request.modelOverride || routingConfig.selectedModels[providerId]
        : routingConfig.selectedModels[providerId];

    if (providerId === 'gemini') {
      const geminiClient = request.customGeminiClient ?? createGeminiClient();
      if (!geminiClient) {
        if (orderedProviders.length === 1) {
          throw new AiProviderRoutingError(
            'Google Gemini API key is missing or invalid. Configure GEMINI_API_KEY in HCE Settings.',
            { statusCode: 401, providerId: 'gemini', isCredentialError: true }
          );
        }
        continue;
      }

      const geminiModels = [...FREE_GEMINI_MODELS];
      try {
        request.onStatus?.(
          `Using ${providerLabel}${preferredModelForProvider ? ` (${preferredModelForProvider})` : ''}...`
        );
        const geminiResult = await generateWithModelFallback({
          generateContent: (p) => geminiClient.models.generateContent(p),
          contents: request.contents,
          systemInstruction: request.systemInstruction,
          tools: request.tools,
          reasoning: request.reasoning,
          mode: request.mode ?? 'agent',
          preferredModelId: preferredModelForProvider,
          models: geminiModels,
          signal: request.signal,
          backoffMs: request.backoffMs ?? 600,
          maxPasses: request.maxPasses ?? 2,
          onRetryWait: ({ message }) => request.onStatus?.(message),
          onModelSwitch: (info) => {
            request.onModelSwitch?.({
              fromProviderId: 'gemini',
              toProviderId: 'gemini',
              fromModelId: info.fromModelId,
              toModelId: info.toModelId,
              toLabel: info.toLabel,
              reason: info.reason,
            });
          },
        });
        return {
          response: geminiResult.response,
          providerId: 'gemini',
          providerLabel,
          model: {
            id: geminiResult.model.id,
            label: `${providerLabel} · ${geminiResult.model.label}`,
            providerId: 'gemini',
            supportsTools: true,
            supportsStructuredOutput: true,
            supportsVision: true,
            freeTier: true,
          },
          switchedFrom:
            switchedFrom.length > 0 || (geminiResult.switchedFrom?.length ?? 0) > 0
              ? Array.from(new Set([...switchedFrom, ...(geminiResult.switchedFrom ?? [])]))
              : undefined,
        };
      } catch (err) {
        if (request.signal?.aborted || isAbortLikeError(err)) {
          throw new AiProviderRoutingError('Operation cancelled by user.', {
            statusCode: 499,
            providerId: 'gemini',
            isAborted: true,
          });
        }
        const parsed = parseGeminiError(err);
        if (parsed.status === 401 || parsed.status === 403 || /api key not valid/i.test(parsed.message)) {
          throw new AiProviderRoutingError(
            `Google Gemini credential authentication failed (${parsed.status ?? 401}): ${parsed.message}. Check GEMINI_API_KEY in HCE Settings.`,
            { statusCode: parsed.status ?? 401, providerId: 'gemini', isCredentialError: true }
          );
        }
        lastStatusCode = parsed.status ?? 503;
        errorsEncountered.push(`${providerLabel}: ${parsed.message}`);
        switchedFrom.push(`gemini`);
        const nextPid = orderedProviders[pIdx + 1];
        if (nextPid) {
          const nextLabel = AI_PROVIDER_LABELS[nextPid];
          request.onStatus?.(`${providerLabel} unavailable (${parsed.message}) — switching to ${nextLabel}...`);
        }
        continue;
      }
    }

    // OpenRouter / Groq
    const candidates = resolveModelCandidatesForProvider({
      providerId,
      preferredModelId: preferredModelForProvider,
      needsTools,
      needsImages,
      needsStructuredOutput: request.needsStructuredOutput,
    });

    if (candidates.length === 0) {
      errorsEncountered.push(
        `${providerLabel}: no configured model supports the required capabilities (${needsImages ? 'vision' : 'tools'}).`
      );
      const nextPid = orderedProviders[pIdx + 1];
      if (nextPid) {
        request.onStatus?.(
          `${providerLabel} has no ${needsImages ? 'vision-capable' : 'tool-capable'} model for this step — switching to ${AI_PROVIDER_LABELS[nextPid]}...`
        );
      }
      continue;
    }

    const now = Date.now();
    const sortedCandidates = [
      ...candidates.filter((c) => (providerModelCooldownUntil.get(`${providerId}:${c.id}`) ?? 0) <= now),
      ...candidates.filter((c) => (providerModelCooldownUntil.get(`${providerId}:${c.id}`) ?? 0) > now),
    ];

    for (let mIdx = 0; mIdx < sortedCandidates.length; mIdx++) {
      throwIfAborted(request.signal);
      const model = sortedCandidates[mIdx];
      try {
        const response = await executeOpenAiCompatibleModel({
          providerId,
          model,
          messages: openAiMessages,
          openAiTools,
          reasoning: request.reasoning,
          signal: request.signal,
          fetchImpl,
        });

        providerModelCooldownUntil.delete(`${providerId}:${model.id}`);
        return {
          response,
          providerId,
          providerLabel,
          model: {
            ...model,
            label: `${providerLabel} · ${model.label}`,
          },
          switchedFrom: switchedFrom.length > 0 ? Array.from(new Set(switchedFrom)) : undefined,
        };
      } catch (err) {
        if (request.signal?.aborted || isAbortLikeError(err)) {
          throw new AiProviderRoutingError('Operation cancelled by user.', {
            statusCode: 499,
            providerId,
            isAborted: true,
          });
        }

        const typed = err as Partial<AiProviderRoutingError> & {
          isModelCapabilityError?: boolean;
          isRetryableFailover?: boolean;
          retryAfterMs?: number;
        };

        // Explicit rule: NEVER silently fall over on invalid/rejected credentials!
        if (typed.isCredentialError) {
          throw err;
        }

        const errMsg = err instanceof Error ? err.message : String(err);
        lastStatusCode = typed.statusCode ?? 503;
        errorsEncountered.push(`${providerLabel} (${model.id}): ${errMsg}`);
        switchedFrom.push(`${providerId}:${model.id}`);

        const cooldownKey = `${providerId}:${model.id}`;
        if (!typed.isModelCapabilityError) {
          const cooldownDuration = typed.retryAfterMs
            ? Math.min(60_000, typed.retryAfterMs)
            : typed.statusCode === 429
              ? 18_000
              : 8_000;
          providerModelCooldownUntil.set(cooldownKey, Date.now() + cooldownDuration);
        }

        const nextSameProvider = sortedCandidates[mIdx + 1];
        if (nextSameProvider) {
          request.onModelSwitch?.({
            fromProviderId: providerId,
            toProviderId: providerId,
            fromModelId: model.id,
            toModelId: nextSameProvider.id,
            toLabel: `${providerLabel} · ${nextSameProvider.label}`,
            reason: errMsg,
          });
          request.onStatus?.(
            `${providerLabel} (${model.id}) hit ${typed.statusCode ?? 'error'} — trying ${nextSameProvider.label}...`
          );
          if ((request.backoffMs ?? 300) > 0 && !typed.isModelCapabilityError) {
            await abortableSleep(Math.min(400, request.backoffMs ?? 250), request.signal);
          }
          continue;
        }

        // Next configured provider in priority chain
        const nextProviderId = orderedProviders[pIdx + 1];
        if (nextProviderId) {
          const nextLabel = AI_PROVIDER_LABELS[nextProviderId];
          request.onModelSwitch?.({
            fromProviderId: providerId,
            toProviderId: nextProviderId,
            fromModelId: model.id,
            toModelId: 'auto',
            toLabel: nextLabel,
            reason: errMsg,
          });
          request.onStatus?.(
            `${providerLabel} unavailable (${typed.statusCode ?? 'error'}) — failing over to ${nextLabel}...`
          );
        }
      }
    }
  }

  const summary =
    errorsEncountered.length > 0
      ? errorsEncountered.slice(0, 4).join(' | ')
      : 'All configured AI providers failed to respond.';
  throw new AiProviderRoutingError(
    `Unable to complete AI request across configured providers (${summary}).`,
    { statusCode: lastStatusCode }
  );
}
