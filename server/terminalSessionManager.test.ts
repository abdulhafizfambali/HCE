import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { startServer } from '../server.ts';
import type { TerminalServerEvent } from './terminalSessionManager.ts';

interface WsHarness {
  ws: WebSocket;
  events: TerminalServerEvent[];
  waitFor(predicate: (ev: TerminalServerEvent) => boolean, timeoutMs?: number): Promise<TerminalServerEvent>;
  waitForOutput(regex: RegExp, timeoutMs?: number): Promise<string>;
  clearOutput(): void;
  getOutput(): string;
  send(payload: Record<string, unknown>): void;
  close(): Promise<void>;
}

function connectTerminalWs(url: string, headers?: Record<string, string>): Promise<WsHarness> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    const events: TerminalServerEvent[] = [];
    let outputBuf = '';
    const waiters: Array<{
      predicate: (ev: TerminalServerEvent) => boolean;
      resolve: (ev: TerminalServerEvent) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }> = [];

    ws.on('message', (raw) => {
      try {
        const ev = JSON.parse(raw.toString()) as TerminalServerEvent;
        events.push(ev);
        if (ev.type === 'output') {
          outputBuf += ev.data;
        }
        for (let i = waiters.length - 1; i >= 0; i--) {
          const w = waiters[i];
          if (w.predicate(ev)) {
            clearTimeout(w.timer);
            waiters.splice(i, 1);
            w.resolve(ev);
          }
        }
      } catch {
        // ignore malformed frames in test collector
      }
    });

    ws.once('open', () => {
      const harness: WsHarness = {
        ws,
        events,
        waitFor(predicate, timeoutMs = 8000) {
          const existing = events.find(predicate);
          if (existing) return Promise.resolve(existing);
          return new Promise((resWait, rejWait) => {
            const timer = setTimeout(() => {
              const idx = waiters.findIndex((item) => item.resolve === resWait);
              if (idx !== -1) waiters.splice(idx, 1);
              rejWait(new Error(`Timed out after ${timeoutMs}ms waiting for WS event. Output so far:\n${outputBuf}`));
            }, timeoutMs);
            waiters.push({ predicate, resolve: resWait, reject: rejWait, timer });
          });
        },
        async waitForOutput(regex, timeoutMs = 8000) {
          if (regex.test(outputBuf)) return outputBuf;
          await harness.waitFor((ev) => ev.type === 'output' && regex.test(outputBuf), timeoutMs);
          return outputBuf;
        },
        clearOutput() {
          outputBuf = '';
        },
        getOutput() {
          return outputBuf;
        },
        send(payload) {
          ws.send(JSON.stringify(payload));
        },
        close() {
          return new Promise<void>((resClose) => {
            if (ws.readyState === WebSocket.CLOSED) {
              resClose();
              return;
            }
            ws.once('close', () => resClose());
            ws.close();
          });
        },
      };
      resolve(harness);
    });

    ws.once('error', (err) => reject(err));
  });
}

