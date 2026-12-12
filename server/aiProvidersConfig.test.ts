import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AI_CREDENTIAL_ENV_VARS,
  AI_PROVIDER_DEFINITIONS,
  clearAiProviderCredentials,
  getAllAiProviderConfigStatus,
  getPersistenceEnvironmentInfo,
  loadHceEnv,
  redactProviderSecrets,
  saveAiProviderCredentials,
} from './envConfig.ts';
import { testAiProviderConnection } from './aiProviderTester.ts';
import { buildSanitizedChildEnv } from './security.ts';
import { startServer } from '../server.ts';

function snapshotProviderEnv(): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {};
  for (const key of AI_CREDENTIAL_ENV_VARS) {
    snap[key] = process.env[key];
  }
  snap.K_SERVICE = process.env.K_SERVICE;
  return snap;
}

function restoreProviderEnv(snap: Record<string, string | undefined>): void {
  for (const [key, val] of Object.entries(snap)) {
    if (val === undefined) delete process.env[key];
    else process.env[key] = val;
  }
}

function clearAllProviderEnvVars(): void {
  for (const key of AI_CREDENTIAL_ENV_VARS) {
    delete process.env[key];
  }
}

test('defines all 3 credential fields across 3 providers in backend config, .env.example, and sanitized child env', async () => {
  const allFieldEnvVars = AI_PROVIDER_DEFINITIONS.flatMap((p) => p.fields.map((f) => f.envVar));
  assert.deepEqual(new Set(allFieldEnvVars), new Set([
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
  ]));

  const envExample = await fs.readFile(path.resolve(process.cwd(), '.env.example'), 'utf8');
  for (const envVar of AI_CREDENTIAL_ENV_VARS) {
    assert.match(envExample, new RegExp(`^${envVar}=`, 'm'));
  }

  // Verify buildSanitizedChildEnv strips all credentials in both standard and interactive shells
  const parentEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    GEMINI_API_KEY: 'secret-gemini-val-123456',
    GROQ_API_KEY: 'gsk_secret_groq_12345678',
    OPENROUTER_API_KEY: 'sk-or-v1-secret-12345678',
  };

  for (const interactiveUserShell of [false, true]) {
    const cleaned = buildSanitizedChildEnv('/tmp/hce-test-sandbox', {}, {
      platform: 'linux',
      parentEnv,
      interactiveUserShell,
    });
    for (const envVar of AI_CREDENTIAL_ENV_VARS) {
      assert.equal(cleaned[envVar], undefined, `${envVar} leaked when interactiveUserShell=${interactiveUserShell}`);
    }
  }

  // Verify SettingsTab does not persist credentials to browser storage
  const settingsSource = await fs.readFile(
    path.resolve(process.cwd(), 'src/components/SettingsTab.tsx'),
    'utf8'
  );
  assert.equal(/localStorage|sessionStorage/i.test(settingsSource), false);
});

