import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  collectWorkspaceFromDirectory,
  listGitHubRepositories,
  parseGitHubRepoUrl,
  pullGitHubRepository,
  resolveConfinedPath,
} from './gitWorkspace.ts';

test('parseGitHubRepoUrl accepts HTTPS, SSH, tree branch URLs, and owner/repo shorthand', () => {
  const full = parseGitHubRepoUrl('https://github.com/octocat/Hello-World.git', 'main');
  assert.equal(full.owner, 'octocat');
  assert.equal(full.repo, 'Hello-World');
  assert.equal(full.cloneUrl, 'https://github.com/octocat/Hello-World.git');
  assert.equal(full.branch, 'main');

  const short = parseGitHubRepoUrl('expressjs/express');
  assert.equal(short.cloneUrl, 'https://github.com/expressjs/express.git');

  const ssh = parseGitHubRepoUrl('git@github.com:hafiz/my-app.git');
  assert.equal(ssh.owner, 'hafiz');
  assert.equal(ssh.repo, 'my-app');
  assert.equal(ssh.cloneUrl, 'https://github.com/hafiz/my-app.git');

  const treeUrl = parseGitHubRepoUrl('https://github.com/hafiz/my-app/tree/feature-auth');
  assert.equal(treeUrl.owner, 'hafiz');
  assert.equal(treeUrl.repo, 'my-app');
  assert.equal(treeUrl.branch, 'feature-auth');
});

test('parseGitHubRepoUrl rejects non-HTTPS, non-github hosts, and traversal/flag inputs', () => {
  assert.throws(() => parseGitHubRepoUrl('http://github.com/a/b'), /HTTPS/);
  assert.throws(() => parseGitHubRepoUrl('https://127.0.0.1/a/b'), /github\.com/);
  assert.throws(() => parseGitHubRepoUrl('https://evil.example/a/b'), /github\.com/);
  assert.throws(() => parseGitHubRepoUrl('https://github.com/../etc/passwd'), /unsupported/);
  assert.throws(() => parseGitHubRepoUrl('https://github.com/a/b', '--upload-pack=evil'), /Invalid branch/);
  assert.equal(typeof pullGitHubRepository, 'function');
});

test('listGitHubRepositories rejects empty or malformed tokens', async () => {
  await assert.rejects(() => listGitHubRepositories(''), /valid GitHub token/);
  await assert.rejects(() => listGitHubRepositories('tok\nbad'), /valid GitHub token/);
});

test('resolveConfinedPath prevents directory traversal outside workspace root', () => {
  const base = path.resolve('/tmp/hce-test-root');
  assert.equal(resolveConfinedPath(base, 'src/main.py'), path.join(base, 'src/main.py'));
  assert.throws(() => resolveConfinedPath(base, '../outside.txt'), /escapes workspace/);
});

test('collectWorkspaceFromDirectory uses BFS so public HTML/CSS/JS load before deep vendor trees', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-bfs-test-'));
  try {
    await fs.mkdir(path.join(tmpDir, 'Git', 'mingw64', 'share'), { recursive: true });
    for (let i = 0; i < 15; i++) {
      await fs.writeFile(
        path.join(tmpDir, 'Git', 'mingw64', 'share', `vendor_${i}.txt`),
        `vendor ${i}`
      );
    }
    await fs.mkdir(path.join(tmpDir, 'public'), { recursive: true });
    await fs.writeFile(path.join(tmpDir, 'public', 'index.html'), '<h1>Hello</h1>');
    await fs.writeFile(path.join(tmpDir, 'public', 'styles.css'), 'body {}');
    await fs.writeFile(path.join(tmpDir, 'public', 'app.js'), 'console.log(1);');

    const res = await collectWorkspaceFromDirectory(tmpDir, { maxFiles: 6 });
    assert.ok(res.files['public/index.html'], 'public/index.html should be loaded via BFS');
    assert.ok(res.files['public/styles.css'], 'public/styles.css should be loaded via BFS');
    assert.ok(res.files['public/app.js'], 'public/app.js should be loaded via BFS');
    assert.ok(res.folders.includes('public'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
