import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';
import {
  parseCommandSegments,
  prepareSandboxWorkspace,
  resolveConfinedWorkspacePath,
  validateArgsForSandbox,
} from './terminalRunner.ts';
import { buildSafeSpawnCommand, detectWorkspaceVenv, resolveExecutable } from './toolchain.ts';

export interface LaunchedAppSession {
  appSessionId: string;
  ownerSid: string;
  sandboxSessionId: string;
  url: string;
  port: number;
  kind: 'static-http' | 'process';
  commandLabel: string;
  entryPath: string;
  startedAt: number;
  stdoutTail: string;
  stderrTail: string;
  stop: () => Promise<void>;
}

const activeAppsById = new Map<string, LaunchedAppSession>();
const MAX_APP_SESSIONS = 24;
const APP_IDLE_TTL_MS = 20 * 60 * 1000;

function getMimeType(relPath: string): string {
  const lower = relPath.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml; charset=utf-8';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

async function allocateFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}

async function pruneOldLaunchedApps(): Promise<void> {
  const cutoff = Date.now() - APP_IDLE_TTL_MS;
  for (const [id, sess] of Array.from(activeAppsById.entries())) {
    if (sess.startedAt < cutoff) {
      activeAppsById.delete(id);
      await sess.stop().catch(() => undefined);
    }
  }
  while (activeAppsById.size > MAX_APP_SESSIONS) {
    const oldestKey = activeAppsById.keys().next().value;
    if (!oldestKey) break;
    const old = activeAppsById.get(oldestKey);
    activeAppsById.delete(oldestKey);
    await old?.stop().catch(() => undefined);
  }
}

export function getLaunchedAppSession(appSessionId: string, ownerSid?: string): LaunchedAppSession | undefined {
  const sess = activeAppsById.get(appSessionId);
  if (!sess) return undefined;
  if (ownerSid && sess.ownerSid !== ownerSid) return undefined;
  return sess;
}

export async function stopLaunchedApp(appSessionId: string): Promise<boolean> {
  const sess = activeAppsById.get(appSessionId);
  if (!sess) return false;
  activeAppsById.delete(appSessionId);
  await sess.stop().catch(() => undefined);
  return true;
}

export async function shutdownAllLaunchedApps(): Promise<void> {
  const all = Array.from(activeAppsById.values());
  activeAppsById.clear();
  await Promise.all(all.map((s) => s.stop().catch(() => undefined)));
}

async function waitForHttpHealth(
  url: string,
  childExitedRef: { exited: boolean; code: number | null },
  timeoutMs = 12_000
): Promise<{ healthy: boolean; statusCode?: number; error?: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childExitedRef.exited) {
      return {
        healthy: false,
        error: `Application process exited prematurely (exit code ${childExitedRef.code ?? 'unknown'}).`,
      };
    }
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(url, { method: 'GET', signal: controller.signal });
      clearTimeout(t);
      return { healthy: res.status < 500, statusCode: res.status };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { healthy: false, error: `Timed out after ${timeoutMs}ms waiting for ${url} to respond.` };
}

export interface LaunchApplicationResult {
  ok: boolean;
  appSessionId?: string;
  url?: string;
  port?: number;
  kind?: 'static-http' | 'process';
  commandLabel: string;
  entryPath: string;
  httpStatus?: number;
  startupStdout: string;
  startupStderr: string;
  error?: string;
}

