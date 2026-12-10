import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { GoogleGenAI, Part } from '@google/genai';
import { generateWithModelFallback } from './geminiFailover.ts';
import {
  buildSanitizedChildEnv,
  issueScopedToken,
  validateWorkspaceRelativePath,
} from './security.ts';

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(import.meta.url);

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

export async function findHeadlessBrowserBinary(): Promise<string | null> {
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

interface PlaywrightBrowserLike {
  newContext: (options?: Record<string, unknown>) => Promise<PlaywrightContextLike>;
  close: () => Promise<void>;
}

interface PlaywrightContextLike {
  newPage: () => Promise<PlaywrightPageLike>;
  close: () => Promise<void>;
}

interface PlaywrightPageLike {
  on: (event: string, listener: (...args: unknown[]) => void) => void;
  goto: (url: string, options?: Record<string, unknown>) => Promise<unknown>;
  waitForSelector: (selector: string, options?: Record<string, unknown>) => Promise<unknown>;
  waitForTimeout: (ms: number) => Promise<void>;
  screenshot: (options?: Record<string, unknown>) => Promise<Buffer>;
  evaluate: <T, Arg = unknown>(fn: (arg: Arg) => T, arg?: Arg) => Promise<T>;
  close: () => Promise<void>;
}

interface PlaywrightCoreLike {
  chromium?: {
    launch: (options?: Record<string, unknown>) => Promise<PlaywrightBrowserLike>;
  };
}

let cachedPlaywrightCore: PlaywrightCoreLike | null | undefined;

async function loadPlaywrightCore(): Promise<PlaywrightCoreLike | null> {
  if (cachedPlaywrightCore !== undefined) return cachedPlaywrightCore;
  const candidates = [
    'playwright-core',
    'playwright',
    '/usr/local/share/bun-global/node_modules/playwright-core/index.js',
  ];
  for (const modPath of candidates) {
    try {
      const mod = nodeRequire(modPath) as PlaywrightCoreLike;
      if (mod?.chromium?.launch) {
        cachedPlaywrightCore = mod;
        return mod;
      }
    } catch {
      // try next location
    }
  }
  cachedPlaywrightCore = null;
  return null;
}

export interface LivePageAuditTelemetry {
  mode: 'playwright' | 'cli-fallback';
  documentTitle: string;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  scrollWidth: number;
  clientWidth: number;
  horizontalOverflowPx: number;
  hasHorizontalOverflow: boolean;
  overlappingElements: Array<{ a: string; b: string; overlapPx: number }>;
  clippedTextCount: number;
  brokenImages: string[];
  missingAltImages: number;
  emptySections: number;
}

export interface VisionInspectionResult {
  inspected: boolean;
  verdict: 'passed' | 'defects_found' | 'inspection_unavailable';
  summary: string;
  defects: string[];
  recommendedFixes: string[];
  modelUsed?: string;
}

export interface ScreenshotArtifact {
  shotId: string;
  ownerSid: string;
  url: string;
  targetUrl: string;
  label: string;
  viewportLabel: 'desktop' | 'tablet' | 'mobile' | 'custom';
  width: number;
  height: number;
  fullPage: boolean;
  entryPath: string;
  capturedAt: string;
  previousShotId?: string;
  telemetry: LivePageAuditTelemetry;
  visionInspection?: VisionInspectionResult;
  pngBuffer: Buffer;
}

export type SerializedScreenshotArtifact = Omit<ScreenshotArtifact, 'pngBuffer'>;

const activeScreenshots = new Map<string, ScreenshotArtifact>();
const MAX_STORED_SCREENSHOTS = 60;
const SCREENSHOT_TTL_MS = 30 * 60 * 1000;

export function serializeScreenshotArtifact(art: ScreenshotArtifact): SerializedScreenshotArtifact {
  const { pngBuffer: _omitted, ...meta } = art;
  return meta;
}

export function registerCapturedScreenshot(params: {
  ownerSid: string;
  targetUrl: string;
  label: string;
  viewportLabel: 'desktop' | 'tablet' | 'mobile' | 'custom';
  width: number;
  height: number;
  fullPage: boolean;
  entryPath: string;
  previousShotId?: string;
  telemetry: LivePageAuditTelemetry;
  pngBuffer: Buffer;
  visionInspection?: VisionInspectionResult;
}): ScreenshotArtifact {
  const cutoff = Date.now() - SCREENSHOT_TTL_MS;
  for (const [id, art] of activeScreenshots.entries()) {
    if (Date.parse(art.capturedAt) < cutoff) {
      activeScreenshots.delete(id);
    }
  }
  while (activeScreenshots.size >= MAX_STORED_SCREENSHOTS) {
    const oldest = activeScreenshots.keys().next().value;
    if (!oldest) break;
    activeScreenshots.delete(oldest);
  }

  const shotId = `shot-${crypto.randomBytes(8).toString('hex')}`;
  const token = issueScopedToken(
    {
      typ: 'screenshot',
      sid: params.ownerSid,
      shotId,
    },
    SCREENSHOT_TTL_MS
  );
  const url = `/api/agent/screenshots/${shotId}?token=${encodeURIComponent(token)}`;
  const artifact: ScreenshotArtifact = {
    shotId,
    ownerSid: params.ownerSid,
    url,
    targetUrl: params.targetUrl,
    label: params.label,
    viewportLabel: params.viewportLabel,
    width: params.width,
    height: params.height,
    fullPage: params.fullPage,
    entryPath: params.entryPath,
    capturedAt: new Date().toISOString(),
    previousShotId: params.previousShotId,
    telemetry: params.telemetry,
    visionInspection: params.visionInspection,
    pngBuffer: params.pngBuffer,
  };
  activeScreenshots.set(shotId, artifact);
  return artifact;
}

export function getCapturedScreenshot(shotId: string): ScreenshotArtifact | undefined {
  return activeScreenshots.get(shotId);
}

export function listSessionScreenshots(ownerSid: string): SerializedScreenshotArtifact[] {
  const out: SerializedScreenshotArtifact[] = [];
  for (const art of activeScreenshots.values()) {
    if (art.ownerSid === ownerSid) {
      out.push(serializeScreenshotArtifact(art));
    }
  }
  return out;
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

function buildEmptyTelemetry(mode: 'playwright' | 'cli-fallback'): LivePageAuditTelemetry {
  return {
    mode,
    documentTitle: '',
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    scrollWidth: 0,
    clientWidth: 0,
    horizontalOverflowPx: 0,
    hasHorizontalOverflow: false,
    overlappingElements: [],
    clippedTextCount: 0,
    brokenImages: [],
    missingAltImages: 0,
    emptySections: 0,
  };
}

async function collectLiveDomTelemetry(page: PlaywrightPageLike): Promise<
  Omit<LivePageAuditTelemetry, 'mode' | 'consoleErrors' | 'pageErrors' | 'failedRequests'>
> {
  const script = `(() => {
    var docEl = document.documentElement;
    var scrollWidth = Math.max(docEl ? docEl.scrollWidth : 0, document.body ? document.body.scrollWidth : 0);
    var clientWidth = (docEl && docEl.clientWidth) || window.innerWidth || 0;
    var horizontalOverflowPx = Math.max(0, scrollWidth - clientWidth);

    var brokenImages = [];
    var missingAltImages = 0;
    var imgs = Array.from(document.querySelectorAll('img'));
    for (var ii = 0; ii < imgs.length; ii++) {
      var img = imgs[ii];
      var style = window.getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (img.complete && img.naturalWidth === 0) {
        brokenImages.push(img.getAttribute('src') || '<img>');
      }
      if (!img.hasAttribute('alt') && img.getAttribute('aria-hidden') !== 'true') {
        missingAltImages++;
      }
    }

    var clippedTextCount = 0;
    var textEls = Array.from(document.querySelectorAll('h1,h2,h3,h4,p,span,a,button,label,div'));
    for (var ti = 0; ti < textEls.length; ti++) {
      var el = textEls[ti];
      var st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      if (
        (st.overflowX === 'hidden' || st.overflowX === 'clip') &&
        el.clientWidth > 0 &&
        el.scrollWidth > el.clientWidth + 6 &&
        el.childElementCount === 0 &&
        (el.textContent || '').trim().length > 0
      ) {
        clippedTextCount++;
      }
    }

    var emptySections = 0;
    var secs = Array.from(document.querySelectorAll('main,section,article'));
    for (var si = 0; si < secs.length; si++) {
      var sec = secs[si];
      var stSec = window.getComputedStyle(sec);
      if (stSec.display === 'none' || stSec.visibility === 'hidden') continue;
      var rectSec = sec.getBoundingClientRect();
      var hasMedia = sec.querySelector('img,svg,canvas,video,input,textarea,button,table') !== null;
      if (!hasMedia && !(sec.textContent || '').trim() && rectSec.height >= 0) {
        emptySections++;
      }
    }

    function describeEl(el) {
      var tag = el.tagName.toLowerCase();
      var id = el.id ? '#' + el.id : '';
      var cls =
        typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
          : '';
      return tag + id + cls;
    }

    var allCandidates = Array.from(
      document.querySelectorAll('h1,h2,h3,button,a,input,select,textarea,nav,header,section,[data-overlap-check]')
    );
    var candidates = [];
    for (var ci = 0; ci < allCandidates.length && candidates.length < 80; ci++) {
      var cand = allCandidates[ci];
      var stCand = window.getComputedStyle(cand);
      if (stCand.display === 'none' || stCand.visibility === 'hidden' || Number(stCand.opacity) === 0) {
        continue;
      }
      var rCand = cand.getBoundingClientRect();
      if (rCand.width > 8 && rCand.height > 8) {
        candidates.push(cand);
      }
    }

    var overlappingElements = [];
    for (var i = 0; i < candidates.length && overlappingElements.length < 8; i++) {
      var elA = candidates[i];
      var rA = elA.getBoundingClientRect();
      var stA = window.getComputedStyle(elA);
      for (var j = i + 1; j < candidates.length && overlappingElements.length < 8; j++) {
        var elB = candidates[j];
        if (elA.contains(elB) || elB.contains(elA)) continue;
        var stB = window.getComputedStyle(elB);
        if ((stA.position === 'fixed' || stB.position === 'fixed') && stA.position !== stB.position) {
          continue;
        }
        var rB = elB.getBoundingClientRect();
        var overlapX = Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left);
        var overlapY = Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top);
        if (overlapX > 8 && overlapY > 8) {
          overlappingElements.push({
            a: describeEl(elA),
            b: describeEl(elB),
            overlapPx: Math.round(overlapX * overlapY)
          });
        }
      }
    }

    return {
      documentTitle: document.title || '',
      scrollWidth: scrollWidth,
      clientWidth: clientWidth,
      horizontalOverflowPx: horizontalOverflowPx,
      hasHorizontalOverflow: horizontalOverflowPx > 2,
      overlappingElements: overlappingElements,
      clippedTextCount: clippedTextCount,
      brokenImages: brokenImages,
      missingAltImages: missingAltImages,
      emptySections: emptySections
    };
  })()`;
  return (page.evaluate as unknown as (expr: string) => Promise<
    Omit<LivePageAuditTelemetry, 'mode' | 'consoleErrors' | 'pageErrors' | 'failedRequests'>
  >)(script);
}

export function deriveTelemetryDefects(telemetry: LivePageAuditTelemetry): string[] {
  const defects: string[] = [];
  if (telemetry.pageErrors.length > 0) {
    defects.push(`Uncaught page error(s): ${telemetry.pageErrors.slice(0, 3).join('; ')}`);
  }
  if (telemetry.consoleErrors.length > 0) {
    defects.push(`Console error(s): ${telemetry.consoleErrors.slice(0, 3).join('; ')}`);
  }
  if (telemetry.failedRequests.length > 0) {
    defects.push(`Failed resource request(s): ${telemetry.failedRequests.slice(0, 3).join('; ')}`);
  }
  if (telemetry.hasHorizontalOverflow) {
    defects.push(
      `Horizontal overflow detected (${telemetry.horizontalOverflowPx}px excess width: scrollWidth ${telemetry.scrollWidth}px > viewport ${telemetry.clientWidth}px).`
    );
  }
  if (telemetry.overlappingElements.length > 0) {
    const sample = telemetry.overlappingElements
      .slice(0, 3)
      .map((o) => `${o.a} overlaps ${o.b}`)
      .join(', ');
    defects.push(`Overlapping UI elements detected: ${sample}.`);
  }
  if (telemetry.brokenImages.length > 0) {
    defects.push(`Broken images detected (${telemetry.brokenImages.slice(0, 3).join(', ')}).`);
  }
  if (telemetry.clippedTextCount > 0) {
    defects.push(`${telemetry.clippedTextCount} text element(s) appear horizontally clipped inside overflow:hidden containers.`);
  }
  return defects;
}

export interface CaptureAppScreenshotResult {
  captured: boolean;
  artifact?: ScreenshotArtifact;
  pngBuffer?: Buffer;
  entryPath: string;
  width: number;
  height: number;
  telemetry: LivePageAuditTelemetry;
  layoutAudit: UiSnapshotResult['layoutAudit'];
  error?: string;
}

async function captureSingleWithPlaywrightBrowser(
  browser: PlaywrightBrowserLike,
  params: {
    ownerSid: string;
    targetUrl: string;
    entryPath: string;
    label: string;
    viewportLabel: 'desktop' | 'tablet' | 'mobile' | 'custom';
    width: number;
    height: number;
    fullPage: boolean;
    previousShotId?: string;
    waitForSelector?: string;
    layoutAudit: UiSnapshotResult['layoutAudit'];
  }
): Promise<CaptureAppScreenshotResult> {
  const context = await browser.newContext({
    viewport: { width: params.width, height: params.height },
  });
  const telemetry = buildEmptyTelemetry('playwright');

  try {
    const page = await context.newPage();
    page.on('console', (msg: unknown) => {
      const m = msg as { type?: () => string; text?: () => string };
      if (m.type?.() === 'error') {
        const text = (m.text?.() || '').trim();
        if (text && !text.includes('favicon.ico')) {
          telemetry.consoleErrors.push(text.slice(0, 300));
        }
      }
    });
    page.on('pageerror', (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg) telemetry.pageErrors.push(msg.slice(0, 300));
    });
    page.on('requestfailed', (req: unknown) => {
      const r = req as { url?: () => string; failure?: () => { errorText?: string } | null };
      const u = r.url?.() || '';
      if (u && !u.endsWith('/favicon.ico')) {
        telemetry.failedRequests.push(`${u} (${r.failure?.()?.errorText || 'failed'})`);
      }
    });
    page.on('response', (res: unknown) => {
      const resp = res as { status?: () => number; url?: () => string };
      const st = resp.status?.() ?? 200;
      const u = resp.url?.() || '';
      if (st >= 400 && u && !u.endsWith('/favicon.ico')) {
        telemetry.failedRequests.push(`HTTP ${st} on ${u}`);
      }
    });

    await page.goto(params.targetUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    if (params.waitForSelector) {
      await page.waitForSelector(params.waitForSelector, { timeout: 5_000 }).catch(() => undefined);
    }
    await page.waitForTimeout(350);

    const domAudit = await collectLiveDomTelemetry(page);
    Object.assign(telemetry, domAudit);

    const pngBuffer = await page.screenshot({
      fullPage: params.fullPage,
      type: 'png',
    });

    const artifact = registerCapturedScreenshot({
      ownerSid: params.ownerSid,
      targetUrl: params.targetUrl,
      label: params.label,
      viewportLabel: params.viewportLabel,
      width: params.width,
      height: params.height,
      fullPage: params.fullPage,
      entryPath: params.entryPath,
      previousShotId: params.previousShotId,
      telemetry,
      pngBuffer,
    });

    return {
      captured: true,
      artifact,
      pngBuffer,
      entryPath: params.entryPath,
      width: params.width,
      height: params.height,
      telemetry,
      layoutAudit: params.layoutAudit,
    };
  } catch (err) {
    return {
      captured: false,
      entryPath: params.entryPath,
      width: params.width,
      height: params.height,
      telemetry,
      layoutAudit: params.layoutAudit,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await context.close().catch(() => undefined);
  }
}

export async function captureApplicationScreenshot(params: {
  ownerSid: string;
  targetUrl?: string;
  filesMap?: Map<string, string>;
  entryPath?: string;
  serverPort?: number;
  viewportWidth?: number;
  viewportHeight?: number;
  viewportLabel?: 'desktop' | 'tablet' | 'mobile' | 'custom';
  fullPage?: boolean;
  label?: string;
  previousShotId?: string;
  waitForSelector?: string;
}): Promise<CaptureAppScreenshotResult> {
  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));
  const viewportLabel = params.viewportLabel || (width <= 480 ? 'mobile' : width <= 900 ? 'tablet' : 'desktop');
  const fullPage = Boolean(params.fullPage);

  let resolvedEntry = params.entryPath?.replace(/^\/+/, '') || 'index.html';
  let layoutAudit: UiSnapshotResult['layoutAudit'] = {
    hasTitle: true,
    hasLangAttr: true,
    hasViewportMeta: true,
    hasMainHeading: true,
    scriptErrorsRisk: [],
  };

  let snapSessionId: string | null = null;
  let effectiveUrl = params.targetUrl?.trim() || '';

  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry('cli-fallback'),
        layoutAudit,
        error: 'Provide either a live targetUrl (from launch_application) or workspace filesMap + serverPort.',
      };
    }

    const candidates = [
      params.entryPath?.replace(/^\/+/, ''),
      'dist/index.html',
      'index.html',
      'public/index.html',
      'web/index.html',
      'src/index.html',
    ].filter((x): x is string => Boolean(x));

    resolvedEntry = candidates.find((c) => params.filesMap!.has(c)) || '';
    if (!resolvedEntry) {
      for (const k of params.filesMap.keys()) {
        if (k.toLowerCase().endsWith('.html')) {
          resolvedEntry = k;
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
        telemetry: buildEmptyTelemetry('cli-fallback'),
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

    layoutAudit = auditHtmlAccessibilityAndLayout(params.filesMap.get(resolvedEntry) ?? '');
    const checked = validateWorkspaceRelativePath(resolvedEntry);
    if (!checked.ok) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry('cli-fallback'),
        layoutAudit,
        error: checked.error,
      };
    }
    const snap = registerSnapshotSession(params.filesMap);
    snapSessionId = snap.id;
    const encodedEntry = checked.path.split('/').map(encodeURIComponent).join('/');
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${encodedEntry}?st=${encodeURIComponent(snap.token)}`;
  }

  const label = params.label?.trim() || `${viewportLabel} (${width}x${height})`;
  const browserBin = await findHeadlessBrowserBinary();
  const pw = await loadPlaywrightCore();

  try {
    if (pw?.chromium && browserBin) {
      const browser = await pw.chromium.launch({
        executablePath: browserBin,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      try {
        return await captureSingleWithPlaywrightBrowser(browser, {
          ownerSid: params.ownerSid,
          targetUrl: effectiveUrl,
          entryPath: resolvedEntry,
          label,
          viewportLabel,
          width,
          height,
          fullPage,
          previousShotId: params.previousShotId,
          waitForSelector: params.waitForSelector,
          layoutAudit,
        });
      } finally {
        await browser.close().catch(() => undefined);
      }
    }

    if (!browserBin) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry('cli-fallback'),
        layoutAudit,
        error: 'Headless Chromium binary not available on host.',
      };
    }

    // CLI Chrome fallback if playwright-core is absent
    const outPng = path.join(os.tmpdir(), `hce-cli-shot-${crypto.randomBytes(8).toString('hex')}.png`);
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
          effectiveUrl,
        ],
        {
          timeout: 15_000,
          env: buildSanitizedChildEnv(os.tmpdir()),
        }
      );
      const pngBuffer = await fs.readFile(outPng);
      const telemetry = buildEmptyTelemetry('cli-fallback');
      const artifact = registerCapturedScreenshot({
        ownerSid: params.ownerSid,
        targetUrl: effectiveUrl,
        label,
        viewportLabel,
        width,
        height,
        fullPage: false,
        entryPath: resolvedEntry,
        previousShotId: params.previousShotId,
        telemetry,
        pngBuffer,
      });
      return {
        captured: true,
        artifact,
        pngBuffer,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry,
        layoutAudit,
      };
    } finally {
      await fs.rm(outPng, { force: true }).catch(() => undefined);
    }
  } finally {
    if (snapSessionId) {
      activeSnapshots.delete(snapSessionId);
    }
  }
}

export async function captureResponsiveSuite(params: {
  ownerSid: string;
  targetUrl?: string;
  filesMap?: Map<string, string>;
  entryPath?: string;
  serverPort?: number;
  fullPage?: boolean;
  labelPrefix?: string;
}): Promise<{
  ok: boolean;
  captures: CaptureAppScreenshotResult[];
  error?: string;
}> {
  const presets: Array<{ label: 'desktop' | 'tablet' | 'mobile'; width: number; height: number }> = [
    { label: 'desktop', width: 1440, height: 900 },
    { label: 'tablet', width: 768, height: 1024 },
    { label: 'mobile', width: 390, height: 844 },
  ];

  const pw = await loadPlaywrightCore();
  const browserBin = await findHeadlessBrowserBinary();
  let snapId: string | null = null;
  let effectiveUrl = params.targetUrl?.trim() || '';
  let resolvedEntry = params.entryPath?.replace(/^\/+/, '') || 'index.html';
  let layoutAudit: UiSnapshotResult['layoutAudit'] = {
    hasTitle: true,
    hasLangAttr: true,
    hasViewportMeta: true,
    hasMainHeading: true,
    scriptErrorsRisk: [],
  };

  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return {
        ok: false,
        captures: [],
        error: 'Provide targetUrl or filesMap + serverPort for responsive screenshot suite.',
      };
    }
    const candidates = [resolvedEntry, 'dist/index.html', 'index.html', 'public/index.html', 'web/index.html'].filter(Boolean);
    resolvedEntry = candidates.find((c) => params.filesMap!.has(c)) || '';
    if (!resolvedEntry) {
      return { ok: false, captures: [], error: 'No HTML entry file found in workspace.' };
    }
    layoutAudit = auditHtmlAccessibilityAndLayout(params.filesMap.get(resolvedEntry) ?? '');
    const snap = registerSnapshotSession(params.filesMap);
    snapId = snap.id;
    const encoded = resolvedEntry.split('/').map(encodeURIComponent).join('/');
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${encoded}?st=${encodeURIComponent(snap.token)}`;
  }

  try {
    if (pw?.chromium && browserBin) {
      const browser = await pw.chromium.launch({
        executablePath: browserBin,
        headless: true,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      });
      try {
        const captures: CaptureAppScreenshotResult[] = [];
        for (const preset of presets) {
          const prefix = params.labelPrefix ? `${params.labelPrefix} — ` : '';
          const res = await captureSingleWithPlaywrightBrowser(browser, {
            ownerSid: params.ownerSid,
            targetUrl: effectiveUrl,
            entryPath: resolvedEntry,
            label: `${prefix}${preset.label} (${preset.width}x${preset.height})`,
            viewportLabel: preset.label,
            width: preset.width,
            height: preset.height,
            fullPage: Boolean(params.fullPage),
            layoutAudit,
          });
          captures.push(res);
        }
        return { ok: captures.some((c) => c.captured), captures };
      } finally {
        await browser.close().catch(() => undefined);
      }
    }

    // Sequential fallback if Playwright isn't present
    const captures: CaptureAppScreenshotResult[] = [];
    for (const preset of presets) {
      const res = await captureApplicationScreenshot({
        ownerSid: params.ownerSid,
        targetUrl: effectiveUrl,
        entryPath: resolvedEntry,
        viewportWidth: preset.width,
        viewportHeight: preset.height,
        viewportLabel: preset.label,
        fullPage: Boolean(params.fullPage),
        label: `${params.labelPrefix ? `${params.labelPrefix} — ` : ''}${preset.label} (${preset.width}x${preset.height})`,
      });
      captures.push(res);
    }
    return { ok: captures.some((c) => c.captured), captures };
  } finally {
    if (snapId) activeSnapshots.delete(snapId);
  }
}

