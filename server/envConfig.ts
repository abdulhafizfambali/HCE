import dotenv from 'dotenv';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type AiProviderId = 'gemini' | 'groq' | 'openrouter';

export const ALL_AI_PROVIDER_IDS: readonly AiProviderId[] = [
  'openrouter',
  'groq',
  'gemini',
] as const;

export type AiCredentialEnvVar =
  | 'GEMINI_API_KEY'
  | 'GROQ_API_KEY'
  | 'OPENROUTER_API_KEY';

export interface AiCredentialFieldSpec {
  envVar: AiCredentialEnvVar;
  fieldKey: 'apiKey' | 'apiToken' | 'accountId';
  label: string;
  secret: boolean;
}

export interface AiProviderDefinition {
  id: AiProviderId;
  name: string;
  description: string;
  fields: readonly AiCredentialFieldSpec[];
}

export const AI_PROVIDER_DEFINITIONS: readonly AiProviderDefinition[] = [
  {
    id: 'gemini',
    name: 'Google Gemini',
    description: 'Powers the HCE AI Agent, inline completions, and live preview AI gateway.',
    fields: [
      {
        envVar: 'GEMINI_API_KEY',
        fieldKey: 'apiKey',
        label: 'Gemini API Key',
        secret: true,
      },
    ],
  },
  {
    id: 'groq',
    name: 'Groq',
    description: 'Ultra-low-latency inference powered by GroqCloud API credentials.',
    fields: [
      {
        envVar: 'GROQ_API_KEY',
        fieldKey: 'apiKey',
        label: 'Groq API Key',
        secret: true,
      },
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    description: 'Unified multi-model routing gateway configured on the backend server.',
    fields: [
      {
        envVar: 'OPENROUTER_API_KEY',
        fieldKey: 'apiKey',
        label: 'OpenRouter API Key',
        secret: true,
      },
    ],
  },
] as const;

export const AI_CREDENTIAL_ENV_VARS: readonly AiCredentialEnvVar[] = [
  'GEMINI_API_KEY',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
] as const;

const AI_CREDENTIAL_ENV_SET = new Set<string>(AI_CREDENTIAL_ENV_VARS);

export interface EnvResolutionOptions {
  appRootDir?: string;
  userDataDir?: string;
  cwd?: string;
}

export type EnvConfigOptions = EnvResolutionOptions;

export interface LoadedHceEnvResult {
  loadedFiles: string[];
  primaryEnvPath: string;
  geminiConfigured: boolean;
  geminiSource: 'environment' | 'dotenv' | 'none';
  configuredProviders: AiProviderId[];
}

export interface GeminiConfigStatus {
  configured: boolean;
  envVar: 'GEMINI_API_KEY';
  source: 'environment' | 'dotenv' | 'none';
  envPath: string;
}

export interface AiCredentialFieldStatus {
  envVar: AiCredentialEnvVar;
  fieldKey: 'apiKey' | 'apiToken' | 'accountId';
  label: string;
  configured: boolean;
  source: 'environment' | 'dotenv' | 'none';
}

export interface AiProviderConfigStatus {
  providerId: AiProviderId;
  name: string;
  description: string;
  configured: boolean;
  partiallyConfigured: boolean;
  source: 'environment' | 'dotenv' | 'mixed' | 'none';
  envPath: string;
  fields: AiCredentialFieldStatus[];
}

export interface PersistenceEnvironmentInfo {
  persistenceMode: 'desktop-userdata' | 'local-dotenv' | 'ephemeral-container' | 'read-only';
  persistentAcrossRestarts: boolean;
  envPath: string;
  summary: string;
  warning?: string;
}

export interface AllAiProvidersConfigResponse {
  providers: Record<AiProviderId, AiProviderConfigStatus>;
  persistence: PersistenceEnvironmentInfo;
}

const PLACEHOLDER_KEYS = new Set([
  'MY_GEMINI_API_KEY',
  'YOUR_GEMINI_API_KEY',
  'YOUR_API_KEY',
  'GEMINI_API_KEY',
  'MY_GROQ_API_KEY',
  'YOUR_GROQ_API_KEY',
  'GROQ_API_KEY',
  'MY_OPENROUTER_API_KEY',
  'YOUR_OPENROUTER_API_KEY',
  'OPENROUTER_API_KEY',
  'REPLACE_WITH_YOUR_KEY',
  'REPLACE_ME',
  'YOUR_TOKEN_HERE',
  'CHANGEME',
]);

export function isAiProviderId(value: unknown): value is AiProviderId {
  return value === 'gemini' || value === 'groq' || value === 'openrouter';
}

export function getAiProviderDefinition(providerId: AiProviderId): AiProviderDefinition {
  const def = AI_PROVIDER_DEFINITIONS.find((p) => p.id === providerId);
  if (!def) {
    throw new Error(`Unknown AI provider: ${String(providerId)}`);
  }
  return def;
}

export function isPlaceholderOrEmptyApiKey(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_KEYS.has(trimmed.toUpperCase())) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  if (/^(?:your|my|example|sample|placeholder)[_-]/i.test(trimmed)) return true;
  return false;
}

