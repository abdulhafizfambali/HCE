import {
  isPlaceholderOrEmptyApiKey,
  redactProviderSecrets,
  validateCredentialValue,
  type AiProviderId,
} from './envConfig.ts';

export type ProviderConnectionState =
  | 'connected'
  | 'authentication_failed'
  | 'invalid_configuration'
  | 'provider_unavailable'
  | 'rate_limited';

export interface ProviderConnectionTestResult {
  providerId: AiProviderId;
  status: ProviderConnectionState;
  statusLabel:
    | 'Connected'
    | 'Authentication failed'
    | 'Invalid configuration'
    | 'Provider unavailable'
    | 'Rate limited';
  ok: boolean;
  message: string;
  httpStatus?: number;
  checkedAt: number;
}

export interface TestProviderConnectionOptions {
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

const STATUS_LABELS: Record<
  ProviderConnectionState,
  ProviderConnectionTestResult['statusLabel']
> = {
  connected: 'Connected',
  authentication_failed: 'Authentication failed',
  invalid_configuration: 'Invalid configuration',
  provider_unavailable: 'Provider unavailable',
  rate_limited: 'Rate limited',
};

function makeTestResult(
  providerId: AiProviderId,
  status: ProviderConnectionState,
  message: string,
  httpStatus?: number
): ProviderConnectionTestResult {
  return {
    providerId,
    status,
    statusLabel: STATUS_LABELS[status],
    ok: status === 'connected',
    message: redactProviderSecrets(message),
    ...(httpStatus !== undefined ? { httpStatus } : {}),
    checkedAt: Date.now(),
  };
}

async function readUpstreamSummary(res: Response): Promise<string> {
  try {
    const raw = await res.text();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw) as {
        error?: { message?: string } | string;
        errors?: Array<{ message?: string; code?: number }>;
        message?: string;
      };
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        return redactProviderSecrets(parsed.error.trim()).slice(0, 200);
      }
      if (
        parsed?.error &&
        typeof parsed.error === 'object' &&
        typeof parsed.error.message === 'string' &&
        parsed.error.message.trim()
      ) {
        return redactProviderSecrets(parsed.error.message.trim()).slice(0, 200);
      }
      if (Array.isArray(parsed?.errors) && parsed.errors[0]?.message) {
        return redactProviderSecrets(String(parsed.errors[0].message)).slice(0, 200);
      }
      if (typeof parsed?.message === 'string' && parsed.message.trim()) {
        return redactProviderSecrets(parsed.message.trim()).slice(0, 200);
      }
    } catch {
      // plain text fallback
    }
    return redactProviderSecrets(raw.replace(/\s+/g, ' ').trim()).slice(0, 200);
  } catch {
    return '';
  }
}

function classifyFetchError(providerId: AiProviderId, err: unknown): ProviderConnectionTestResult {
  const rawMsg = err instanceof Error ? err.message : String(err || 'Network error');
  const safeMsg = redactProviderSecrets(rawMsg);
  if (/abort|timeout/i.test(safeMsg)) {
    return makeTestResult(
      providerId,
      'provider_unavailable',
      'Connection timed out while contacting provider API.'
    );
  }
  return makeTestResult(
    providerId,
    'provider_unavailable',
    `Unable to reach provider endpoint: ${safeMsg}`
  );
}

