let currentSessionToken: string | null = null;
let inFlightBootstrap: Promise<string> | null = null;
let accessCodeRequiredHandler: (() => void) | null = null;

export function setAccessCodeRequiredHandler(handler: (() => void) | null): void {
  accessCodeRequiredHandler = handler;
}

export function getHceSessionToken(): string | null {
  return currentSessionToken;
}

export function clearHceSessionToken(): void {
  currentSessionToken = null;
}

async function requestNewSessionToken(accessCode?: string): Promise<string> {
  const res = await fetch('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(accessCode !== undefined ? { accessCode } : {}),
  });

  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    requiresAccessCode?: boolean;
    error?: string;
  };

  if (!res.ok || !data.token) {
    if (res.status === 401 && data.requiresAccessCode) {
      accessCodeRequiredHandler?.();
      throw new Error(data.error || 'Workspace access code is required.');
    }
    throw new Error(data.error || `Unable to establish workspace session (${res.status}).`);
  }

  currentSessionToken = data.token;
  return data.token;
}

export async function ensureHceSession(accessCode?: string): Promise<string> {
  if (accessCode !== undefined) {
    currentSessionToken = null;
    return requestNewSessionToken(accessCode);
  }
  if (currentSessionToken) {
    return currentSessionToken;
  }
  if (!inFlightBootstrap) {
    inFlightBootstrap = requestNewSessionToken().finally(() => {
      inFlightBootstrap = null;
    });
  }
  return inFlightBootstrap;
}

export async function submitWorkspaceAccessCode(accessCode: string): Promise<string> {
  return ensureHceSession(accessCode);
}

function mergeAuthHeader(init: RequestInit | undefined, token: string): RequestInit {
  const headers = new Headers(init?.headers);
  if (!headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return {
    ...init,
    headers,
  };
}

export async function hceFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const token = await ensureHceSession();
  const firstRes = await fetch(input, mergeAuthHeader(init, token));
  if (firstRes.status !== 401) {
    return firstRes;
  }

  let requiresAccessCode = false;
  try {
    const cloned = firstRes.clone();
    const body = (await cloned.json()) as { requiresAccessCode?: boolean };
    requiresAccessCode = Boolean(body?.requiresAccessCode);
  } catch {
    // non-JSON 401
  }

  currentSessionToken = null;
  if (requiresAccessCode) {
    accessCodeRequiredHandler?.();
    return firstRes;
  }

  if (init?.signal?.aborted) {
    return firstRes;
  }

  try {
    const refreshedToken = await ensureHceSession();
    return await fetch(input, mergeAuthHeader(init, refreshedToken));
  } catch {
    return firstRes;
  }
}