export function resolveAppRootDir(importMetaUrl: string, cwd = process.cwd()): string {
  const startDir = path.dirname(fileURLToPath(importMetaUrl));
  let cursor = startDir;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(cursor, 'package.json'))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return cwd;
}

export function resolveHceEnvPaths(options: EnvResolutionOptions = {}): {
  candidates: string[];
  primaryWritablePath: string;
} {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const appRootDir = options.appRootDir ? path.resolve(options.appRootDir) : cwd;
  const userDataDir = options.userDataDir ? path.resolve(options.userDataDir) : '';

  const rawCandidates = [
    userDataDir ? path.join(userDataDir, '.env') : '',
    path.join(appRootDir, '.env'),
    path.join(cwd, '.env'),
  ].filter(Boolean);

  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const p of rawCandidates) {
    const resolved = path.resolve(p);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(resolved);
    }
  }

  const primaryWritablePath = userDataDir
    ? path.join(userDataDir, '.env')
    : path.join(appRootDir, '.env');

  return { candidates, primaryWritablePath };
}

function getEnvSourceMap(): Set<string> {
  const g = globalThis as { __hceDotenvLoadedKeys?: Set<string> };
  if (!g.__hceDotenvLoadedKeys) {
    g.__hceDotenvLoadedKeys = new Set<string>();
  }
  return g.__hceDotenvLoadedKeys;
}

export function loadHceEnv(options: EnvResolutionOptions = {}): LoadedHceEnvResult {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const loadedFiles: string[] = [];
  const dotenvKeys = getEnvSourceMap();

  for (const envPath of candidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const stat = fs.statSync(envPath);
      if (!stat.isFile()) continue;
      const raw = fs.readFileSync(envPath, 'utf8');
      const parsed = dotenv.parse(raw);
      loadedFiles.push(envPath);

      for (const [k, v] of Object.entries(parsed)) {
        const current = process.env[k];
        const isCredentialKey = AI_CREDENTIAL_ENV_SET.has(k);
        const currentIsEmptyOrPlaceholder = isCredentialKey
          ? isPlaceholderOrEmptyApiKey(current)
          : current === undefined || current === '';
        const incomingIsValid = isCredentialKey ? !isPlaceholderOrEmptyApiKey(v) : v !== '';

        if (currentIsEmptyOrPlaceholder && incomingIsValid) {
          process.env[k] = v;
          dotenvKeys.add(k);
        }
      }
    } catch {
      // Ignore unreadable candidate .env files
    }
  }

  const geminiStatus = getGeminiConfigStatus(options);
  const allStatuses = getAllAiProviderConfigStatus(options);
  const configuredProviders = (Object.keys(allStatuses.providers) as AiProviderId[]).filter(
    (id) => allStatuses.providers[id].configured
  );

  return {
    loadedFiles,
    primaryEnvPath: primaryWritablePath,
    geminiConfigured: geminiStatus.configured,
    geminiSource: geminiStatus.source,
    configuredProviders,
  };
}