export async function testAiProviderConnection(
  providerId: AiProviderId,
  options: TestProviderConnectionOptions = {}
): Promise<ProviderConnectionTestResult> {
  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 10_000;

  if (providerId === 'gemini') {
    const rawKey = process.env.GEMINI_API_KEY;
    if (isPlaceholderOrEmptyApiKey(rawKey)) {
      return makeTestResult(
        'gemini',
        'invalid_configuration',
        'GEMINI_API_KEY is missing or still set to a placeholder value.'
      );
    }
    const keyCheck = validateCredentialValue('GEMINI_API_KEY', rawKey);
    if (!keyCheck.ok) {
      return makeTestResult('gemini', 'invalid_configuration', keyCheck.error);
    }

    try {
      const res = await fetchImpl(
        'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'x-goog-api-key': keyCheck.value,
          },
          signal: AbortSignal.timeout(timeoutMs),
        }
      );

      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { models?: unknown[] };
        if (Array.isArray(body?.models)) {
          return makeTestResult(
            'gemini',
            'connected',
            'Authenticated with Google Gemini API successfully.',
            res.status
          );
        }
        return makeTestResult(
          'gemini',
          'provider_unavailable',
          'Gemini API returned an unexpected response format.',
          res.status
        );
      }

      const detail = await readUpstreamSummary(res);
      if (res.status === 401 || res.status === 403 || (res.status === 400 && /api.?key|invalid|unauthorized/i.test(detail))) {
        return makeTestResult(
          'gemini',
          'authentication_failed',
          detail ? `Gemini authentication failed: ${detail}` : 'Gemini API key was rejected.',
          res.status
        );
      }
      if (res.status === 429) {
        return makeTestResult(
          'gemini',
          'rate_limited',
          detail ? `Gemini rate limit reached: ${detail}` : 'Gemini API quota or rate limit exceeded.',
          res.status
        );
      }
      if (res.status === 400 || res.status === 404) {
        return makeTestResult(
          'gemini',
          'invalid_configuration',
          detail || `Invalid Gemini request configuration (HTTP ${res.status}).`,
          res.status
        );
      }
      return makeTestResult(
        'gemini',
        'provider_unavailable',
        detail || `Gemini API returned HTTP ${res.status}.`,
        res.status
      );
    } catch (err) {
      return classifyFetchError('gemini', err);
    }
  }


  if (providerId === 'groq') {
    const rawKey = process.env.GROQ_API_KEY;
    if (isPlaceholderOrEmptyApiKey(rawKey)) {
      return makeTestResult(
        'groq',
        'invalid_configuration',
        'GROQ_API_KEY is missing or still set to a placeholder value.'
      );
    }
    const keyCheck = validateCredentialValue('GROQ_API_KEY', rawKey);
    if (!keyCheck.ok) {
      return makeTestResult('groq', 'invalid_configuration', keyCheck.error);
    }

    try {
      const res = await fetchImpl('https://api.groq.com/openai/v1/models', {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${keyCheck.value}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as { data?: unknown[] };
        if (Array.isArray(body?.data)) {
          return makeTestResult(
            'groq',
            'connected',
            'Authenticated with Groq API successfully.',
            res.status
          );
        }
        return makeTestResult(
          'groq',
          'provider_unavailable',
          'Groq API returned an unexpected response payload.',
          res.status
        );
      }

      const detail = await readUpstreamSummary(res);
      if (res.status === 401 || res.status === 403) {
        return makeTestResult(
          'groq',
          'authentication_failed',
          detail ? `Groq authentication failed: ${detail}` : 'Groq API key was rejected.',
          res.status
        );
      }
      if (res.status === 429) {
        return makeTestResult(
          'groq',
          'rate_limited',
          detail || 'Groq API rate limit exceeded.',
          res.status
        );
      }
      if (res.status === 400 || res.status === 404) {
        return makeTestResult(
          'groq',
          'invalid_configuration',
          detail || `Invalid Groq configuration (HTTP ${res.status}).`,
          res.status
        );
      }
      return makeTestResult(
        'groq',
        'provider_unavailable',
        detail || `Groq API returned HTTP ${res.status}.`,
        res.status
      );
    } catch (err) {
      return classifyFetchError('groq', err);
    }
  }

  // OpenRouter
  const rawKey = process.env.OPENROUTER_API_KEY;
  if (isPlaceholderOrEmptyApiKey(rawKey)) {
    return makeTestResult(
      'openrouter',
      'invalid_configuration',
      'OPENROUTER_API_KEY is missing or still set to a placeholder value.'
    );
  }
  const keyCheck = validateCredentialValue('OPENROUTER_API_KEY', rawKey);
  if (!keyCheck.ok) {
    return makeTestResult('openrouter', 'invalid_configuration', keyCheck.error);
  }

  try {
    const res = await fetchImpl('https://openrouter.ai/api/v1/auth/key', {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${keyCheck.value}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.ok) {
      const body = (await res.json().catch(() => ({}))) as { data?: Record<string, unknown> };
      if (body && typeof body.data === 'object' && body.data !== null) {
        return makeTestResult(
          'openrouter',
          'connected',
          'Authenticated with OpenRouter API successfully.',
          res.status
        );
      }
      return makeTestResult(
        'openrouter',
        'provider_unavailable',
        'OpenRouter returned an unexpected auth payload.',
        res.status
      );
    }

    const detail = await readUpstreamSummary(res);
    if (res.status === 401 || res.status === 403) {
      return makeTestResult(
        'openrouter',
        'authentication_failed',
        detail ? `OpenRouter authentication failed: ${detail}` : 'OpenRouter API key was rejected.',
        res.status
      );
    }
    if (res.status === 429) {
      return makeTestResult(
        'openrouter',
        'rate_limited',
        detail || 'OpenRouter API rate limit exceeded.',
        res.status
      );
    }
    if (res.status === 400 || res.status === 404) {
      return makeTestResult(
        'openrouter',
        'invalid_configuration',
        detail || `Invalid OpenRouter configuration (HTTP ${res.status}).`,
        res.status
      );
    }
    return makeTestResult(
      'openrouter',
      'provider_unavailable',
      detail || `OpenRouter API returned HTTP ${res.status}.`,
      res.status
    );
  } catch (err) {
    return classifyFetchError('openrouter', err);
  }
}