export async function launchWorkspaceApplication(params: {
  ownerSid: string;
  sandboxSessionId: string;
  workspaceName: string;
  filesMap: ReadonlyMap<string, string>;
  folders: string[];
  startCommand?: string;
  entryHtmlPath?: string;
  healthPath?: string;
}): Promise<LaunchApplicationResult> {
  await pruneOldLaunchedApps();

  // Stop any existing app launched by the same sandboxSessionId so ports don't pile up
  for (const [id, existing] of Array.from(activeAppsById.entries())) {
    if (existing.sandboxSessionId === params.sandboxSessionId) {
      activeAppsById.delete(id);
      await existing.stop().catch(() => undefined);
    }
  }

  const files = Array.from(params.filesMap.entries()).map(([p, content]) => ({ path: p, content }));
  const { sandboxRoot, realSandboxRoot } = await prepareSandboxWorkspace({
    sessionId: params.sandboxSessionId,
    workspaceName: params.workspaceName || 'workspace',
    files,
    folders: params.folders,
  });

  // Determine start command or static HTTP mode
  let resolvedCmd = params.startCommand?.trim() || '';
  const pkgRaw = params.filesMap.get('package.json');
  let pkgScripts: Record<string, string> = {};
  if (pkgRaw) {
    try {
      const parsed = JSON.parse(pkgRaw) as { scripts?: Record<string, string> };
      if (parsed.scripts && typeof parsed.scripts === 'object') pkgScripts = parsed.scripts;
    } catch {
      // ignore invalid json
    }
  }

  const entryHtmlCandidates = [
    params.entryHtmlPath?.replace(/^\/+/, ''),
    'dist/index.html',
    'index.html',
    'public/index.html',
    'web/index.html',
  ].filter((x): x is string => Boolean(x));

  const staticEntry =
    entryHtmlCandidates.find((c) => params.filesMap.has(c)) ||
    Array.from(params.filesMap.keys()).find((k) => k.toLowerCase().endsWith('.html')) ||
    '';

  if (!resolvedCmd) {
    if (pkgScripts.start && !/\b(nodemon|concurrently)\b/i.test(pkgScripts.start)) {
      resolvedCmd = 'npm start';
    } else if (params.filesMap.has('server.js')) {
      resolvedCmd = 'node server.js';
    } else if (params.filesMap.has('server.mjs')) {
      resolvedCmd = 'node server.mjs';
    } else if (params.filesMap.has('server/index.js')) {
      resolvedCmd = 'node server/index.js';
    } else if (params.filesMap.has('app.py') && /Flask|FastAPI|uvicorn/i.test(params.filesMap.get('app.py') ?? '')) {
      resolvedCmd = 'python3 app.py';
    }
  }

  const port = await allocateFreeLocalPort();
  const cleanHealthPath =
    params.healthPath && params.healthPath.startsWith('/')
      ? params.healthPath
      : staticEntry && !resolvedCmd
        ? `/${staticEntry}`
        : '/';
  const appSessionId = `app-${crypto.randomBytes(6).toString('hex')}`;

  if (!resolvedCmd) {
    if (!staticEntry) {
      return {
        ok: false,
        commandLabel: 'none',
        entryPath: '',
        startupStdout: '',
        startupStderr: '',
        error: 'No runnable server script (server.js / npm start / app.py) or HTML entry file found to launch.',
      };
    }

    // Serve confined sandboxRoot (supports both dist/ and root HTML/CSS/JS workspaces cleanly)
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${port}`);
        let rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, '');
        if (!rel || rel.endsWith('/')) rel += staticEntry.split('/').pop() || 'index.html';
        const checked = validateWorkspaceRelativePath(rel, { allowEmpty: true });
        const safeRel = checked.ok && checked.path ? checked.path : staticEntry;
        let absPath = resolveConfinedWorkspacePath(sandboxRoot, safeRel);
        let targetStat = await fs.stat(absPath).catch(() => null);
        if (!targetStat || !targetStat.isFile()) {
          // Try staticEntry dir fallback (e.g., dist/assets -> assets or index.html SPA fallback)
          const staticDir = path.posix.dirname(staticEntry);
          if (staticDir && staticDir !== '.') {
            const altRel = `${staticDir}/${safeRel}`;
            const altAbs = resolveConfinedWorkspacePath(sandboxRoot, altRel);
            const altStat = await fs.stat(altAbs).catch(() => null);
            if (altStat?.isFile()) {
              absPath = altAbs;
              targetStat = altStat;
            }
          }
          if (!targetStat || !targetStat.isFile()) {
            absPath = resolveConfinedWorkspacePath(sandboxRoot, staticEntry);
            targetStat = await fs.stat(absPath).catch(() => null);
          }
        }

        if (!targetStat || !targetStat.isFile()) {
          res.statusCode = 404;
          res.end('Not found');
          return;
        }
        const realFile = await fs.realpath(absPath);
        if (!realFile.startsWith(realSandboxRoot)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        const buf = await fs.readFile(realFile);
        res.setHeader('Content-Type', getMimeType(realFile));
        res.statusCode = 200;
        res.end(buf);
      } catch {
        res.statusCode = 500;
        res.end('Internal preview error');
      }
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => resolve());
    });

    const url = `http://127.0.0.1:${port}${cleanHealthPath}`;
    const sess: LaunchedAppSession = {
      appSessionId,
      ownerSid: params.ownerSid,
      sandboxSessionId: params.sandboxSessionId,
      url,
      port,
      kind: 'static-http',
      commandLabel: `Static HTTP (${staticEntry})`,
      entryPath: staticEntry,
      startedAt: Date.now(),
      stdoutTail: `Serving confined workspace at ${url}`,
      stderrTail: '',
      stop: () =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          (server as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
        }),
    };
    activeAppsById.set(appSessionId, sess);
    return {
      ok: true,
      appSessionId,
      url,
      port,
      kind: 'static-http',
      commandLabel: sess.commandLabel,
      entryPath: staticEntry,
      httpStatus: 200,
      startupStdout: sess.stdoutTail,
      startupStderr: '',
    };
  }

  // Process launch mode
  let segs: ReturnType<typeof parseCommandSegments>;
  try {
    segs = parseCommandSegments(resolvedCmd);
  } catch (err) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: '',
      startupStderr: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
  if (segs.length !== 1 || segs[0].redirectOut) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: '',
      startupStderr: '',
      error: `start_command must be a single direct launch command (got "${resolvedCmd}").`,
    };
  }
  const seg = segs[0];
  try {
    validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, sandboxRoot);
  } catch (err) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: '',
      startupStderr: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const venvInfo = await detectWorkspaceVenv(sandboxRoot);
  const resolvedBin = await resolveExecutable(seg.cmd, { cwd: sandboxRoot, sandboxRoot });
  if (!resolvedBin) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: '',
      startupStderr: '',
      error: `Executable "${seg.cmd}" was not found on this machine.`,
    };
  }

  const spawnSpec = await buildSafeSpawnCommand(resolvedBin, seg.args);
  const childEnv = buildSanitizedChildEnv(
    sandboxRoot,
    {
      PORT: String(port),
      HOST: '127.0.0.1',
    },
    {
      prependedPathEntries: venvInfo ? [venvInfo.binDir] : [],
    }
  );

  const child: ChildProcess = spawn(spawnSpec.command, spawnSpec.args, {
    cwd: sandboxRoot,
    env: childEnv,
    windowsHide: true,
    windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stdoutTail = '';
  let stderrTail = '';
  const childExitedRef = { exited: false, code: null as number | null };

  child.stdout?.on('data', (chunk: Buffer) => {
    stdoutTail = `${stdoutTail}${chunk.toString('utf8')}`.slice(-4000);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = `${stderrTail}${chunk.toString('utf8')}`.slice(-4000);
  });
  child.on('exit', (code) => {
    childExitedRef.exited = true;
    childExitedRef.code = code;
    activeAppsById.delete(appSessionId);
  });

  const stopChild = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.pid && process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGTERM');
      } catch {
        child.kill('SIGTERM');
      }
    } else {
      child.kill('SIGTERM');
    }
    await new Promise((r) => setTimeout(r, 250));
    if (child.exitCode === null && child.signalCode === null) {
      if (child.pid && process.platform !== 'win32') {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      } else {
        child.kill('SIGKILL');
      }
    }
  };

  const url = `http://127.0.0.1:${port}${cleanHealthPath}`;
  const health = await waitForHttpHealth(url, childExitedRef, 12_000);
  if (!health.healthy) {
    await stopChild();
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      httpStatus: health.statusCode,
      startupStdout: stdoutTail,
      startupStderr: stderrTail,
      error: health.error || 'Launched server failed health check.',
    };
  }

  const sess: LaunchedAppSession = {
    appSessionId,
    ownerSid: params.ownerSid,
    sandboxSessionId: params.sandboxSessionId,
    url,
    port,
    kind: 'process',
    commandLabel: resolvedCmd,
    entryPath: staticEntry || cleanHealthPath,
    startedAt: Date.now(),
    stdoutTail,
    stderrTail,
    stop: stopChild,
  };
  activeAppsById.set(appSessionId, sess);

  return {
    ok: true,
    appSessionId,
    url,
    port,
    kind: 'process',
    commandLabel: resolvedCmd,
    entryPath: sess.entryPath,
    httpStatus: health.statusCode,
    startupStdout: stdoutTail,
    startupStderr: stderrTail,
  };
}
