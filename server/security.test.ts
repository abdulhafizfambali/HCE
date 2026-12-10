import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSanitizedChildEnv,
  createRateLimiter,
  isSameOriginOrNonBrowser,
  issueScopedToken,
  issueSessionToken,
  validateWorkspaceRelativePath,
  verifyScopedToken,
  verifySessionToken,
} from './security.ts';
import {
  ACTIVE_HCE_TOOLS,
  ACTIVE_HCE_TOOL_DECLARATIONS,
  HCE_TOOL_REGISTRY_BY_NAME,
  getToolDefinition,
} from './toolRegistry.ts';
import { buildDeliverablePackage, type DeliverableTarget } from './appBuilder.ts';

test('session and scoped tokens reject tampering, wrong type, and expiration', () => {
  const sess = issueSessionToken('sid-alpha', 60_000);
  const verified = verifySessionToken(sess.token);
  assert.ok(verified);
  assert.equal(verified!.sid, 'sid-alpha');

  // Tampered signature or payload
  const [payloadPart, sigPart] = sess.token.split('.');
  const tampered = `${payloadPart}.${sigPart.slice(0, -1)}${sigPart.endsWith('a') ? 'b' : 'a'}`;
  assert.equal(verifySessionToken(tampered), null);

  // Scoped token isolation
  const previewTok = issueScopedToken({ typ: 'preview', sid: 'sid-alpha', previewId: 'deadbeef01234567' });
  assert.equal(verifySessionToken(previewTok), null);
  assert.equal(verifyScopedToken(previewTok, 'download'), null);
  const verifiedPreview = verifyScopedToken(previewTok, 'preview');
  assert.ok(verifiedPreview);
  assert.equal(verifiedPreview!.previewId, 'deadbeef01234567');

  // Expired token rejected
  const expired = issueSessionToken('sid-expired', -1000);
  assert.equal(verifySessionToken(expired.token), null);
});

test('isSameOriginOrNonBrowser enforces host matching for browser Origin/Referer', () => {
  const mkReq = (headers: Record<string, string>) =>
    ({
      headers,
      get(name: string) {
        return headers[name.toLowerCase()];
      },
    }) as never;

  assert.equal(
    isSameOriginOrNonBrowser(mkReq({ host: 'localhost:3000', origin: 'http://localhost:3000' })),
    true
  );
  assert.equal(
    isSameOriginOrNonBrowser(mkReq({ host: 'localhost:3000', origin: 'https://evil.example.com' })),
    false
  );
  assert.equal(
    isSameOriginOrNonBrowser(
      mkReq({ host: 'hce.example.com', referer: 'https://evil.example.com/attack.html' })
    ),
    false
  );
  assert.equal(
    isSameOriginOrNonBrowser(
      mkReq({ host: 'hce.example.com', referer: 'https://hce.example.com/index.html' })
    ),
    true
  );
});

test('createRateLimiter enforces quota and emits 429 + Retry-After', () => {
  const limiter = createRateLimiter({ windowMs: 60_000, max: 2, keyPrefix: 'test-rl' });
  const responses: Array<{ statusCode: number; headers: Record<string, string> }> = [];

  for (let i = 0; i < 3; i++) {
    let nextCalled = false;
    const headers: Record<string, string> = {};
    let statusCode = 200;
    const req = {
      hceSession: { typ: 'session', sid: 'rl-user-1', iat: Date.now(), exp: Date.now() + 10000 },
      ip: '127.0.0.1',
      socket: { remoteAddress: '127.0.0.1' },
    } as never;
    const res = {
      setHeader(k: string, v: string) {
        headers[k] = v;
      },
      status(code: number) {
        statusCode = code;
        return {
          json() {
            return res;
          },
        };
      },
    } as never;
    limiter(req, res, () => {
      nextCalled = true;
    });
    responses.push({ statusCode: nextCalled ? 200 : statusCode, headers });
  }

  assert.equal(responses[0].statusCode, 200);
  assert.equal(responses[1].statusCode, 200);
  assert.equal(responses[2].statusCode, 429);
  assert.ok(Number(responses[2].headers['Retry-After']) >= 1);
});

