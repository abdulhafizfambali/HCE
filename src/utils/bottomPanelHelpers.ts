import type { ForwardedPort } from '../types/ide';

export function validatePortNumber(
  raw: string | number
): { ok: true; port: number } | { ok: false; error: string } {
  const str = String(raw).trim();
  if (!str) {
    return { ok: false, error: 'Enter a port number between 1 and 65535.' };
  }
  if (!/^\d+$/.test(str)) {
    return { ok: false, error: 'Port must be a whole number between 1 and 65535.' };
  }
  const num = Number(str);
  if (!Number.isInteger(num) || num < 1 || num > 65535) {
    return { ok: false, error: 'Port must be between 1 and 65535.' };
  }
  return { ok: true, port: num };
}

export function createForwardedPortEntry(
  port: number,
  origin: string,
  label?: string,
  runningProcess?: string,
  previewUrl?: string
): ForwardedPort {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const isCurrentOriginPort =
    port === 3000 ||
    (cleanOrigin.includes(`:${port}`) && !cleanOrigin.endsWith(':80') && !cleanOrigin.endsWith(':443'));

  let forwardedAddress = `http://127.0.0.1:${port}`;
  if (port === 5500 && previewUrl?.trim()) {
    forwardedAddress = previewUrl.trim();
  } else if (port === 5500 && cleanOrigin) {
    forwardedAddress = `${cleanOrigin}/api/preview/index.html`;
  } else if (isCurrentOriginPort && cleanOrigin) {
    forwardedAddress = cleanOrigin;
  }

  return {
    port,
    label: label?.trim() || (port === 5500 ? 'Live Server Preview' : port === 3000 ? 'HCE App Server' : `Port ${port}`),
    forwardedAddress,
    runningProcess:
      runningProcess?.trim() ||
      (port === 5500
        ? 'HCE Live Server'
        : port === 3000
          ? 'Node / Express + Vite'
          : 'User Forwarded Port'),
    protocol: forwardedAddress.startsWith('https://') ? 'HTTPS' : 'HTTP',
    visibility: 'Private',
  };
}

export interface DebugEvalContext {
  workspaceName: string;
  activeFilePath: string | null;
  filesCount: number;
  filePaths: string[];
}

function formatDebugValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (val === null) return 'null';
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') {
    return String(val);
  }
  if (typeof val === 'function') {
    return `[Function: ${val.name || 'anonymous'}]`;
  }
  try {
    return JSON.stringify(val, null, 2);
  } catch {
    return String(val);
  }
}

export function evaluateDebugExpression(
  rawExpression: string,
  ctx: DebugEvalContext
): { ok: boolean; output: string; logs: string[]; errors: string[] } {
  const expr = rawExpression.trim();
  if (!expr) {
    return { ok: true, output: '', logs: [], errors: [] };
  }

  const capturedLogs: string[] = [];
  const capturedErrors: string[] = [];

  const sandboxConsole = {
    log: (...args: unknown[]) => {
      capturedLogs.push(args.map(formatDebugValue).join(' '));
    },
    info: (...args: unknown[]) => {
      capturedLogs.push(args.map(formatDebugValue).join(' '));
    },
    warn: (...args: unknown[]) => {
      capturedErrors.push(`Warning: ${args.map(formatDebugValue).join(' ')}`);
    },
    error: (...args: unknown[]) => {
      capturedErrors.push(args.map(formatDebugValue).join(' '));
    },
  };

  const workspaceInfo = Object.freeze({
    name: ctx.workspaceName || '(no workspace)',
    activeFile: ctx.activeFilePath,
    filesCount: ctx.filesCount,
    files: [...ctx.filePaths],
  });

  try {
    let fn: (consoleArg: typeof sandboxConsole, workspaceArg: typeof workspaceInfo) => unknown;
    try {
      fn = new Function('console', 'workspace', `"use strict"; return (${expr});`) as typeof fn;
    } catch {
      fn = new Function('console', 'workspace', `"use strict"; ${expr}`) as typeof fn;
    }
    const result = fn(sandboxConsole, workspaceInfo);
    return {
      ok: true,
      output: formatDebugValue(result),
      logs: capturedLogs,
      errors: capturedErrors,
    };
  } catch (err) {
    return {
      ok: false,
      output: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
      logs: capturedLogs,
      errors: capturedErrors,
    };
  }
}
