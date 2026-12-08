import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCommandSegments,
  resolveConfinedWorkspacePath,
  runWorkspaceCommand,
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

test('resolveConfinedWorkspacePath blocks paths outside project root', () => {
  assert.throws(() => resolveConfinedWorkspacePath('/tmp/proj', '../etc/passwd'), /escapes project root/);
  assert.throws(() => resolveConfinedWorkspacePath('/tmp/proj', '/etc/passwd'), /Absolute paths/);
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

test('runWorkspaceCommand supports VS Code aliases (cls, dir) and git add/commit/branch', async () => {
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
