import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';

const execFileAsync = promisify(execFile);

export function getChromeCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env
): string[] {
  const explicit = env.CHROME_PATH?.trim() || '';
  if (platform === 'win32') {
    const programFiles = env.ProgramFiles || env.ProgramW6432 || 'C:\\Program Files';
    const programFilesX86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || '';
    return [
      explicit,
      localAppData ? path.win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
      path.win32.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      localAppData ? path.win32.join(localAppData, 'Chromium', 'Application', 'chrome.exe') : '',
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    return [
      explicit,
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ].filter(Boolean);
  }
  return [
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
    explicit,
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/microsoft-edge',
  ].filter(Boolean);
}

export interface SnapshotSession {
  id: string;
  token: string;
  files: Map<string, string>;
  createdAt: number;
}

const activeSnapshots = new Map<string, SnapshotSession>();

export function registerSnapshotSession(filesMap: Map<string, string>): { id: string; token: string } {
  // Prune snapshots older than 10 minutes
  const cutoff = Date.now() - 10 * 60 * 1000;
  for (const [key, sess] of activeSnapshots.entries()) {
    if (sess.createdAt < cutoff) {
      activeSnapshots.delete(key);
    }
  }
  const id = crypto.randomBytes(12).toString('hex');
  const token = crypto.randomBytes(16).toString('hex');
  activeSnapshots.set(id, {
    id,
    token,
    files: new Map(filesMap),
    createdAt: Date.now(),
  });
  return { id, token };
}

export function verifySnapshotToken(snapId: string, candidateToken: string | undefined | null): boolean {
  const sess = activeSnapshots.get(snapId);
  if (!sess || typeof candidateToken !== 'string' || !candidateToken) return false;
  const a = Buffer.from(sess.token, 'utf8');
  const b = Buffer.from(candidateToken.trim(), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function getSnapshotFile(snapId: string, relPath: string): string | undefined {
  const sess = activeSnapshots.get(snapId);
  if (!sess) return undefined;
  const checked = validateWorkspaceRelativePath(relPath, { allowEmpty: true, allowDotDir: true });
  if (!checked.ok) return undefined;
  const clean = checked.path || 'index.html';
  return (
    sess.files.get(clean) ??
    sess.files.get(`public/${clean}`) ??
    sess.files.get('index.html') ??
    sess.files.get('public/index.html')
  );
}

async function findHeadlessBrowserBinary(): Promise<string | null> {
  for (const candidate of getChromeCandidates()) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // check next candidate
    }
  }
  return null;
}

export interface UiSnapshotResult {
  captured: boolean;
  entryPath: string;
  width: number;
  height: number;
  pngBase64?: string;
  layoutAudit: {
    hasTitle: boolean;
    hasLangAttr: boolean;
    hasViewportMeta: boolean;
    hasMainHeading: boolean;
    scriptErrorsRisk: string[];
  };
  error?: string;
}

export function auditHtmlAccessibilityAndLayout(htmlContent: string): UiSnapshotResult['layoutAudit'] {
  const scriptErrorsRisk: string[] = [];
  const hasTitle = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(htmlContent);
  const hasLangAttr = /<html\b[^>]*\blang=/i.test(htmlContent);
  const hasViewportMeta = /<meta\b[^>]*name=["']viewport["']/i.test(htmlContent);
  const hasMainHeading = /<h1\b[^>]*>/i.test(htmlContent);

  if (!hasTitle) scriptErrorsRisk.push('Missing <title> tag in HTML document.');
  if (!hasViewportMeta) scriptErrorsRisk.push('Missing responsive <meta name="viewport"> tag.');
  if (/<img\b(?![^>]*\balt=)[^>]*>/i.test(htmlContent)) {
    scriptErrorsRisk.push('Image element found without descriptive alt attribute.');
  }

  return {
    hasTitle,
    hasLangAttr,
    hasViewportMeta,
    hasMainHeading,
    scriptErrorsRisk,
  };
}

export async function captureUiScreenshot(params: {
  filesMap: Map<string, string>;
  entryPath?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  serverPort: number;
}): Promise<UiSnapshotResult> {
  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));

  const candidateEntries = [
    params.entryPath?.replace(/^\/+/, ''),
    'index.html',
    'public/index.html',
    'web/index.html',
    'src/index.html',
  ].filter((x): x is string => Boolean(x));

  let resolvedEntry = '';
  for (const cand of candidateEntries) {
    if (params.filesMap.has(cand)) {
      resolvedEntry = cand;
      break;
    }
  }
  if (!resolvedEntry) {
    for (const key of params.filesMap.keys()) {
      if (key.toLowerCase().endsWith('.html')) {
        resolvedEntry = key;
        break;
      }
    }
  }

  if (!resolvedEntry) {
    return {
      captured: false,
      entryPath: params.entryPath || 'index.html',
      width,
      height,
      layoutAudit: {
        hasTitle: false,
        hasLangAttr: false,
        hasViewportMeta: false,
        hasMainHeading: false,
        scriptErrorsRisk: ['No HTML entry file found in workspace to render UI snapshot.'],
      },
      error: 'No HTML entry file found in workspace for browser rendering.',
    };
  }

  const htmlText = params.filesMap.get(resolvedEntry) ?? '';
  const layoutAudit = auditHtmlAccessibilityAndLayout(htmlText);

  const browserBin = await findHeadlessBrowserBinary();
  if (!browserBin) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: 'Headless Chromium binary not available on host.',
    };
  }

  const checkedEntry = validateWorkspaceRelativePath(resolvedEntry);
  if (!checkedEntry.ok) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: checkedEntry.error,
    };
  }

  const { id: snapId, token: snapToken } = registerSnapshotSession(params.filesMap);
  const outPng = path.join(os.tmpdir(), `hce-snap-${snapId}.png`);
  const encodedEntry = checkedEntry.path.split('/').map(encodeURIComponent).join('/');
  const targetUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snapId}/${encodedEntry}?st=${encodeURIComponent(snapToken)}`;

  try {
    await execFileAsync(
      browserBin,
      [
        '--headless',
        '--no-sandbox',
        '--disable-gpu',
        '--virtual-time-budget=2500',
        `--window-size=${width},${height}`,
        `--screenshot=${outPng}`,
        targetUrl,
      ],
      {
        timeout: 15000,
        env: buildSanitizedChildEnv(os.tmpdir()),
      }
    );
    const pngBuffer = await fs.readFile(outPng);
    return {
      captured: true,
      entryPath: resolvedEntry,
      width,
      height,
      pngBase64: pngBuffer.toString('base64'),
      layoutAudit,
    };
  } catch (err) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: err instanceof Error ? err.message : 'Failed to capture headless browser screenshot.',
    };
  } finally {
    activeSnapshots.delete(snapId);
    await fs.rm(outPng, { force: true }).catch(() => undefined);
  }
}
