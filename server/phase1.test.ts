import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearGeminiApiKeyFromEnv,
  getGeminiConfigStatus,
  loadHceEnv,
  saveGeminiApiKeyToEnv,
} from './envConfig.ts';
import { buildSanitizedChildEnv } from './security.ts';
import {
  buildSafeSpawnCommand,
  detectInstalledToolchains,
  detectWorkspaceVenv,
  resolveExecutable,
  type FilesystemProbe,
} from './toolchain.ts';
import { killWorkspaceProcess, runWorkspaceCommand } from './terminalRunner.ts';
import { getChromeCandidates } from './uiSnapshot.ts';
import { startServer } from '../server.ts';

function makeMockFsProbe(files: Record<string, number>, dirs: Record<string, string[]> = {}): FilesystemProbe {
  const normalizedFiles = new Map<string, number>();
  for (const [k, v] of Object.entries(files)) {
    normalizedFiles.set(k.toLowerCase(), v);
  }
  const normalizedDirs = new Map<string, string[]>();
  for (const [k, v] of Object.entries(dirs)) {
    normalizedDirs.set(k.toLowerCase(), v);
  }
  return {
    async stat(targetPath: string) {
      const lower = targetPath.toLowerCase();
      if (normalizedFiles.has(lower)) {
        const size = normalizedFiles.get(lower)!;
        return {
          isFile: () => true,
          isDirectory: () => false,
          size,
        };
      }
      if (normalizedDirs.has(lower)) {
        return {
          isFile: () => false,
          isDirectory: () => true,
          size: 0,
        };
      }
      const err = new Error(`ENOENT: ${targetPath}`) as Error & { code: string };
      err.code = 'ENOENT';
      throw err;
    },
    async readdir(dirPath: string) {
      const found = normalizedDirs.get(dirPath.toLowerCase());
      if (!found) {
        const err = new Error(`ENOENT: ${dirPath}`) as Error & { code: string };
        err.code = 'ENOENT';
        throw err;
      }
      return found;
    },
  };
}

