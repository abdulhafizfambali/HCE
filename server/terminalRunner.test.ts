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

test('runWorkspaceCommand (callerContext=human) executes real shell pipelines, inline node/python3, real git, and strips secrets', async () => {
  const prevSecret = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'HCE_HUMAN_TEST_SECRET_DO_NOT_LEAK';
  const sessionId = `human-exec-${Date.now()}`;
  try {
    // 1. Real pipes and redirection + inline node/python3
    const pipeRes = await runWorkspaceCommand({
      sessionId,
      workspaceName: 'HumanShellProj',
      callerContext: 'human',
      command: 'printf "banana\\napple\\ncherry\\n" | sort > sorted.txt && cat sorted.txt',
      cwd: '',
      files: [],
      folders: [],
    });
    assert.equal(pipeRes.exitCode, 0);
    assert.equal(pipeRes.executionMode, 'cloud-sandbox');
    assert.match(pipeRes.stdout, /apple\s+banana\s+cherry/);
    assert.equal(
      pipeRes.updatedFiles.some((f) => f.path === 'sorted.txt' && f.content.includes('apple')),
      true
    );

    const inlineRes = await runWorkspaceCommand({
      sessionId,
      workspaceName: 'HumanShellProj',
      callerContext: 'human',
      command: 'node -e "console.log(21*2)" && python3 -c "print(\'PY_INLINE_OK\')"',
      cwd: '',
      files: [],
      folders: [],
    });
    assert.equal(inlineRes.exitCode, 0);
    assert.match(inlineRes.stdout, /42/);
    assert.match(inlineRes.stdout, /PY_INLINE_OK/);

    // 2. Real env output strips GEMINI_API_KEY while preserving shell context
    const envRes = await runWorkspaceCommand({
      sessionId,
      workspaceName: 'HumanShellProj',
      callerContext: 'human',
      command: 'env',
      cwd: '',
      files: [],
      folders: [],
    });
    assert.equal(envRes.exitCode, 0);
    assert.equal(envRes.stdout.includes('HCE_HUMAN_TEST_SECRET_DO_NOT_LEAK'), false);
    assert.match(envRes.stdout, /TERM_PROGRAM=HafizCodeEditor/);

    // 3. Real git binary works in human shell without fake commit stubs
    const gitRealRes = await runWorkspaceCommand({
      sessionId,
      workspaceName: 'HumanShellProj',
      callerContext: 'human',
      command: 'git --version && git init -q && git status -s',
      cwd: '',
      files: [],
      folders: [],
    });
    assert.equal(gitRealRes.exitCode, 0);
    assert.match(gitRealRes.stdout, /git version/);

    // 4. Non-existent cwd does NOT create phantom folders; resets cleanly to root
    const badCwdRes = await runWorkspaceCommand({
      sessionId,
      workspaceName: 'HumanShellProj',
      callerContext: 'human',
      command: 'pwd',
      cwd: 'nonexistent-folder',
      files: [],
      folders: [],
    });
    assert.equal(badCwdRes.exitCode, 0);
    assert.equal(badCwdRes.newCwd, '');
    assert.equal(badCwdRes.stdout.trim().endsWith('/HumanShellProj'), true);
  } finally {
    if (prevSecret === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevSecret;
  }
});

test('runWorkspaceCommand executes directly in localWorkspaceRoot on disk without cloud-sandbox copying', async () => {
  const fs = await import('node:fs/promises');
  const tmpLocal = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-local-root-'));
  try {
    await fs.writeFile(path.join(tmpLocal, 'hello.js'), 'console.log("LOCAL_DISK_OK");\n', 'utf8');
    const res = await runWorkspaceCommand({
      sessionId: `local-exec-${Date.now()}`,
      workspaceName: path.basename(tmpLocal),
      localWorkspaceRoot: tmpLocal,
      callerContext: 'human',
      command: 'pwd && node hello.js && echo "from-local" > created.txt',
      cwd: '',
      files: [],
      folders: [],
    });
    assert.equal(res.exitCode, 0);
    assert.equal(res.executionMode, 'local');
    assert.match(res.stdout, /LOCAL_DISK_OK/);
    const createdOnDisk = await fs.readFile(path.join(tmpLocal, 'created.txt'), 'utf8');
    assert.equal(createdOnDisk.trim(), 'from-local');
  } finally {
    await fs.rm(tmpLocal, { recursive: true, force: true });
  }
});
