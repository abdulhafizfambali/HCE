import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const SESSION_SECRET_KEY =
  (process.env.HCE_SESSION_SECRET && process.env.HCE_SESSION_SECRET.trim()) ||
  crypto.randomBytes(32).toString('hex');

const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

export interface HceSessionPayload {
  typ: 'session';
  sid: string;
  iat: number;
  exp: number;
}

export interface HceScopedTokenPayload {
  typ: 'preview' | 'download' | 'oauth_state' | 'screenshot';
  sid: string;
  previewId?: string;
  buildId?: string;
  shotId?: string;
  filename?: string;
  nonce?: string;
  iat: number;
  exp: number;
}

export interface AuthenticatedRequest extends Request {
  hceSession?: HceSessionPayload;
}

function toBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function signEncodedPayload(encodedPayload: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET_KEY).update(encodedPayload).digest('base64url');
}

function constantTimeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function createSessionId(): string {
  return crypto.randomBytes(16).toString('hex');
}

export function signHceToken<T extends { iat: number; exp: number }>(payload: T): string {
  const encoded = toBase64Url(JSON.stringify(payload));
  const sig = signEncodedPayload(encoded);
  return `${encoded}.${sig}`;
}

export function verifySignedHceToken<T extends { iat?: number; exp?: number }>(
  token: string | undefined | null
): T | null {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf('.');
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return null;

  const encoded = trimmed.slice(0, dotIdx);
  const sig = trimmed.slice(dotIdx + 1);
  if (!encoded || !sig || sig.includes('.')) return null;

  const expectedSig = signEncodedPayload(encoded);
  if (!constantTimeEqualString(sig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function issueSessionToken(sid = createSessionId(), ttlMs = DEFAULT_SESSION_TTL_MS): {
  token: string;
  sid: string;
  expiresAt: number;
} {
  const now = Date.now();
  const expiresAt = now + ttlMs;
  const payload: HceSessionPayload = {
    typ: 'session',
    sid,
    iat: now,
    exp: expiresAt,
  };
  return { token: signHceToken(payload), sid, expiresAt };
}

export function verifySessionToken(token: string | undefined | null): HceSessionPayload | null {
  const parsed = verifySignedHceToken<HceSessionPayload>(token);
  if (!parsed || parsed.typ !== 'session' || typeof parsed.sid !== 'string' || !parsed.sid) {
    return null;
  }
  return parsed;
}

export function issueScopedToken(
  params: Omit<HceScopedTokenPayload, 'iat' | 'exp'>,
  ttlMs = DEFAULT_SESSION_TTL_MS
): string {
  const now = Date.now();
  return signHceToken<HceScopedTokenPayload>({
    ...params,
    iat: now,
    exp: now + ttlMs,
  });
}

export function verifyScopedToken(
  token: string | undefined | null,
  expectedType: HceScopedTokenPayload['typ']
): HceScopedTokenPayload | null {
  const parsed = verifySignedHceToken<HceScopedTokenPayload>(token);
  if (!parsed || parsed.typ !== expectedType || typeof parsed.sid !== 'string' || !parsed.sid) {
    return null;
  }
  return parsed;
}

export function verifyOptionalAccessCode(candidate: unknown): boolean {
  const configured = process.env.HCE_ACCESS_CODE;
  if (!configured || !configured.trim()) return true;
  if (typeof candidate !== 'string') return false;
  return constantTimeEqualString(candidate.trim(), configured.trim());
}

export function isAccessCodeRequired(): boolean {
  return Boolean(process.env.HCE_ACCESS_CODE && process.env.HCE_ACCESS_CODE.trim());
}

export function extractBearerToken(req: Request): string {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return '';
  if (!header.startsWith('Bearer ')) return '';
  return header.slice(7).trim();
}

export function getExpectedRequestHost(req: Request): string {
  const forwarded = req.headers['x-forwarded-host'];
  const rawHost =
    (Array.isArray(forwarded) ? forwarded[0] : forwarded) || req.get('host') || '';
  return rawHost.split(',')[0].trim().toLowerCase();
}

export function isSameOriginOrNonBrowser(req: Request): boolean {
  const expectedHost = getExpectedRequestHost(req);
  const originHeader = req.headers.origin;

  if (typeof originHeader === 'string' && originHeader.trim()) {
    try {
      const originUrl = new URL(originHeader.trim());
      return Boolean(expectedHost) && originUrl.host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  const refererHeader = req.headers.referer;
  if (typeof refererHeader === 'string' && refererHeader.trim()) {
    try {
      const refUrl = new URL(refererHeader.trim());
      return Boolean(expectedHost) && refUrl.host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }

  return true;
}

export function enforceSameOriginMutation(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }
  if (!isSameOriginOrNonBrowser(req)) {
    res.status(403).json({ error: 'Cross-origin mutation request rejected.' });
    return;
  }
  next();
}

export function requireApiSession(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const bearer = extractBearerToken(req);
  const verified = verifySessionToken(bearer);
  if (!verified) {
    res.status(401).json({
      error: 'Authentication required. Missing or expired HCE session token.',
    });
    return;
  }
  req.hceSession = verified;
  next();
}

interface RateBucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  windowMs: number;
  max: number;
  keyPrefix: string;
}) {
  const buckets = new Map<string, RateBucket>();
  let lastCleanup = Date.now();

  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (now - lastCleanup > Math.max(options.windowMs, 30_000) || buckets.size > 5000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
      lastCleanup = now;
    }

    const identity = req.hceSession?.sid || req.ip || req.socket.remoteAddress || 'anon';
    const key = `${options.keyPrefix}:${identity}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      res.setHeader('X-RateLimit-Limit', String(options.max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.max - 1)));
      next();
      return;
    }

    if (existing.count >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.setHeader('X-RateLimit-Limit', String(options.max));
      res.setHeader('X-RateLimit-Remaining', '0');
      res.status(429).json({
        error: `Rate limit exceeded. Please wait ${retryAfterSec}s before retrying.`,
      });
      return;
    }

    existing.count += 1;
    res.setHeader('X-RateLimit-Limit', String(options.max));
    res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.max - existing.count)));
    next();
  };
}

export function validateWorkspaceRelativePath(
  rawPath: unknown,
  options: { allowEmpty?: boolean; allowDotDir?: boolean } = {}
): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Path must be a string.' };
  }
  if (/[\0\r\n]/.test(rawPath)) {
    return { ok: false, error: 'Path contains invalid control characters.' };
  }

  let normalized = rawPath.trim().replace(/\\/g, '/');
  if (normalized === '.' && options.allowDotDir) {
    normalized = '';
  }
  normalized = normalized.replace(/^\/+|\/+$/g, '');

  if (!normalized) {
    if (options.allowEmpty) return { ok: true, path: '' };
    return { ok: false, error: 'Path cannot be empty.' };
  }

  if (normalized.length > 512) {
    return { ok: false, error: 'Path exceeds maximum length (512 characters).' };
  }

  if (rawPath.trim().startsWith('/') || rawPath.trim().startsWith('\\') || /^[A-Za-z]:/.test(normalized)) {
    return { ok: false, error: `Absolute paths are not allowed: ${rawPath}` };
  }

  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      return { ok: false, error: `Invalid or unsafe path segment in "${rawPath}".` };
    }
  }

  return { ok: true, path: segments.join('/') };
}

export interface SanitizedChildEnvOptions {
  platform?: NodeJS.Platform;
  parentEnv?: NodeJS.ProcessEnv;
  prependedPathEntries?: string[];
  allowPythonUserSite?: boolean;
  preserveHostHome?: boolean;
  interactiveUserShell?: boolean;
}

const SENSITIVE_ENV_EXACT_KEYS = new Set([
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_GENAI_API_KEY',
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'GROQ_API_KEY',
  'OPENROUTER_API_KEY',
  'HCE_SESSION_SECRET',
  'HCE_ACCESS_CODE',
  'GITHUB_CLIENT_SECRET',
  'GITHUB_OAUTH_CLIENT_SECRET',
  'GOOGLE_CLIENT_SECRET',
  'OAUTH_CLIENT_SECRET',
  'NETLIFY_AUTH_TOKEN',
  'VERCEL_TOKEN',
  'RENDER_API_KEY',
  'OPENAI_API_KEY',
  'ANTHROPIC_API_KEY',
]);

function isSensitiveEnvKey(key: string): boolean {
  const upper = key.trim().toUpperCase();
  if (SENSITIVE_ENV_EXACT_KEYS.has(upper)) return true;
  if (
    upper.startsWith('HCE_') &&
    (upper.includes('SECRET') || upper.includes('TOKEN') || upper.includes('KEY') || upper.includes('CODE'))
  ) {
    return true;
  }
  return false;
}

export function stripSensitiveEnvVars(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const cleaned: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (isSensitiveEnvKey(k)) continue;
    cleaned[k] = v;
  }
  return cleaned;
}

function getEnvCaseInsensitive(env: NodeJS.ProcessEnv, targetKey: string): string | undefined {
  if (env[targetKey] !== undefined) return env[targetKey];
  const lowerTarget = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lowerTarget && v !== undefined) {
      return v;
    }
  }
  return undefined;
}

const WINDOWS_SAFE_SYSTEM_VARS = [
  'SystemRoot',
  'WINDIR',
  'SystemDrive',
  'ComSpec',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'CommonProgramFiles',
  'CommonProgramFiles(x86)',
  'ProgramData',
  'LOCALAPPDATA',
  'APPDATA',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
] as const;

export function buildSanitizedChildEnv(
  sandboxRoot: string,
  extraAllowedEnv: Record<string, string> = {},
  options: SanitizedChildEnvOptions = {}
): NodeJS.ProcessEnv {
  const platform = options.platform ?? process.platform;
  const parentEnv = stripSensitiveEnvVars(options.parentEnv ?? process.env);
  const prepended = (options.prependedPathEntries ?? []).filter(
    (entry) => Boolean(entry && !/[\0\r\n"']/.test(entry))
  );

  if (platform === 'win32') {
    const rawPath = getEnvCaseInsensitive(parentEnv, 'PATH') ?? '';
    const systemRoot = getEnvCaseInsensitive(parentEnv, 'SystemRoot') || 'C:\\Windows';
    const system32 = `${systemRoot.replace(/[\\/]+$/, '')}\\System32`;

    const existingParts = rawPath
      .split(';')
      .map((p) => p.trim().replace(/^"(.*)"$/, '$1'))
      .filter((p) => {
        if (!p || /[\0\r\n;"']/.test(p)) return false;
        return /^[A-Za-z]:[\\/]/.test(p);
      });

    const dedupedPath: string[] = [];
    const seen = new Set<string>();
    const addPath = (entry: string) => {
      const cleaned = entry.trim();
      if (!cleaned) return;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        dedupedPath.push(cleaned);
      }
    };

    for (const p of prepended) addPath(p);
    for (const p of existingParts) addPath(p);
    addPath(system32);
    addPath(systemRoot);

    const baseWinEnv: NodeJS.ProcessEnv = options.interactiveUserShell
      ? { ...parentEnv }
      : {};

    const hostUserProfile = getEnvCaseInsensitive(parentEnv, 'USERPROFILE');
    const winEnv: NodeJS.ProcessEnv = {
      ...baseWinEnv,
      PATH: dedupedPath.join(';'),
      PATHEXT:
        getEnvCaseInsensitive(parentEnv, 'PATHEXT') ||
        '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC',
      HOME:
        options.preserveHostHome && (getEnvCaseInsensitive(parentEnv, 'HOME') || hostUserProfile)
          ? getEnvCaseInsensitive(parentEnv, 'HOME') || hostUserProfile!
          : sandboxRoot,
      TMPDIR: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, 'TEMP') || sandboxRoot : sandboxRoot,
      TEMP: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, 'TEMP') || sandboxRoot : sandboxRoot,
      TMP: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, 'TMP') || sandboxRoot : sandboxRoot,
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      PYTHONDONTWRITEBYTECODE: '1',
      PYTHONNOUSERSITE: options.allowPythonUserSite ? '0' : '1',
      PYTHONIOENCODING: 'utf-8',
      NODE_OPTIONS: '',
      TERM_PROGRAM: 'HafizCodeEditor',
      TERM_PROGRAM_VERSION: '1.0',
      ...(options.interactiveUserShell
        ? {}
        : {
            GIT_TERMINAL_PROMPT: '0',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_CONFIG_GLOBAL: 'NUL',
          }),
    };

    for (const sysVar of WINDOWS_SAFE_SYSTEM_VARS) {
      const val = getEnvCaseInsensitive(parentEnv, sysVar);
      if (val !== undefined && val !== '') {
        winEnv[sysVar] = val;
      }
    }
    if (!winEnv.SystemRoot) winEnv.SystemRoot = systemRoot;
    if (!winEnv.ComSpec) winEnv.ComSpec = `${system32}\\cmd.exe`;

    return {
      ...winEnv,
      ...extraAllowedEnv,
    };
  }

  const rawPosixPath = parentEnv.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  const safePathEntries = rawPosixPath
    .split(':')
    .map((p) => p.trim())
    .filter((p) => Boolean(p && p.startsWith('/') && !/[\0\r\n"':]/.test(p) && !p.includes('..')));

  const combinedPosix: string[] = [];
  const seenPosix = new Set<string>();
  for (const p of [
    ...prepended,
    ...(safePathEntries.length > 0 ? safePathEntries : ['/usr/local/bin', '/usr/bin', '/bin']),
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]) {
    if (p && !seenPosix.has(p)) {
      seenPosix.add(p);
      combinedPosix.push(p);
    }
  }

  const basePosixEnv: NodeJS.ProcessEnv = options.interactiveUserShell
    ? { ...parentEnv }
    : {};

  return {
    ...basePosixEnv,
    PATH: combinedPosix.join(':'),
    HOME: options.preserveHostHome && parentEnv.HOME ? parentEnv.HOME : sandboxRoot,
    TMPDIR: options.interactiveUserShell && parentEnv.TMPDIR ? parentEnv.TMPDIR : sandboxRoot,
    TEMP: options.interactiveUserShell && parentEnv.TEMP ? parentEnv.TEMP : sandboxRoot,
    TMP: options.interactiveUserShell && parentEnv.TMP ? parentEnv.TMP : sandboxRoot,
    LANG: parentEnv.LANG || 'C.UTF-8',
    LC_ALL: parentEnv.LC_ALL || 'C.UTF-8',
    TERM: options.interactiveUserShell ? parentEnv.TERM || 'xterm-256color' : 'xterm-256color',
    COLORTERM: 'truecolor',
    TERM_PROGRAM: 'HafizCodeEditor',
    TERM_PROGRAM_VERSION: '1.0',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: options.allowPythonUserSite ? '0' : '1',
    PYTHONIOENCODING: 'utf-8',
    NODE_OPTIONS: '',
    ...(options.interactiveUserShell
      ? {}
      : {
          GIT_TERMINAL_PROMPT: '0',
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_CONFIG_GLOBAL: '/dev/null',
        }),
    ...extraAllowedEnv,
  };
}