test('buildSanitizedChildEnv handles Windows PATH/Path, system vars, and strips secrets', () => {
  const winEnv = buildSanitizedChildEnv(
    'C:\\Users\\Dev\\AppData\\Local\\Temp\\hce-sandbox',
    {},
    {
      platform: 'win32',
      prependedPathEntries: ['C:\\proj\\.venv\\Scripts'],
      parentEnv: {
        Path: 'C:\\Python312;C:\\Program Files\\nodejs;"C:\\Program Files\\Git\\cmd"',
        SystemRoot: 'C:\\Windows',
        ComSpec: 'C:\\Windows\\System32\\cmd.exe',
        PATHEXT: '.COM;.EXE;.BAT;.CMD',
        LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local',
        GEMINI_API_KEY: 'super-secret-do-not-leak',
        GITHUB_CLIENT_SECRET: 'github-secret',
      },
    }
  );

  assert.equal(winEnv.GEMINI_API_KEY, undefined);
  assert.equal(winEnv.GITHUB_CLIENT_SECRET, undefined);
  assert.equal(winEnv.SystemRoot, 'C:\\Windows');
  assert.equal(winEnv.ComSpec, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(winEnv.GIT_CONFIG_GLOBAL, 'NUL');
  assert.ok(winEnv.PATH?.startsWith('C:\\proj\\.venv\\Scripts;'));
  assert.ok(winEnv.PATH?.includes('C:\\Python312'));
  assert.ok(winEnv.PATH?.includes('C:\\Program Files\\Git\\cmd'));
  assert.ok(winEnv.PATH?.includes('C:\\Windows\\System32'));
});

test('Windows toolchain resolver skips 0-byte WindowsApps stubs, finds official Python, prioritizes .venv, and wraps .cmd safely', async () => {
  const mockEnv: NodeJS.ProcessEnv = {
    PATH: 'C:\\Users\\Dev\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Program Files\\nodejs',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local',
    ProgramFiles: 'C:\\Program Files',
    SystemRoot: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
  };

  const fsProbe = makeMockFsProbe(
    {
      'C:\\Users\\Dev\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe': 0, // Store stub
      'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python\\Python312\\python.exe': 95000,
      'C:\\Program Files\\nodejs\\npm.cmd': 420,
      'C:\\Program Files\\nodejs\\node.exe': 65000000,
      'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js': 4000,
      'C:\\Work\\proj\\.venv\\Scripts\\python.exe': 95000,
    },
    {
      'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python': ['Python312'],
    }
  );

  // Without venv: skips 0-byte WindowsApps stub and resolves official Python312 install
  const pyHost = await resolveExecutable('python', {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.ok(pyHost);
  assert.equal(pyHost!.resolvedPath, 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python\\Python312\\python.exe');
  assert.equal(pyHost!.viaVenv, false);

  // python3 maps cleanly on Windows to python.exe
  const py3Host = await resolveExecutable('python3', {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.ok(py3Host);
  assert.equal(py3Host!.resolvedPath, 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Python\\Python312\\python.exe');

  // pip falls back cleanly to python.exe -m pip when standalone pip.exe is absent
  const pipHost = await resolveExecutable('pip', {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.ok(pipHost);
  assert.deepEqual(pipHost!.prependArgs, ['-m', 'pip']);

  // With workspace .venv present: prefers .venv\Scripts\python.exe
  const venvInfo = await detectWorkspaceVenv('C:\\Work\\proj', { platform: 'win32', fsProbe });
  assert.ok(venvInfo);
  assert.equal(venvInfo!.pythonBin, 'C:\\Work\\proj\\.venv\\Scripts\\python.exe');

  const pyVenv = await resolveExecutable('python', {
    platform: 'win32',
    env: mockEnv,
    sandboxRoot: 'C:\\Work\\proj',
    fsProbe,
  });
  assert.ok(pyVenv);
  assert.equal(pyVenv!.viaVenv, true);
  assert.equal(pyVenv!.resolvedPath, 'C:\\Work\\proj\\.venv\\Scripts\\python.exe');

  // npm.cmd uses node.exe + npm-cli.js directly without shell: true
  const npmResolved = await resolveExecutable('npm', {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.ok(npmResolved);
  assert.equal(npmResolved!.isBatchScript, true);
  const npmSpawn = await buildSafeSpawnCommand(npmResolved!, ['install'], {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.equal(npmSpawn.command, 'C:\\Program Files\\nodejs\\node.exe');
  assert.deepEqual(npmSpawn.args, [
    'C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js',
    'install',
  ]);

  // Generic .cmd batch wraps safely via ComSpec cmd.exe and rejects injection metacharacters
  const genericCmd = {
    resolvedPath: 'C:\\Tools\\custom.cmd',
    isBatchScript: true,
    viaVenv: false,
    source: 'path',
  };
  const safeBatch = await buildSafeSpawnCommand(genericCmd, ['--flag', 'hello world'], {
    platform: 'win32',
    env: mockEnv,
    fsProbe,
  });
  assert.equal(safeBatch.command, 'C:\\Windows\\System32\\cmd.exe');
  assert.equal(safeBatch.windowsVerbatimArguments, true);
  await assert.rejects(
    () =>
      buildSafeSpawnCommand(genericCmd, ['safe&calc.exe'], {
        platform: 'win32',
        env: mockEnv,
        fsProbe,
      }),
    /metacharacters/
  );
});

test('getChromeCandidates locates Windows Edge and Chrome binaries', () => {
  const winCandidates = getChromeCandidates('win32', {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\Users\\Dev\\AppData\\Local',
  });
  assert.ok(winCandidates.some((c) => c.endsWith('\\chrome.exe')));
  assert.ok(winCandidates.some((c) => c.endsWith('\\msedge.exe')));
});

test('envConfig ignores placeholders, persists GEMINI_API_KEY safely, and never leaks key in status', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-env-test-'));
  try {
    delete process.env.GEMINI_API_KEY;
    await fs.writeFile(path.join(tmpRoot, '.env'), 'GEMINI_API_KEY="MY_GEMINI_API_KEY"\n', 'utf8');

    const loadedPlaceholder = loadHceEnv({ appRootDir: tmpRoot, cwd: tmpRoot });
    assert.equal(loadedPlaceholder.geminiConfigured, false);
    assert.equal(getGeminiConfigStatus({ appRootDir: tmpRoot, cwd: tmpRoot }).configured, false);

    assert.throws(
      () => saveGeminiApiKeyToEnv('MY_GEMINI_API_KEY', { appRootDir: tmpRoot, cwd: tmpRoot }),
      /placeholder/
    );

    const saved = saveGeminiApiKeyToEnv('AIzaTestValidKey1234567890', {
      appRootDir: tmpRoot,
      cwd: tmpRoot,
    });
    assert.equal(saved.configured, true);
    assert.equal(saved.source, 'dotenv');
    assert.equal(JSON.stringify(saved).includes('AIzaTestValidKey1234567890'), false);

    // Reload from disk in fresh state
    delete process.env.GEMINI_API_KEY;
    const reloaded = loadHceEnv({ appRootDir: tmpRoot, cwd: tmpRoot });
    assert.equal(reloaded.geminiConfigured, true);
    assert.equal(process.env.GEMINI_API_KEY, 'AIzaTestValidKey1234567890');

    const cleared = clearGeminiApiKeyFromEnv({ appRootDir: tmpRoot, cwd: tmpRoot });
    assert.equal(cleared.configured, false);
    assert.equal(process.env.GEMINI_API_KEY, undefined);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    await fs.rm(tmpRoot, { recursive: true, force: true });
  }
});

test('persistent terminal sandbox preserves .venv/artifacts across runs and compiles+runs C++ when g++ is installed', async () => {
  const sessionId = `persist-test-${Date.now()}`;
  // First command creates a marker inside .hce-bin and .venv to verify persistence across subsequent calls
  const step1 = await runWorkspaceCommand({
    sessionId,
    workspaceName: 'PersistProj',
    command: 'python3 prep.py',
    cwd: '',
    files: [
      {
        path: 'prep.py',
        content: [
          'import os',
          'os.makedirs(".venv/lib", exist_ok=True)',
          'with open(".venv/lib/pkg.txt", "w") as f:',
          '    f.write("installed-pkg-v1")',
          'print("PREP_OK")',
        ].join('\n'),
      },
    ],
    folders: [],
  });
  assert.equal(step1.exitCode, 0);
  assert.match(step1.stdout, /PREP_OK/);

  // Second command verifies .venv marker persisted even when files array only holds reader.py
  const step2 = await runWorkspaceCommand({
    sessionId,
    workspaceName: 'PersistProj',
    command: 'python3 reader.py',
    cwd: '',
    files: [
      {
        path: 'reader.py',
        content: [
          'with open(".venv/lib/pkg.txt") as f:',
          '    print("PERSISTED=" + f.read().strip())',
        ].join('\n'),
      },
    ],
    folders: [],
  });
  assert.equal(step2.exitCode, 0);
  assert.match(step2.stdout, /PERSISTED=installed-pkg-v1/);

  // Real C++ compile & execute check if g++ is present on this host
  const tc = await detectInstalledToolchains();
  if (tc.toolchains['g++']?.available) {
    const cppRes = await runWorkspaceCommand({
      sessionId: `${sessionId}-cpp`,
      workspaceName: 'CppProj',
      command: 'g++ "main.cpp" -o ".hce-bin/main" && ".hce-bin/main"',
      cwd: '',
      files: [
        {
          path: 'main.cpp',
          content: '#include <iostream>\nint main() { std::cout << "CPP_SUM=" << (21 + 21) << std::endl; return 0; }\n',
        },
      ],
      folders: [],
    });
    assert.equal(cppRes.exitCode, 0);
    assert.match(cppRes.stdout, /CPP_SUM=42/);
  }
});

test('startServer supports desktopMode loopback binding, Gemini config API, streaming terminal, and process kill', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-srv-userdata-'));
  delete process.env.GEMINI_API_KEY;

  const started = await startServer({
    port: 0,
    isProd: true,
    desktopMode: true,
    userDataDir,
  });

  try {
    assert.equal(started.host, '127.0.0.1');
    assert.ok(started.port > 0);
    const baseUrl = `http://127.0.0.1:${started.port}`;

    // Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as { ok: boolean; geminiConfigured: boolean };
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.geminiConfigured, false);

    // Acquire session token
    const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(sessRes.status, 200);
    const sessJson = (await sessRes.json()) as { token: string };
    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${sessJson.token}`,
    };

    // Save Gemini API key via API and verify it is never echoed back
    const saveRes = await fetch(`${baseUrl}/api/config/gemini`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ apiKey: 'AIzaSyIntegrationTestKey123456' }),
    });
    assert.equal(saveRes.status, 200);
    const saveText = await saveRes.text();
    assert.equal(saveText.includes('AIzaSyIntegrationTestKey123456'), false);
    const saveParsed = JSON.parse(saveText) as { configured: boolean; source: string };
    assert.equal(saveParsed.configured, true);

    const statusRes = await fetch(`${baseUrl}/api/config/gemini`, { headers: authHeaders });
    const statusText = await statusRes.text();
    assert.equal(statusText.includes('AIzaSyIntegrationTestKey123456'), false);
    assert.equal(JSON.parse(statusText).configured, true);

    // Toolchain status
    const tcRes = await fetch(`${baseUrl}/api/toolchain/status`, { headers: authHeaders });
    assert.equal(tcRes.status, 200);
    const tcJson = (await tcRes.json()) as { ok: boolean; toolchains: Record<string, { available: boolean }> };
    assert.equal(tcJson.ok, true);
    assert.equal(tcJson.toolchains.node.available, true);

    // Streaming NDJSON terminal execution
    const streamRes = await fetch(`${baseUrl}/api/terminal/exec`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: 'stream-term',
        workspaceName: 'StreamProj',
        command: 'python3 m.py',
        cwd: '',
        stream: true,
        files: [{ path: 'm.py', content: 'print("STREAM_LINE_1")\nprint("STREAM_LINE_2")\n' }],
        folders: [],
      }),
    });
    assert.equal(streamRes.status, 200);
    const streamBody = await streamRes.text();
    assert.match(streamBody, /STREAM_LINE_1/);
    assert.match(streamBody, /"type":"done"/);

    // Long-running process cancellation via /api/terminal/kill
    const killPromise = fetch(`${baseUrl}/api/terminal/exec`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: 'kill-term',
        workspaceName: 'KillProj',
        command: 'python3 sleeper.py',
        cwd: '',
        stream: true,
        timeoutMs: 30_000,
        files: [
          {
            path: 'sleeper.py',
            content: 'import time\nprint("SLEEP_STARTED", flush=True)\ntime.sleep(20)\n',
          },
        ],
        folders: [],
      }),
    });

    // Wait briefly for child process to spawn, then kill
    await new Promise((r) => setTimeout(r, 350));
    const stopRes = await fetch(`${baseUrl}/api/terminal/kill`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ sessionId: 'kill-term' }),
    });
    assert.equal(stopRes.status, 200);
    const stopJson = (await stopRes.json()) as { ok: boolean; killed: boolean };
    assert.equal(stopJson.killed, true);

    const killedExecRes = await killPromise;
    const killedExecText = await killedExecRes.text();
    assert.match(killedExecText, /"killed":true/);

    // Verify killWorkspaceProcess is a safe no-op once process already stopped
    const noopKill = await killWorkspaceProcess('nonexistent:sess');
    assert.equal(noopKill.killed, false);
  } finally {
    await started.shutdown();
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
