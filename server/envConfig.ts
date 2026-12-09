import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface EnvResolutionOptions {
  appRootDir?: string;
  userDataDir?: string;
  cwd?: string;
}

export interface LoadedHceEnvResult {
  loadedFiles: string[];
  primaryEnvPath: string;
  geminiConfigured: boolean;
  geminiSource: 'environment' | 'dotenv' | 'none';
}

export interface GeminiConfigStatus {
  configured: boolean;
  envVar: 'GEMINI_API_KEY';
  source: 'environment' | 'dotenv' | 'none';
  envPath: string;
}

const PLACEHOLDER_KEYS = new Set([
  'MY_GEMINI_API_KEY',
  'YOUR_GEMINI_API_KEY',
  'YOUR_API_KEY',
  'GEMINI_API_KEY',
  'REPLACE_WITH_YOUR_KEY',
  'REPLACE_ME',
]);

export function isPlaceholderOrEmptyApiKey(value: unknown): boolean {
  if (typeof value !== 'string') return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_KEYS.has(trimmed.toUpperCase())) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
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
        const currentIsEmptyOrPlaceholder =
          k === 'GEMINI_API_KEY'
            ? isPlaceholderOrEmptyApiKey(current)
            : current === undefined || current === '';
        const incomingIsValid =
          k === 'GEMINI_API_KEY' ? !isPlaceholderOrEmptyApiKey(v) : v !== '';

        if (currentIsEmptyOrPlaceholder && incomingIsValid) {
          process.env[k] = v;
          dotenvKeys.add(k);
        }
      }
    } catch {
      // Ignore unreadable candidate .env files
    }
  }

  const status = getGeminiConfigStatus(options);
  return {
    loadedFiles,
    primaryEnvPath: primaryWritablePath,
    geminiConfigured: status.configured,
    geminiSource: status.source,
  };
}

export function getGeminiConfigStatus(options: EnvResolutionOptions = {}): GeminiConfigStatus {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;
  const configured = !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY);
  const dotenvKeys = getEnvSourceMap();

  let source: GeminiConfigStatus['source'] = 'none';
  if (configured) {
    source = dotenvKeys.has('GEMINI_API_KEY') ? 'dotenv' : 'environment';
  }

  return {
    configured,
    envVar: 'GEMINI_API_KEY',
    source,
    envPath: existingEnvPath,
  };
}

export function validateSubmittedGeminiApiKey(
  rawKey: unknown
): { ok: true; key: string } | { ok: false; error: string } {
  if (typeof rawKey !== 'string') {
    return { ok: false, error: 'API key must be a string.' };
  }
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { ok: false, error: 'API key cannot be empty.' };
  }
  if (isPlaceholderOrEmptyApiKey(trimmed)) {
    return {
      ok: false,
      error: 'Please enter a real Gemini API key rather than a placeholder value.',
    };
  }
  if (/[\s\0\r\n"'`\\]/.test(trimmed)) {
    return {
      ok: false,
      error: 'API key contains invalid whitespace, quotes, or control characters.',
    };
  }
  if (trimmed.length < 16 || trimmed.length > 256) {
    return {
      ok: false,
      error: 'API key length looks invalid (expected 16–256 characters).',
    };
  }
  return { ok: true, key: trimmed };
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

export function saveGeminiApiKeyToEnv(
  rawKey: unknown,
  options: EnvResolutionOptions = {}
): GeminiConfigStatus {
  const checked = validateSubmittedGeminiApiKey(rawKey);
  if (!checked.ok) {
    throw new Error(checked.error);
  }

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

  const updatedText = upsertEnvVarText(currentText, 'GEMINI_API_KEY', checked.key);
  fs.writeFileSync(primaryWritablePath, updatedText, { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    try {
      fs.chmodSync(primaryWritablePath, 0o600);
    } catch {
      // ignore chmod errors on filesystems without POSIX permissions
    }
  }

  process.env.GEMINI_API_KEY = checked.key;
  getEnvSourceMap().add('GEMINI_API_KEY');

  return getGeminiConfigStatus(options);
}

export function clearGeminiApiKeyFromEnv(options: EnvResolutionOptions = {}): GeminiConfigStatus {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const targets = new Set([primaryWritablePath, ...candidates]);

  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      const existing = fs.readFileSync(target, 'utf8');
      const nextText = upsertEnvVarText(existing, 'GEMINI_API_KEY', null);
      fs.writeFileSync(target, nextText, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // best effort cleanup
    }
  }

  delete process.env.GEMINI_API_KEY;
  getEnvSourceMap().delete('GEMINI_API_KEY');
  return getGeminiConfigStatus(options);
}