function getFieldSource(envVar: AiCredentialEnvVar): {
  configured: boolean;
  source: 'environment' | 'dotenv' | 'none';
} {
  const configured = !isPlaceholderOrEmptyApiKey(process.env[envVar]);
  if (!configured) {
    return { configured: false, source: 'none' };
  }
  return {
    configured: true,
    source: getEnvSourceMap().has(envVar) ? 'dotenv' : 'environment',
  };
}

export function getPersistenceEnvironmentInfo(
  options: EnvResolutionOptions = {}
): PersistenceEnvironmentInfo {
  const { primaryWritablePath } = resolveHceEnvPaths(options);
  const resolvedPrimary = path.resolve(primaryWritablePath);
  const resolvedTmp = path.resolve(os.tmpdir());
  const isInsideTmp =
    resolvedPrimary === resolvedTmp || resolvedPrimary.startsWith(resolvedTmp + path.sep);
  const isCloudRunContainer = Boolean(
    process.env.K_SERVICE || process.env.CLOUD_RUN_JOB || process.env.K_REVISION
  );
  const hasDesktopUserData = Boolean(options.userDataDir && options.userDataDir.trim());

  let writable = true;
  try {
    const dir = path.dirname(resolvedPrimary);
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.existsSync(resolvedPrimary)) {
      fs.accessSync(resolvedPrimary, fs.constants.W_OK);
    }
  } catch {
    writable = false;
  }

  if (!writable) {
    return {
      persistenceMode: 'read-only',
      persistentAcrossRestarts: false,
      envPath: resolvedPrimary,
      summary: 'Read-only filesystem detected; runtime changes cannot be written to .env.',
      warning:
        'Configure AI provider credentials as environment variables or secrets in your hosting platform so they remain available across restarts.',
    };
  }

  if (hasDesktopUserData && !isInsideTmp) {
    return {
      persistenceMode: 'desktop-userdata',
      persistentAcrossRestarts: true,
      envPath: resolvedPrimary,
      summary:
        'Credentials are stored server-side in your persistent desktop user-data .env file (0600 permissions) and survive refreshes and restarts.',
    };
  }

  if (isCloudRunContainer || isInsideTmp) {
    return {
      persistenceMode: 'ephemeral-container',
      persistentAcrossRestarts: false,
      envPath: resolvedPrimary,
      summary:
        'Running in a cloud/container runtime: saved .env credentials persist across page refreshes on this running instance, but container redeploys or instance recycles reset local container files.',
      warning:
        'For permanent persistence across cloud container restarts or redeploys, configure GEMINI_API_KEY, GROQ_API_KEY, and OPENROUTER_API_KEY in your deployment environment secrets (or run HCE locally/desktop).',
    };
  }

  return {
    persistenceMode: 'local-dotenv',
    persistentAcrossRestarts: true,
    envPath: resolvedPrimary,
    summary:
      'Credentials are stored server-side in your local .env file (0600 permissions, git-ignored) and persist across refreshes, reopens, and backend restarts.',
  };
}

export function getGeminiConfigStatus(options: EnvResolutionOptions = {}): GeminiConfigStatus {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;
  const fieldState = getFieldSource('GEMINI_API_KEY');

  return {
    configured: fieldState.configured,
    envVar: 'GEMINI_API_KEY',
    source: fieldState.source,
    envPath: existingEnvPath,
  };
}

