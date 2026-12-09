import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCommandSensitivity,
  parseCommandSegments,
  resolveConfinedWorkspacePath,
  runWorkspaceCommand,
  validateArgsForSandbox,
} from './terminalRunner.ts';

test('parseCommandSegments parses quotes, redirection, ; and && chaining while rejecting raw shell injection operators', () => {
  const parsed = parseCommandSegments('python3 -c "print(2+2)" && echo "done" > out.txt; dir');
  assert.equal(parsed.length, 3);
  assert.equal(parsed[0].cmd, 'python3');
  assert.deepEqual(parsed[0].args, ['-c', 'print(2+2)']);
  assert.equal(parsed[1].cmd, 'echo');
  assert.deepEqual(parsed[1].redirectOut, { path: 'out.txt', append: false });
  assert.equal(parsed[2].cmd, 'ls');

  assert.throws(() => parseCommandSegments('echo `whoami`'), /Unsupported shell operator/);
  assert.throws(() => parseCommandSegments('ls | grep foo'), /Unsupported shell operator/);
});

test('validateArgsForSandbox blocks inline Python/Node flags, dangerous find flags, git path overrides, and traversal', () => {
  const root = path.join(os.tmpdir(), 'hce-arg-check');
  // Inline Python blocked
  assert.throws(() => validateArgsForSandbox('python3', ['-c', 'import os'], root, root), /Inline/);
  assert.throws(() => validateArgsForSandbox('python', ['-ic', 'print(1)'], root, root), /Inline/);
  assert.throws(() => validateArgsForSandbox('python3', ['-m', 'http.server'], root, root), /allowlist/);
  assert.doesNotThrow(() => validateArgsForSandbox('python3', ['-m', 'pytest', 'tests'], root, root));

  // Inline / preload Node blocked
  assert.throws(() => validateArgsForSandbox('node', ['-e', 'process.exit(1)'], root, root), /Inline/);
  assert.throws(() => validateArgsForSandbox('node', ['--eval=console.log(1)'], root, root), /Inline/);
  assert.throws(() => validateArgsForSandbox('node', ['-r', './hook.js', 'app.js'], root, root), /preload|Inline/);

  // Dangerous find flags & git directory escape flags blocked
  assert.throws(() => validateArgsForSandbox('find', ['.', '-delete'], root, root), /find flags/);
  assert.throws(() => validateArgsForSandbox('find', ['.', '-exec', 'rm', '{}', ';'], root, root), /find flags/);
  assert.throws(() => validateArgsForSandbox('git', ['-C', '/etc', 'status'], root, root), /Restricted git flag/);
  assert.throws(() => validateArgsForSandbox('git', ['status', '--git-dir=/etc'], root, root), /Restricted git flag/);

  // --flag=path traversal blocked
  assert.throws(() => validateArgsForSandbox('grep', ['foo', '--file=../../etc/passwd'], root, root), /escapes the project root/);
});

test('classifyCommandSensitivity distinguishes read-only inspection from mutating or executable commands', () => {
  assert.equal(classifyCommandSensitivity('ls -la && git status').requiresApproval, false);
  assert.equal(classifyCommandSensitivity('cat README.md && wc -l src/app.ts').requiresApproval, false);

  assert.equal(classifyCommandSensitivity('rm -rf dist').requiresApproval, true);
  assert.equal(classifyCommandSensitivity('echo hi > note.txt').requiresApproval, true);
  assert.equal(classifyCommandSensitivity('python3 app.py').requiresApproval, true);
  assert.equal(classifyCommandSensitivity('node script.js').requiresApproval, true);
  assert.equal(classifyCommandSensitivity('git push').requiresApproval, true);
});

test('resolveConfinedWorkspacePath blocks paths outside project root', () => {
  assert.throws(() => resolveConfinedWorkspacePath('/tmp/proj', '../etc/passwd'), /escapes project root/);
  assert.throws(() => resolveConfinedWorkspacePath('/tmp/proj', '/etc/passwd'), /Absolute paths/);
});