test('Interactive PTY WebSocket terminal: environment diagnostics, pipes, cd CWD persistence, Python stdin, Ctrl+C, .venv, port detection, and security', async () => {
  const prevSecret = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'HCE_WS_PTY_TOP_SECRET_123';
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-ws-userdata-'));
  const localProjectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-ws-localproj-'));

  await fs.mkdir(path.join(localProjectDir, 'sub'), { recursive: true });
  await fs.writeFile(
    path.join(localProjectDir, 'interactive_prompt.py'),
    'name = input("ASK_NAME> ")\nprint(f"GREETED:{name}")\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(localProjectDir, 'srv.js'),
    [
      "const http = require('node:http');",
      "const s = http.createServer((_req, res) => { res.end('LIVE_PTY_SERVER_OK'); });",
      "s.listen(0, '127.0.0.1', () => {",
      "  const port = s.address().port;",
      "  console.log('Listening on http://127.0.0.1:' + port);",
      '});',
    ].join('\n'),
    'utf8'
  );

  const started = await startServer({
    port: 0,
    isProd: true,
    desktopMode: true,
    userDataDir,
  });

  try {
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const wsBaseUrl = `ws://127.0.0.1:${started.port}/api/terminal/ws`;

    // 1. Auth token
    const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const sessJson = (await sessRes.json()) as { token: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessJson.token}`,
    };

    // 2. Real host environment & honest Python diagnostics
    const envRes = await fetch(`${baseUrl}/api/terminal/environment`, { headers: authHeaders });
    assert.equal(envRes.status, 200);
    const envJson = (await envRes.json()) as {
      ok: boolean;
      platform: string;
      osLabel: string;
      executionMode: string;
      shells: Array<{ id: string }>;
      pythonDiagnostics: {
        available: boolean;
        pipAvailable: boolean;
        venvModuleAvailable: boolean;
      };
      toolchains: Record<string, { available: boolean }>;
    };
    assert.equal(envJson.ok, true);
    assert.equal(envJson.platform, process.platform);
    assert.equal(envJson.osLabel, 'Linux');
    assert.equal(envJson.executionMode, 'cloud-sandbox');
    assert.ok(envJson.shells.some((s) => s.id === 'bash'));
    assert.equal(envJson.toolchains.node.available, true);
    assert.equal(envJson.toolchains.git.available, true);
    assert.equal(envJson.pythonDiagnostics.available, true);
    assert.equal(envJson.pythonDiagnostics.venvModuleAvailable, true);
    // Honest absence check if pip is not installed on host Python
    assert.equal(typeof envJson.pythonDiagnostics.pipAvailable, 'boolean');

    // 3. Reject unauthenticated / invalid token WS & cross-origin WS
    const invalidCloseCode = await new Promise<number>((resolve) => {
      const badWs = new WebSocket(`${wsBaseUrl}?token=bad.token.value`);
      badWs.once('close', (code) => resolve(code));
    });
    assert.equal(invalidCloseCode, 4401);

    await assert.rejects(
      () => connectTerminalWs(`${wsBaseUrl}?token=${encodeURIComponent(sessJson.token)}`, { Origin: 'https://evil.example' }),
      /403|Unexpected server response/
    );

    // 4. Bind real local workspace directory
    const bindRes = await fetch(`${baseUrl}/api/terminal/local-workspace`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ directoryPath: localProjectDir }),
    });
    assert.equal(bindRes.status, 200);
    const bindJson = (await bindRes.json()) as { executionMode: string; localWorkspaceRoot: string };
    assert.equal(bindJson.executionMode, 'local');
    assert.equal(bindJson.localWorkspaceRoot, await fs.realpath(localProjectDir));

    // 5. Connect real interactive PTY WebSocket session
    const client = await connectTerminalWs(`${wsBaseUrl}?token=${encodeURIComponent(sessJson.token)}`);
    let createdSessionId = '';
    try {
      client.send({
        type: 'create',
        workspaceSessionKey: 'live-pty-suite',
        workspaceName: path.basename(localProjectDir),
        shellId: 'bash',
        cols: 120,
        rows: 32,
      });

      const readyEv = (await client.waitFor((ev) => ev.type === 'ready')) as Extract<
        TerminalServerEvent,
        { type: 'ready' }
      >;
      createdSessionId = readyEv.session.id;
      assert.equal(readyEv.session.executionMode, 'local');
      assert.equal(readyEv.session.ptyMode, 'python-pty');
      assert.equal(readyEv.session.relCwd, '');

      // Wait for initial prompt
      await client.waitFor((ev) => ev.type === 'prompt_done');
      client.clearOutput();

      // 5a. Secret isolation + real PTY + pipe test
      client.send({
        type: 'input',
        sessionId: createdSessionId,
        data: 'printf "z\\na\\nm\\n" | sort | tr "\\n" "," && node -e "console.log(\'KEY_PRESENT=\' + (\'GEMINI_API_KEY\' in process.env))"\r',
      });
      await client.waitForOutput(/KEY_PRESENT=false/);
      assert.match(client.getOutput(), /a,m,z,/);
      assert.equal(client.getOutput().includes('HCE_WS_PTY_TOP_SECRET_123'), false);

      // 5b. Resize TIOCSWINSZ check
      client.clearOutput();
      client.send({ type: 'resize', sessionId: createdSessionId, cols: 95, rows: 25 });
      await new Promise((r) => setTimeout(r, 120));
      client.send({
        type: 'input',
        sessionId: createdSessionId,
        data: 'stty size\r',
      });
      await client.waitForOutput(/25 95/);

      // 5c. Persistent CWD across commands
      client.clearOutput();
      client.send({ type: 'input', sessionId: createdSessionId, data: 'cd sub && pwd\r' });
      const stateEv = (await client.waitFor(
        (ev) => ev.type === 'state' && ev.session.relCwd === 'sub'
      )) as Extract<TerminalServerEvent, { type: 'state' }>;
      assert.equal(stateEv.session.relCwd, 'sub');
      await client.waitForOutput(/\/sub\r?\n/);

      client.clearOutput();
      client.send({ type: 'input', sessionId: createdSessionId, data: 'cd ..\r' });
      await client.waitFor((ev) => ev.type === 'state' && ev.session.relCwd === '');

      // 5d. Interactive stdin to Python input()
      client.clearOutput();
      client.send({ type: 'input', sessionId: createdSessionId, data: 'python3 interactive_prompt.py\r' });
      await client.waitForOutput(/ASK_NAME>/);
      client.send({ type: 'input', sessionId: createdSessionId, data: 'TamaleTech\r' });
      await client.waitForOutput(/GREETED:TamaleTech/);

      // 5e. Ctrl+C (SIGINT) interrupts blocking process without killing shell
      client.clearOutput();
      client.send({ type: 'input', sessionId: createdSessionId, data: 'sleep 30\r' });
      await new Promise((r) => setTimeout(r, 250));
      client.send({ type: 'signal', sessionId: createdSessionId, signal: 'SIGINT' });
      await new Promise((r) => setTimeout(r, 250));
      client.send({ type: 'input', sessionId: createdSessionId, data: 'echo SHELL_STILL_ALIVE\r' });
      await client.waitForOutput(/SHELL_STILL_ALIVE/);

      // 5f. Real Python venv creation & activation inside PTY + file creation synced back
      client.clearOutput();
      client.send({
        type: 'input',
        sessionId: createdSessionId,
        data: 'python3 -m venv --without-pip .venv && source .venv/bin/activate && python3 -c "import sys; print(\'VENV_ACTIVE=\' + sys.prefix)" && echo "created-in-pty" > pty_created.txt\r',
      });
      await client.waitForOutput(/VENV_ACTIVE=.*\/\.venv/);
      await client.waitFor((ev) => ev.type === 'state' && Boolean(ev.session.venvDir));

      const syncRes = await fetch(`${baseUrl}/api/terminal/sync`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ sessionId: createdSessionId }),
      });
      assert.equal(syncRes.status, 200);
      const syncJson = (await syncRes.json()) as {
        ok: boolean;
        updatedFiles: Array<{ path: string; content: string }>;
      };
      assert.equal(
        syncJson.updatedFiles.some((f) => f.path === 'pty_created.txt' && f.content.includes('created-in-pty')),
        true
      );
      // Confirm no double-nesting inside project directory
      assert.equal(syncJson.updatedFiles.some((f) => f.path.startsWith(path.basename(localProjectDir))), false);

      // 5g. Long-running dev server inside PTY emits port detection event and responds over HTTP
      client.clearOutput();
      client.send({ type: 'input', sessionId: createdSessionId, data: 'node srv.js\r' });
      const portsEv = (await client.waitFor((ev) => ev.type === 'ports' && ev.ports.length > 0)) as Extract<
        TerminalServerEvent,
        { type: 'ports' }
      >;
      const detectedPort = portsEv.ports[0].port;
      assert.ok(detectedPort > 0);
      const srvHttpRes = await fetch(`http://127.0.0.1:${detectedPort}/`);
      assert.equal(await srvHttpRes.text(), 'LIVE_PTY_SERVER_OK');

      // 5h. Kill session terminates PTY and listening dev server cleanly
      const delRes = await fetch(`${baseUrl}/api/terminal/sessions/${createdSessionId}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      assert.equal(delRes.status, 200);
      assert.equal(((await delRes.json()) as { killed: boolean }).killed, true);
      await assert.rejects(() => fetch(`http://127.0.0.1:${detectedPort}/`));
    } finally {
      await client.close();
    }

    // 6. Unbind local workspace returns to cloud-sandbox mode
    const unbindRes = await fetch(`${baseUrl}/api/terminal/local-workspace`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ directoryPath: '' }),
    });
    assert.equal(unbindRes.status, 200);
    assert.equal(((await unbindRes.json()) as { executionMode: string }).executionMode, 'cloud-sandbox');
  } finally {
    await started.shutdown();
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
    await fs.rm(userDataDir, { recursive: true, force: true });
    await fs.rm(localProjectDir, { recursive: true, force: true });
  }
});

test('POST /api/terminal/local-workspace rejects remote non-desktop sessions unless HCE_ALLOW_LOCAL_WORKSPACE=true', async () => {
  const prevAllow = process.env.HCE_ALLOW_LOCAL_WORKSPACE;
  delete process.env.HCE_ALLOW_LOCAL_WORKSPACE;
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-ws-remote-'));
  const started = await startServer({
    port: 0,
    isProd: true,
    desktopMode: false,
    userDataDir,
  });

  try {
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const { token } = (await sessRes.json()) as { token: string };

    // Simulate proxied remote request via x-forwarded-for so isLoopbackRequest returns false
    const denied = await fetch(`${baseUrl}/api/terminal/local-workspace`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'x-forwarded-for': '203.0.113.42',
      },
      body: JSON.stringify({ directoryPath: '/tmp' }),
    });
    assert.equal(denied.status, 403);
  } finally {
    await started.shutdown();
    if (prevAllow !== undefined) process.env.HCE_ALLOW_LOCAL_WORKSPACE = prevAllow;
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