export function getAiProviderConfigStatus(
  providerId: AiProviderId,
  options: EnvResolutionOptions = {}
): AiProviderConfigStatus {
  const def = getAiProviderDefinition(providerId);
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;

  const fields: AiCredentialFieldStatus[] = def.fields.map((field) => {
    const st = getFieldSource(field.envVar);
    return {
      envVar: field.envVar,
      fieldKey: field.fieldKey,
      label: field.label,
      configured: st.configured,
      source: st.source,
    };
  });

  const configuredCount = fields.filter((f) => f.configured).length;
  const configured = configuredCount === fields.length;
  const partiallyConfigured = configuredCount > 0 && configuredCount < fields.length;

  const activeSources = new Set(fields.filter((f) => f.configured).map((f) => f.source));
  let source: AiProviderConfigStatus['source'] = 'none';
  if (activeSources.size === 1) {
    source = Array.from(activeSources)[0] as 'environment' | 'dotenv';
  } else if (activeSources.size > 1) {
    source = 'mixed';
  }

  return {
    providerId: def.id,
    name: def.name,
    description: def.description,
    configured,
    partiallyConfigured,
    source,
    envPath: existingEnvPath,
    fields,
  };
}

export function getAllAiProviderConfigStatus(
  options: EnvResolutionOptions = {}
): AllAiProvidersConfigResponse {
  return {
    providers: {
      gemini: getAiProviderConfigStatus('gemini', options),
      groq: getAiProviderConfigStatus('groq', options),
      openrouter: getAiProviderConfigStatus('openrouter', options),
    },
    persistence: getPersistenceEnvironmentInfo(options),
  };
}

export function validateCredentialValue(
  envVar: AiCredentialEnvVar,
  rawValue: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  const friendlyLabel =
    envVar === 'GROQ_API_KEY'
      ? 'Groq API key'
      : envVar === 'OPENROUTER_API_KEY'
        ? 'OpenRouter API key'
        : 'API key';

  if (typeof rawValue !== 'string') {
    return { ok: false, error: `${friendlyLabel} must be a string.` };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, error: `${friendlyLabel} cannot be empty.` };
  }
  if (isPlaceholderOrEmptyApiKey(trimmed)) {
    return {
      ok: false,
      error: `Please enter a real ${friendlyLabel} rather than a placeholder value.`,
    };
  }
  if (/[\s\0\r\n"'`\\]/.test(trimmed)) {
    return {
      ok: false,
      error: `${friendlyLabel} contains invalid whitespace, quotes, or control characters.`,
    };
  }
  if (trimmed.length < 16 || trimmed.length > 256) {
    return {
      ok: false,
      error: `${friendlyLabel} length looks invalid (expected 16–256 characters).`,
    };
  }
  return { ok: true, value: trimmed };
}

export function validateSubmittedGeminiApiKey(
  rawKey: unknown
): { ok: true; key: string } | { ok: false; error: string } {
  const res = validateCredentialValue('GEMINI_API_KEY', rawKey);
  if (!res.ok) return res;
  return { ok: true, key: res.value };
}

function upsertEnvVarText(existingText: string, key: string, value: string | null): string {
  const eol = existingText.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingText ? existingText.split(/\r?\n/) : [];
  const nextLines: string[] = [];
  let replaced = false;

  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match && match[1] === key) {
      if (value !== null && !replaced) {
        nextLines.push(`${key}=${JSON.stringify(value)}`);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }

  if (value !== null && !replaced) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== '') {
      nextLines.push(`${key}=${JSON.stringify(value)}`);
    } else if (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
      nextLines[nextLines.length - 1] = `${key}=${JSON.stringify(value)}`;
    } else {
      nextLines.push(`${key}=${JSON.stringify(value)}`);
    }
  }

  const trimmedEnd = nextLines.join(eol).replace(/(?:\r?\n)+$/, '');
  return trimmedEnd ? `${trimmedEnd}${eol}` : '';
}