test('runWorkspaceCommand strips parent secrets from Python/Node child env and blocks symlinks', async () => {
  const prevSecret = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'HCE_PARENT_SECRET_SHOULD_NOT_LEAK';
  try {
    const pyRes = await runWorkspaceCommand({
      sessionId: 'test-env-isolation',
      workspaceName: 'EnvIsolation',
      command: 'python3 check_env.py && node check_env.mjs',
      cwd: '',
      files: [
        {
          path: 'check_env.py',
          content: 'import os\nprint("PY_HAS_KEY=" + str("GEMINI_API_KEY" in os.environ))\n',
        },
        {
          path: 'check_env.mjs',
          content: 'console.log("NODE_HAS_KEY=" + String("GEMINI_API_KEY" in process.env));\n',
        },
      ],
      folders: [],
    });
    assert.equal(pyRes.exitCode, 0);
    assert.match(pyRes.stdout, /PY_HAS_KEY=False/);
    assert.match(pyRes.stdout, /NODE_HAS_KEY=false/);

    // Verify inline python3 -c fails in full runner
    await assert.rejects(
      () =>
        runWorkspaceCommand({
          sessionId: 'test-inline-block',
          workspaceName: 'EnvIsolation',
          command: 'python3 -c "print(123)"',
          cwd: '',
          files: [],
          folders: [],
        }),
      /Inline/
    );
  } finally {
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
  }

  // Symlink escape detection inside sandbox (created during execution then read)
  const symRes = await runWorkspaceCommand({
    sessionId: 'test-symlink-escape',
    workspaceName: 'SymProj',
    command: 'python3 make_sym.py && cat leak.txt',
    cwd: '',
    files: [
      {
        path: 'make_sym.py',
        content: 'import os\nif os.path.lexists("leak.txt"): os.unlink("leak.txt")\nos.symlink("/etc/hosts", "leak.txt")\n',
      },
    ],
    folders: [],
  });
  assert.notEqual(symRes.exitCode, 0);
  assert.match(symRes.stderr, /Symbolic links|escapes/);
});

test('runWorkspaceCommand executes python3 from project root and syncs newly created files', async () => {
  const result = await runWorkspaceCommand({
    sessionId: 'test-session-py',
    workspaceName: 'MyPyProject',
    command: 'pwd && python3 app.py',
    cwd: '',
    files: [
      {
        path: 'app.py',
        content: 'print("hello from python")\nwith open("result.txt", "w") as f:\n    f.write("42")\n',
      },
    ],
    folders: [],
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /\/MyPyProject/);
  assert.match(result.stdout, /hello from python/);
  assert.equal(result.updatedFiles.some((f) => f.path === 'result.txt' && f.content === '42'), true);
});

test('runWorkspaceCommand supports command aliases (cls, dir) and git add/commit/branch', async () => {
  const clsRes = await runWorkspaceCommand({
    sessionId: 'test-alias-cls',
    workspaceName: 'TestProj',
    command: 'cls',
    cwd: '',
    files: [],
    folders: [],
  });
  assert.equal(clsRes.exitCode, 0);
  assert.equal(clsRes.clear, true);

  const gitRes = await runWorkspaceCommand({
    sessionId: 'test-git-cli',
    workspaceName: 'TestProj',
    command: 'git add . && git commit -m "Initial commit"',
    cwd: '',
    files: [{ path: 'README.md', content: '# Updated' }],
    folders: [],
    gitContext: {
      repoUrl: 'https://github.com/example/repo',
      branch: 'main',
      originalContents: { 'README.md': '# Old' },
    },
  });
  assert.equal(gitRes.exitCode, 0);
  assert.equal(gitRes.gitCommitCreated?.message, 'Initial commit');
  assert.deepEqual(gitRes.gitCommitCreated?.committedPaths, ['README.md']);
});