test('persists all 3 provider credentials across restarts, enforces 0600 permissions, and preserves partial updates', async () => {
  const prev = snapshotProviderEnv();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-providers-persist-'));
  clearAllProviderEnvVars();
  delete process.env.K_SERVICE;

  try {
    const opts = { userDataDir: tmpDir, appRootDir: tmpDir, cwd: tmpDir };

    saveAiProviderCredentials('gemini', { GEMINI_API_KEY: 'AIzaSyPersistGemini12345678' }, opts);
    saveAiProviderCredentials('groq', { GROQ_API_KEY: 'gsk_persist_groq_1234567890' }, opts);
    saveAiProviderCredentials('openrouter', { OPENROUTER_API_KEY: 'sk-or-v1-persist-12345678' }, opts);

    // Empty-only save throws without wiping saved values
    assert.throws(
      () => saveAiProviderCredentials('groq', { GROQ_API_KEY: '   ' }, opts),
      /preserved when left blank/
    );
    assert.equal(process.env.GROQ_API_KEY, 'gsk_persist_groq_1234567890');

    // File permissions 0600 on POSIX
    const envPath = path.join(tmpDir, '.env');
    if (process.platform !== 'win32') {
      const stat = await fs.stat(envPath);
      assert.equal(stat.mode & 0o777, 0o600);
    }

    // Simulate fresh server restart by wiping process.env and reloading from .env
    clearAllProviderEnvVars();
    const loaded = loadHceEnv(opts);
    assert.deepEqual(
      loaded.configuredProviders.sort(),
      ['gemini', 'groq', 'openrouter']
    );
    assert.equal(process.env.GEMINI_API_KEY, 'AIzaSyPersistGemini12345678');
    assert.equal(process.env.GROQ_API_KEY, 'gsk_persist_groq_1234567890');
    assert.equal(process.env.OPENROUTER_API_KEY, 'sk-or-v1-persist-12345678');

    const snapshot = getAllAiProviderConfigStatus(opts);
    const serialized = JSON.stringify(snapshot);
    for (const secret of [
      'AIzaSyPersistGemini12345678',
      'gsk_persist_groq_1234567890',
      'sk-or-v1-persist-12345678',
    ]) {
      assert.equal(serialized.includes(secret), false, `Secret ${secret} leaked in status snapshot`);
    }

    // Clear provider cleanly removes from both process.env and .env
    const clearedGroq = clearAiProviderCredentials('groq', opts);
    assert.equal(clearedGroq.configured, false);
    assert.equal(process.env.GROQ_API_KEY, undefined);
  } finally {
    restoreProviderEnv(prev);
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('getPersistenceEnvironmentInfo accurately distinguishes persistent local/desktop vs ephemeral container', () => {
  const prevKService = process.env.K_SERVICE;
  const prevKRevision = process.env.K_REVISION;
  const prevCloudRunJob = process.env.CLOUD_RUN_JOB;
  try {
    delete process.env.K_SERVICE;
    delete process.env.K_REVISION;
    delete process.env.CLOUD_RUN_JOB;

    const tmpInfo = getPersistenceEnvironmentInfo({
      appRootDir: path.join(os.tmpdir(), 'hce-tmp-ephemeral-check'),
    });
    assert.equal(tmpInfo.persistenceMode, 'ephemeral-container');
    assert.equal(tmpInfo.persistentAcrossRestarts, false);
    assert.ok(tmpInfo.warning && tmpInfo.warning.length > 0);

    process.env.K_SERVICE = 'test-cloud-run-service';
    const cloudInfo = getPersistenceEnvironmentInfo({
      appRootDir: '/app/applet',
      cwd: '/app/applet',
    });
    assert.equal(cloudInfo.persistenceMode, 'ephemeral-container');
    assert.equal(cloudInfo.persistentAcrossRestarts, false);

    delete process.env.K_SERVICE;
    const localInfo = getPersistenceEnvironmentInfo({
      appRootDir: '/app/applet',
      cwd: '/app/applet',
    });
    assert.equal(localInfo.persistenceMode, 'local-dotenv');
    assert.equal(localInfo.persistentAcrossRestarts, true);
  } finally {
    if (prevKService === undefined) delete process.env.K_SERVICE;
    else process.env.K_SERVICE = prevKService;
    if (prevKRevision === undefined) delete process.env.K_REVISION;
    else process.env.K_REVISION = prevKRevision;
    if (prevCloudRunJob === undefined) delete process.env.CLOUD_RUN_JOB;
    else process.env.CLOUD_RUN_JOB = prevCloudRunJob;
  }
});

test('testAiProviderConnection verifies all 3 providers across Connected, Authentication failed, Invalid configuration, Rate limited, and Provider unavailable', async () => {
  const prev = snapshotProviderEnv();
  clearAllProviderEnvVars();

  try {
    // 1. Missing credentials -> invalid_configuration for every provider
    for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
      const res = await testAiProviderConnection(pid);
      assert.equal(res.status, 'invalid_configuration');
      assert.equal(res.statusLabel, 'Invalid configuration');
      assert.equal(res.ok, false);
    }

    // Populate syntactically valid test values
    process.env.GEMINI_API_KEY = 'AIzaTestGeminiSecretValue12345';
    process.env.GROQ_API_KEY = 'gsk_test_groq_secret_12345678';
    process.env.OPENROUTER_API_KEY = 'sk-or-v1-test-openrouter-12345';

    // Connected checks + verify exact authenticated headers/URLs
    const seenRequests: Array<{ url: string; headers: Record<string, string> }> = [];
    const okFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seenRequests.push({ url, headers });

      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('api.groq.com')) {
        return new Response(JSON.stringify({ data: [{ id: 'llama-3.3-70b-versatile' }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('openrouter.ai/api/v1/auth/key')) {
        return new Response(JSON.stringify({ data: { label: 'default', usage: 0 } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
      const res = await testAiProviderConnection(pid, { fetchFn: okFetch });
      assert.equal(res.status, 'connected', `${pid} should be connected`);
      assert.equal(res.statusLabel, 'Connected');
      assert.equal(res.ok, true);
    }

    // Gemini uses x-goog-api-key header, never query parameter
    const gemReq = seenRequests.find((r) => r.url.includes('generativelanguage.googleapis.com'));
    assert.ok(gemReq);
    assert.equal(gemReq.url.includes(process.env.GEMINI_API_KEY!), false);
    assert.equal(gemReq.headers['x-goog-api-key'], process.env.GEMINI_API_KEY);

    // Groq uses Bearer token
    const groqReq = seenRequests.find((r) => r.url.includes('api.groq.com'));
    assert.ok(groqReq);
    assert.equal(groqReq.headers.Authorization, `Bearer ${process.env.GROQ_API_KEY}`);

    // OpenRouter uses authenticated /api/v1/auth/key with Bearer token
    const orReq = seenRequests.find((r) => r.url.includes('openrouter.ai'));
    assert.ok(orReq);
    assert.equal(orReq.headers.Authorization, `Bearer ${process.env.OPENROUTER_API_KEY}`);

    // Authentication failed (401) + secret scrubbing in upstream error message
    const authFailFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: {
            message: `Invalid key: ${process.env.GROQ_API_KEY} and ${process.env.GEMINI_API_KEY}`,
          },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
      const res = await testAiProviderConnection(pid, { fetchFn: authFailFetch });
      assert.equal(res.status, 'authentication_failed');
      assert.equal(res.statusLabel, 'Authentication failed');
      assert.equal(res.ok, false);
      assert.equal(res.message.includes(process.env.GROQ_API_KEY!), false);
      assert.equal(res.message.includes(process.env.GEMINI_API_KEY!), false);
    }

    // Rate limited (429)
    const rateLimitFetch: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: 'Too many requests' } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json' },
      });
    for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
      const res = await testAiProviderConnection(pid, { fetchFn: rateLimitFetch });
      assert.equal(res.status, 'rate_limited');
      assert.equal(res.statusLabel, 'Rate limited');
      assert.equal(res.ok, false);
    }

    // Provider unavailable (503 + network exception)
    const unavailFetch: typeof fetch = async () => new Response('Service Unavailable', { status: 503 });
    for (const pid of ['gemini', 'groq', 'openrouter'] as const) {
      const res = await testAiProviderConnection(pid, { fetchFn: unavailFetch });
      assert.equal(res.status, 'provider_unavailable');
      assert.equal(res.statusLabel, 'Provider unavailable');
      assert.equal(res.ok, false);
    }

    const netErrFetch: typeof fetch = async () => {
      throw new Error(`connect ECONNREFUSED using ${process.env.OPENROUTER_API_KEY}`);
    };
    const netRes = await testAiProviderConnection('openrouter', { fetchFn: netErrFetch });
    assert.equal(netRes.status, 'provider_unavailable');
    assert.equal(netRes.message.includes(process.env.OPENROUTER_API_KEY!), false);

    // redactProviderSecrets utility directly scrubs all credentials
    const scrubbed = redactProviderSecrets(
      `leak ${process.env.GEMINI_API_KEY} ${process.env.GROQ_API_KEY}`
    );
    assert.equal(scrubbed.includes(process.env.GEMINI_API_KEY!), false);
    assert.equal(scrubbed.includes(process.env.GROQ_API_KEY!), false);
  } finally {
    restoreProviderEnv(prev);
  }
});

test('HTTP /api/config/providers enforces auth + same-origin, persists across server restart, never leaks secrets, and keeps /api/config/gemini compatible', async () => {
  const prev = snapshotProviderEnv();
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-srv-providers-'));
  clearAllProviderEnvVars();

  let server1 = await startServer({
    port: 0,
    isProd: true,
    desktopMode: true,
    userDataDir,
  });

  const secrets = {
    gemini: 'AIzaSyServerTestGeminiKey123456',
    groq: 'gsk_server_test_groq_12345678',
    openrouter: 'sk-or-v1-server-test-12345678',
  };

  try {
    const base1 = `http://127.0.0.1:${server1.port}`;

    // Unauthenticated access must fail with 401
    const unauthGet = await fetch(`${base1}/api/config/providers`);
    assert.equal(unauthGet.status, 401);
    const unauthPost = await fetch(`${base1}/api/config/providers/gemini`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ GEMINI_API_KEY: secrets.gemini }),
    });
    assert.equal(unauthPost.status, 401);

    // Acquire session token
    const sessRes = await fetch(`${base1}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(sessRes.status, 200);
    const { token } = (await sessRes.json()) as { token: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // Cross-origin mutation must be blocked with 403
    const crossOriginPost = await fetch(`${base1}/api/config/providers/gemini`, {
      method: 'POST',
      headers: {
        ...authHeaders,
        Origin: 'https://malicious-site.example',
      },
      body: JSON.stringify({ GEMINI_API_KEY: secrets.gemini }),
    });
    assert.equal(crossOriginPost.status, 403);

    // Unconfigured test returns invalid_configuration (not Connected)
    const testMissing = await fetch(`${base1}/api/config/providers/groq/test`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert.equal(testMissing.status, 200);
    const testMissingJson = (await testMissing.json()) as {
      ok: boolean;
      result: { status: string; statusLabel: string; ok: boolean };
    };
    assert.equal(testMissingJson.result.status, 'invalid_configuration');
    assert.equal(testMissingJson.result.statusLabel, 'Invalid configuration');
    assert.equal(testMissingJson.result.ok, false);

    // Save all 3 providers
    const saveResponses = await Promise.all([
      fetch(`${base1}/api/config/providers/gemini`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ GEMINI_API_KEY: secrets.gemini }),
      }),
      fetch(`${base1}/api/config/providers/groq`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ GROQ_API_KEY: secrets.groq }),
      }),
      fetch(`${base1}/api/config/providers/openrouter`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ OPENROUTER_API_KEY: secrets.openrouter }),
      }),
    ]);

    for (const r of saveResponses) {
      assert.equal(r.status, 200);
      const bodyText = await r.text();
      for (const secret of Object.values(secrets)) {
        assert.equal(bodyText.includes(secret), false, 'Save response must never echo credentials');
      }
    }

    // Legacy /api/config/gemini still reports configured and hides key
    const legacyRes = await fetch(`${base1}/api/config/gemini`, { headers: authHeaders });
    assert.equal(legacyRes.status, 200);
    const legacyText = await legacyRes.text();
    assert.equal(legacyText.includes(secrets.gemini), false);
    assert.equal(JSON.parse(legacyText).configured, true);

    // Shut down server1, wipe process.env, and boot fresh server2 to prove disk persistence across restarts
    await server1.shutdown();
    clearAllProviderEnvVars();

    const server2 = await startServer({
      port: 0,
      isProd: true,
      desktopMode: true,
      userDataDir,
    });
    server1 = server2;
    const base2 = `http://127.0.0.1:${server2.port}`;

    const health2 = await fetch(`${base2}/api/health`);
    const health2Text = await health2.text();
    for (const secret of Object.values(secrets)) {
      assert.equal(health2Text.includes(secret), false);
    }
    const health2Json = JSON.parse(health2Text) as {
      geminiConfigured: boolean;
      configuredProviders: string[];
    };
    assert.equal(health2Json.geminiConfigured, true);
    assert.deepEqual(
      health2Json.configuredProviders.sort(),
      ['gemini', 'groq', 'openrouter']
    );

    const sess2 = await fetch(`${base2}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const { token: token2 } = (await sess2.json()) as { token: string };
    const status2 = await fetch(`${base2}/api/config/providers`, {
      headers: { Authorization: `Bearer ${token2}` },
    });
    const status2Text = await status2.text();
    for (const secret of Object.values(secrets)) {
      assert.equal(status2Text.includes(secret), false);
    }
    const status2Json = JSON.parse(status2Text) as {
      providers: Record<string, { configured: boolean }>;
    };
    assert.equal(status2Json.providers.gemini.configured, true);
    assert.equal(status2Json.providers.groq.configured, true);
    assert.equal(status2Json.providers.openrouter.configured, true);

    // Delete OpenRouter via API and verify state updates cleanly
    const delRes = await fetch(`${base2}/api/config/providers/openrouter`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token2}` },
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as {
      providers: Record<string, { configured: boolean }>;
    };
    assert.equal(delJson.providers.openrouter.configured, false);
    assert.equal(delJson.providers.gemini.configured, true);
  } finally {
    await server1.shutdown();
    restoreProviderEnv(prev);
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