function writeEnvEntriesToPrimaryFile(
  updates: Array<{ envVar: AiCredentialEnvVar; value: string }>,
  options: EnvResolutionOptions = {}
): void {
  const { primaryWritablePath } = resolveHceEnvPaths(options);
  fs.mkdirSync(path.dirname(primaryWritablePath), { recursive: true });

  let currentText = '';
  try {
    if (fs.existsSync(primaryWritablePath)) {
      currentText = fs.readFileSync(primaryWritablePath, 'utf8');
    }
  } catch {
    currentText = '';
  }

  let updatedText = currentText;
  for (const item of updates) {
    updatedText = upsertEnvVarText(updatedText, item.envVar, item.value);
  }

  fs.writeFileSync(primaryWritablePath, updatedText, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(primaryWritablePath, 0o600);
    } catch {
      // ignore chmod errors on filesystems without POSIX permissions
    }
  }

  const dotenvKeys = getEnvSourceMap();
  for (const item of updates) {
    process.env[item.envVar] = item.value;
    dotenvKeys.add(item.envVar);
  }
}

export function saveAiProviderCredentials(
  providerId: AiProviderId,
  payload: Record<string, unknown>,
  options: EnvResolutionOptions = {}
): AiProviderConfigStatus {
  const def = getAiProviderDefinition(providerId);
  const updates: Array<{ envVar: AiCredentialEnvVar; value: string }> = [];

  for (const field of def.fields) {
    // Accept lookup by exact envVar name OR normalized fieldKey (e.g. apiKey, apiToken, accountId)
    const rawCandidate =
      payload[field.envVar] !== undefined ? payload[field.envVar] : payload[field.fieldKey];

    // Never overwrite existing credentials with empty/omitted values
    if (rawCandidate === undefined || rawCandidate === null) {
      continue;
    }
    if (typeof rawCandidate === 'string' && rawCandidate.trim() === '') {
      // If user explicitly entered spaces only when no key was submitted for another field, skip empty unless it's the only field
      continue;
    }

    const checked = validateCredentialValue(field.envVar, rawCandidate);
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    updates.push({ envVar: field.envVar, value: checked.value });
  }

  if (updates.length === 0) {
    throw new Error(
      `Enter a valid ${def.fields.map((f) => f.label).join(' or ')} to save. Existing saved values are preserved when left blank.`
    );
  }

  writeEnvEntriesToPrimaryFile(updates, options);
  return getAiProviderConfigStatus(providerId, options);
}

export function clearAiProviderCredentials(
  providerId: AiProviderId,
  options: EnvResolutionOptions = {}
): AiProviderConfigStatus {
  const def = getAiProviderDefinition(providerId);
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const targets = new Set([primaryWritablePath, ...candidates]);

  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      let nextText = fs.readFileSync(target, 'utf8');
      for (const field of def.fields) {
        nextText = upsertEnvVarText(nextText, field.envVar, null);
      }
      fs.writeFileSync(target, nextText, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // best effort cleanup
    }
  }

  const dotenvKeys = getEnvSourceMap();
  for (const field of def.fields) {
    delete process.env[field.envVar];
    dotenvKeys.delete(field.envVar);
  }

  return getAiProviderConfigStatus(providerId, options);
}

export function saveGeminiApiKeyToEnv(
  rawKey: unknown,
  options: EnvResolutionOptions = {}
): GeminiConfigStatus {
  const checked = validateSubmittedGeminiApiKey(rawKey);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  writeEnvEntriesToPrimaryFile([{ envVar: 'GEMINI_API_KEY', value: checked.key }], options);
  return getGeminiConfigStatus(options);
}

export function clearGeminiApiKeyFromEnv(options: EnvResolutionOptions = {}): GeminiConfigStatus {
  clearAiProviderCredentials('gemini', options);
  return getGeminiConfigStatus(options);
}

export function redactProviderSecrets(text: string): string {
  if (!text) return '';
  let sanitized = text;
  for (const envVar of AI_CREDENTIAL_ENV_VARS) {
    const val = process.env[envVar]?.trim();
    if (val && val.length >= 6) {
      sanitized = sanitized.split(val).join(`[REDACTED:${envVar}]`);
    }
  }
  return sanitized;
}