export interface InspectedElementInfo {
  selector: string;
  foundCount: number;
  matches: Array<{
    tagName: string;
    text: string;
    visible: boolean;
    rect: { x: number; y: number; width: number; height: number };
    overflowsViewport: boolean;
    styles: {
      display: string;
      visibility: string;
      opacity: string;
      color: string;
      backgroundColor: string;
      fontSize: string;
      padding: string;
      overflowX: string;
      overflowY: string;
    };
  }>;
}

export async function inspectPageElement(params: {
  selector: string;
  targetUrl?: string;
  filesMap?: Map<string, string>;
  entryPath?: string;
  serverPort?: number;
  viewportWidth?: number;
  viewportHeight?: number;
}): Promise<{ ok: boolean; info?: InspectedElementInfo; error?: string }> {
  const pw = await loadPlaywrightCore();
  const browserBin = await findHeadlessBrowserBinary();
  if (!pw?.chromium || !browserBin) {
    return { ok: false, error: 'Playwright Chromium is required to inspect live computed DOM elements.' };
  }

  let snapId: string | null = null;
  let effectiveUrl = params.targetUrl?.trim() || '';
  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return { ok: false, error: 'Provide targetUrl or workspace filesMap + serverPort.' };
    }
    const candidates = [params.entryPath?.replace(/^\/+/, ''), 'dist/index.html', 'index.html', 'public/index.html'].filter(
      (x): x is string => Boolean(x)
    );
    const entry = candidates.find((c) => params.filesMap!.has(c));
    if (!entry) return { ok: false, error: 'No HTML entry file found in workspace.' };
    const snap = registerSnapshotSession(params.filesMap);
    snapId = snap.id;
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${entry.split('/').map(encodeURIComponent).join('/')}?st=${encodeURIComponent(snap.token)}`;
  }

  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));

  const browser = await pw.chromium.launch({
    executablePath: browserBin,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
  });
  try {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const page = await ctx.newPage();
    await page.goto(effectiveUrl, { waitUntil: 'domcontentloaded', timeout: 15_000 });
    await page.waitForTimeout(250);
    const elemScript = `(() => {
      var sel = ${JSON.stringify(params.selector)};
      var nodes = Array.from(document.querySelectorAll(sel));
      var vw = document.documentElement.clientWidth || window.innerWidth;
      return {
        selector: sel,
        foundCount: nodes.length,
        matches: nodes.slice(0, 8).map(function(el) {
          var r = el.getBoundingClientRect();
          var st = window.getComputedStyle(el);
          return {
            tagName: el.tagName.toLowerCase(),
            text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
            visible:
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              Number(st.opacity) > 0 &&
              r.width > 0 &&
              r.height > 0,
            rect: {
              x: Math.round(r.x),
              y: Math.round(r.y),
              width: Math.round(r.width),
              height: Math.round(r.height)
            },
            overflowsViewport: r.right > vw + 2 || r.left < -2,
            styles: {
              display: st.display,
              visibility: st.visibility,
              opacity: st.opacity,
              color: st.color,
              backgroundColor: st.backgroundColor,
              fontSize: st.fontSize,
              padding: st.padding,
              overflowX: st.overflowX,
              overflowY: st.overflowY
            }
          };
        })
      };
    })()`;
    const info = await (page.evaluate as unknown as (expr: string) => Promise<InspectedElementInfo>)(elemScript);
    await ctx.close().catch(() => undefined);
    return { ok: true, info };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await browser.close().catch(() => undefined);
    if (snapId) activeSnapshots.delete(snapId);
  }
}

export async function inspectScreenshotWithVision(params: {
  shotId: string;
  ownerSid: string;
  question?: string;
  aiClient: GoogleGenAI | null;
  preferredModelId?: string;
}): Promise<{
  ok: boolean;
  artifact?: SerializedScreenshotArtifact;
  inspection: VisionInspectionResult;
  pngBuffer?: Buffer;
}> {
  const artifact = getCapturedScreenshot(params.shotId);
  if (!artifact || artifact.ownerSid !== params.ownerSid) {
    return {
      ok: false,
      inspection: {
        inspected: false,
        verdict: 'inspection_unavailable',
        summary: `Screenshot "${params.shotId}" was not found or expired for this session.`,
        defects: [`Screenshot "${params.shotId}" missing.`],
        recommendedFixes: [],
      },
    };
  }

  const telemetryDefects = deriveTelemetryDefects(artifact.telemetry);

  if (!params.aiClient) {
    const inspection: VisionInspectionResult = {
      inspected: false,
      verdict: telemetryDefects.length > 0 ? 'defects_found' : 'inspection_unavailable',
      summary:
        telemetryDefects.length > 0
          ? `DOM/browser telemetry detected ${telemetryDefects.length} issue(s); Gemini vision inspection is unavailable because GEMINI_API_KEY is not configured.`
          : 'Screenshot PNG and DOM telemetry captured, but multimodal Gemini vision inspection requires GEMINI_API_KEY.',
      defects: telemetryDefects,
      recommendedFixes: telemetryDefects.length > 0 ? ['Resolve the detected DOM overflow/console/overlap issues and recapture.'] : [],
    };
    artifact.visionInspection = inspection;
    return {
      ok: false,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer,
    };
  }

  const promptText = [
    `Inspect this captured application UI screenshot (${artifact.viewportLabel}, ${artifact.width}x${artifact.height}, entry: ${artifact.entryPath}).`,
    params.question ? `Focus question: ${params.question}` : '',
    `Live DOM telemetry observed: horizontalOverflowPx=${artifact.telemetry.horizontalOverflowPx}, overlaps=${artifact.telemetry.overlappingElements.length}, consoleErrors=${artifact.telemetry.consoleErrors.length}, pageErrors=${artifact.telemetry.pageErrors.length}, brokenImages=${artifact.telemetry.brokenImages.length}.`,
    'Critique layout hierarchy, alignment, contrast/readability, overlapping or clipped elements, spacing, responsiveness, and broken states.',
    'Respond ONLY as valid JSON: {"verdict":"passed"|"defects_found","summary":"concise objective visual assessment","defects":["specific visual defect if any"],"recommendedFixes":["concrete fix"]}.',
  ]
    .filter(Boolean)
    .join('\n');

  const parts: Part[] = [
    { text: promptText },
    {
      inlineData: {
        mimeType: 'image/png',
        data: artifact.pngBuffer.toString('base64'),
      },
    },
  ];

  try {
    const res = await generateWithModelFallback({
      generateContent: (p) => params.aiClient!.models.generateContent(p),
      contents: [{ role: 'user', parts }],
      systemInstruction:
        'You are a strict UI visual QA engineer. Describe only what is visibly rendered in the PNG screenshot and DOM telemetry.',
      tools: undefined,
      reasoning: 'fast',
      mode: 'ask',
      preferredModelId: params.preferredModelId,
    });

    const rawText = (res.response.text ?? '').trim();
    let verdict: 'passed' | 'defects_found' = telemetryDefects.length > 0 ? 'defects_found' : 'passed';
    let summary = rawText;
    let defects = [...telemetryDefects];
    let recommendedFixes: string[] = [];

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]) as {
          verdict?: string;
          summary?: string;
          defects?: string[];
          recommendedFixes?: string[];
        };
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) {
          summary = parsed.summary.trim();
        }
        if (Array.isArray(parsed.defects)) {
          for (const d of parsed.defects) {
            if (typeof d === 'string' && d.trim() && !defects.includes(d.trim())) {
              defects.push(d.trim());
            }
          }
        }
        if (Array.isArray(parsed.recommendedFixes)) {
          recommendedFixes = parsed.recommendedFixes
            .filter((f): f is string => typeof f === 'string' && f.trim().length > 0);
        }
        verdict = parsed.verdict === 'defects_found' || defects.length > 0 ? 'defects_found' : 'passed';
      } catch {
        // use raw text summary fallback
      }
    }

    const inspection: VisionInspectionResult = {
      inspected: true,
      verdict,
      summary,
      defects,
      recommendedFixes,
      modelUsed: res.model.label,
    };
    artifact.visionInspection = inspection;
    return {
      ok: true,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer,
    };
  } catch (err) {
    const inspection: VisionInspectionResult = {
      inspected: false,
      verdict: telemetryDefects.length > 0 ? 'defects_found' : 'inspection_unavailable',
      summary: `Vision model call failed (${err instanceof Error ? err.message : String(err)}). DOM telemetry is attached.`,
      defects: telemetryDefects,
      recommendedFixes: [],
    };
    artifact.visionInspection = inspection;
    return {
      ok: false,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer,
    };
  }
}

export async function compareScreenshotsWithVision(params: {
  beforeShotId: string;
  afterShotId: string;
  ownerSid: string;
  goal?: string;
  aiClient: GoogleGenAI | null;
  preferredModelId?: string;
}): Promise<{
  ok: boolean;
  improved: boolean;
  summary: string;
  remainingDefects: string[];
  telemetryDelta: {
    overflowBeforePx: number;
    overflowAfterPx: number;
    errorsBefore: number;
    errorsAfter: number;
    overlapsBefore: number;
    overlapsAfter: number;
  };
}> {
  const before = getCapturedScreenshot(params.beforeShotId);
  const after = getCapturedScreenshot(params.afterShotId);

  if (!before || before.ownerSid !== params.ownerSid || !after || after.ownerSid !== params.ownerSid) {
    return {
      ok: false,
      improved: false,
      summary: 'One or both screenshots were not found for this session.',
      remainingDefects: ['Missing screenshot artifact for comparison.'],
      telemetryDelta: {
        overflowBeforePx: 0,
        overflowAfterPx: 0,
        errorsBefore: 0,
        errorsAfter: 0,
        overlapsBefore: 0,
        overlapsAfter: 0,
      },
    };
  }

  after.previousShotId = before.shotId;

  const afterDefects = deriveTelemetryDefects(after.telemetry);
  const beforeDefects = deriveTelemetryDefects(before.telemetry);
  const errorsBefore = before.telemetry.consoleErrors.length + before.telemetry.pageErrors.length;
  const errorsAfter = after.telemetry.consoleErrors.length + after.telemetry.pageErrors.length;

  const telemetryDelta = {
    overflowBeforePx: before.telemetry.horizontalOverflowPx,
    overflowAfterPx: after.telemetry.horizontalOverflowPx,
    errorsBefore,
    errorsAfter,
    overlapsBefore: before.telemetry.overlappingElements.length,
    overlapsAfter: after.telemetry.overlappingElements.length,
  };

  if (!params.aiClient) {
    const improved = afterDefects.length < beforeDefects.length && afterDefects.length === 0;
    return {
      ok: false,
      improved,
      summary: `DOM comparison: defects changed from ${beforeDefects.length} to ${afterDefects.length}. Multimodal pixel comparison requires GEMINI_API_KEY.`,
      remainingDefects: afterDefects,
      telemetryDelta,
    };
  }

  try {
    const res = await generateWithModelFallback({
      generateContent: (p) => params.aiClient!.models.generateContent(p),
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: [
                'Compare Image 1 (BEFORE fix) vs Image 2 (AFTER fix).',
                params.goal ? `Target improvement: ${params.goal}` : '',
                `Telemetry delta: overflow ${telemetryDelta.overflowBeforePx}px -> ${telemetryDelta.overflowAfterPx}px, errors ${errorsBefore} -> ${errorsAfter}, overlaps ${telemetryDelta.overlapsBefore} -> ${telemetryDelta.overlapsAfter}.`,
                'Respond ONLY as JSON: {"improved":boolean,"summary":"concise comparison","remainingDefects":["any issue still visible"]}.',
              ]
                .filter(Boolean)
                .join('\n'),
            },
            { inlineData: { mimeType: 'image/png', data: before.pngBuffer.toString('base64') } },
            { inlineData: { mimeType: 'image/png', data: after.pngBuffer.toString('base64') } },
          ],
        },
      ],
      systemInstruction: 'You are a strict visual regression reviewer comparing before and after PNG screenshots.',
      tools: undefined,
      reasoning: 'fast',
      mode: 'ask',
      preferredModelId: params.preferredModelId,
    });

    const raw = (res.response.text ?? '').trim();
    const match = raw.match(/\{[\s\S]*\}/);
    let improved = afterDefects.length === 0 && afterDefects.length <= beforeDefects.length;
    let summary = raw;
    let remainingDefects = [...afterDefects];

    if (match) {
      try {
        const parsed = JSON.parse(match[0]) as {
          improved?: boolean;
          summary?: string;
          remainingDefects?: string[];
        };
        if (typeof parsed.improved === 'boolean') improved = parsed.improved && afterDefects.length === 0;
        if (typeof parsed.summary === 'string' && parsed.summary.trim()) summary = parsed.summary.trim();
        if (Array.isArray(parsed.remainingDefects)) {
          for (const d of parsed.remainingDefects) {
            if (typeof d === 'string' && d.trim() && !remainingDefects.includes(d.trim())) {
              remainingDefects.push(d.trim());
            }
          }
        }
      } catch {
        // keep defaults
      }
    }

    after.visionInspection = {
      inspected: true,
      verdict: remainingDefects.length > 0 ? 'defects_found' : 'passed',
      summary,
      defects: remainingDefects,
      recommendedFixes: [],
      modelUsed: res.model.label,
    };

    return {
      ok: true,
      improved,
      summary,
      remainingDefects,
      telemetryDelta,
    };
  } catch (err) {
    return {
      ok: false,
      improved: false,
      summary: `Vision comparison failed (${err instanceof Error ? err.message : String(err)}).`,
      remainingDefects: afterDefects,
      telemetryDelta,
    };
  }
}

export async function captureUiScreenshot(params: {
  filesMap: Map<string, string>;
  entryPath?: string;
  viewportWidth?: number;
  viewportHeight?: number;
  serverPort: number;
}): Promise<UiSnapshotResult> {
  const res = await captureApplicationScreenshot({
    ownerSid: 'legacy-snapshot',
    filesMap: params.filesMap,
    entryPath: params.entryPath,
    viewportWidth: params.viewportWidth,
    viewportHeight: params.viewportHeight,
    serverPort: params.serverPort,
  });

  if (res.artifact) {
    activeScreenshots.delete(res.artifact.shotId);
  }

  return {
    captured: res.captured,
    entryPath: res.entryPath,
    width: res.width,
    height: res.height,
    pngBase64: res.pngBuffer ? res.pngBuffer.toString('base64') : undefined,
    layoutAudit: res.layoutAudit,
    error: res.error,
  };
}