test('validateWorkspaceRelativePath blocks traversal, absolute paths, drives, and control characters', () => {
  assert.deepEqual(validateWorkspaceRelativePath('src/app/main.ts'), {
    ok: true,
    path: 'src/app/main.ts',
  });
  assert.equal(validateWorkspaceRelativePath('../etc/passwd').ok, false);
  assert.equal(validateWorkspaceRelativePath('src/../../secret').ok, false);
  assert.equal(validateWorkspaceRelativePath('/etc/passwd').ok, false);
  assert.equal(validateWorkspaceRelativePath('C:\\Windows\\System32').ok, false);
  assert.equal(validateWorkspaceRelativePath('bad\0file.txt').ok, false);
  assert.equal(validateWorkspaceRelativePath('bad\nfile.txt').ok, false);
});

test('buildSanitizedChildEnv strips sensitive parent environment variables', () => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGithub = process.env.GITHUB_CLIENT_SECRET;
  const prevSession = process.env.HCE_SESSION_SECRET;
  try {
    process.env.GEMINI_API_KEY = 'secret-gemini-key-test';
    process.env.GITHUB_CLIENT_SECRET = 'secret-github-test';
    process.env.HCE_SESSION_SECRET = 'secret-session-test';

    const childEnv = buildSanitizedChildEnv('/tmp/hce-sandbox');
    assert.equal(childEnv.GEMINI_API_KEY, undefined);
    assert.equal(childEnv.GITHUB_CLIENT_SECRET, undefined);
    assert.equal(childEnv.HCE_SESSION_SECRET, undefined);
    assert.equal(childEnv.HOME, '/tmp/hce-sandbox');
    assert.equal(childEnv.NODE_OPTIONS, '');
    assert.equal(childEnv.PYTHONNOUSERSITE, '1');
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGithub === undefined) delete process.env.GITHUB_CLIENT_SECRET;
    else process.env.GITHUB_CLIENT_SECRET = prevGithub;
    if (prevSession === undefined) delete process.env.HCE_SESSION_SECRET;
    else process.env.HCE_SESSION_SECRET = prevSession;
  }
});

test('toolRegistry exposes unified non-conflicting definitions matching active tools', () => {
  assert.equal(ACTIVE_HCE_TOOLS.length, 42);
  assert.equal(ACTIVE_HCE_TOOL_DECLARATIONS.length, ACTIVE_HCE_TOOLS.length);
  assert.equal(HCE_TOOL_REGISTRY_BY_NAME.size, ACTIVE_HCE_TOOLS.length);

  for (const tool of ACTIVE_HCE_TOOLS) {
    assert.ok(tool.declaration.name);
    assert.equal(getToolDefinition(tool.declaration.name!)?.declaration.name, tool.declaration.name);
  }
  const runShell = getToolDefinition('run_shell_command');
  assert.ok(runShell);
  assert.equal(runShell!.permission, 'approval_required');
});

test('buildDeliverablePackage rejects invalid targets, malicious paths, and unsafe package IDs', async () => {
  const badTargetRes = await buildDeliverablePackage({
    filesMap: new Map([['index.html', '<h1>Hi</h1>']]),
    target: 'malicious-target' as unknown as DeliverableTarget,
    appName: 'App',
  });
  assert.equal(badTargetRes.ok, false);

  const badPathRes = await buildDeliverablePackage({
    filesMap: new Map([['../../etc/passwd', 'root:x:0:0']]),
    target: 'source-zip',
    appName: 'App',
  });
  assert.equal(badPathRes.ok, false);

  const badPkgRes = await buildDeliverablePackage({
    filesMap: new Map([['index.html', '<!doctype html><html><head><title>A</title></head><body>ok</body></html>']]),
    target: 'android-apk',
    appName: 'App',
    packageId: 'com.evil;rm -rf /',
  });
  assert.equal(badPkgRes.ok, false);
});
