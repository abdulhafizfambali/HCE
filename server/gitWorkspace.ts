import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { detectLanguageFromPath } from '../src/utils/languageRegistry.ts';
import type { WorkspaceFile } from '../src/types/ide.ts';
import { buildSanitizedChildEnv } from './security.ts';

const execFileAsync = promisify(execFile);

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  cloneUrl: string;
  repoWebUrl: string;
  branch?: string;
}

const VALID_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
const VALID_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
const SSH_GITHUB_RE = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;

export function parseGitHubRepoUrl(rawInput: string, rawBranch?: string): ParsedGitHubRepo {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please enter a GitHub repository URL or owner/repo.');
  }

  if (trimmed.includes('..') || /[\r\n]/.test(trimmed)) {
    throw new Error('Repository owner or name contains unsupported characters.');
  }

  let normalizedUrl = trimmed;
  const sshMatch = trimmed.match(SSH_GITHUB_RE);
  if (sshMatch) {
    normalizedUrl = `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  } else if (!trimmed.includes('://')) {
    const cleanedShorthand = trimmed.replace(/^github\.com\//i, '').replace(/\/+$/, '');
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(cleanedShorthand)) {
      normalizedUrl = `https://github.com/${cleanedShorthand}`;
    } else {
      throw new Error(
        'Enter a valid GitHub URL (https://github.com/owner/repo), SSH URL (git@github.com:owner/repo.git), or owner/repo shorthand.'
      );
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    throw new Error('Invalid repository URL format.');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Only HTTPS GitHub URLs are supported.');
  }
  if (parsed.hostname.toLowerCase() !== 'github.com') {
    throw new Error('Only github.com repositories are supported.');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Repository URL cannot contain embedded credentials or query parameters.');
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  if (segments.length < 2) {
    throw new Error(
      'Repository URL must include both username and repository name (for example: https://github.com/your-username/your-repo).'
    );
  }

  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, '');

  if (
    !VALID_SEGMENT_RE.test(owner) ||
    !VALID_SEGMENT_RE.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..' ||
    owner.startsWith('-') ||
    repo.startsWith('-')
  ) {
    throw new Error('Repository owner or name contains unsupported characters.');
  }

  let branchFromUrl: string | undefined;
  if ((segments[2] === 'tree' || segments[2] === 'blob') && segments[3]) {
    const candidate = segments[3];
    if (VALID_BRANCH_RE.test(candidate) && !candidate.startsWith('-') && !candidate.includes('..')) {
      branchFromUrl = candidate;
    }
  }

  let branch: string | undefined;
  if (rawBranch && rawBranch.trim()) {
    const b = rawBranch.trim();
    if (!VALID_BRANCH_RE.test(b) || b.startsWith('-') || b.includes('..')) {
      throw new Error('Invalid branch name.');
    }
    branch = b;
  } else if (branchFromUrl) {
    branch = branchFromUrl;
  }

  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    repoWebUrl: `https://github.com/${owner}/${repo}`,
    branch,
  };
}

export function resolveConfinedPath(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, targetPath);
  if (
    resolvedTarget !== resolvedBase &&
    !resolvedTarget.startsWith(resolvedBase + path.sep)
  ) {
    throw new Error(`Path escapes workspace boundary: ${targetPath}`);
  }
  return resolvedTarget;
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '__pycache__',
  '.venv',
  'venv',
  'target',
]);

const MAX_FILES = 3000;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BYTES = 45 * 1024 * 1024;

function isProbablyBinary(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export async function collectWorkspaceFromDirectory(
  targetDir: string,
  options: { maxFiles?: number; maxFileBytes?: number; maxTotalBytes?: number } = {}
): Promise<{
  files: Record<string, WorkspaceFile>;
  folders: string[];
  skippedCount: number;
}> {
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;

  const files: Record<string, WorkspaceFile> = {};
  const folders = new Set<string>();
  let fileCount = 0;
  let totalBytes = 0;
  let skippedCount = 0;

  // Breadth-first traversal ensures root and top-level app folders (e.g. public/, src/, routes/)
  // are loaded before deep vendor/runtime trees exhaust the file budget.
  const queue: Array<{ dir: string; prefix: string }> = [{ dir: targetDir, prefix: '' }];

  while (queue.length > 0) {
    const current = queue.shift()!;
    const entries = await fs.readdir(current.dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    const childDirs: Array<{ dir: string; prefix: string }> = [];

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      const fullPath = resolveConfinedPath(targetDir, relPath);

      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        folders.add(relPath);
        if (fileCount < maxFiles) {
          childDirs.push({ dir: fullPath, prefix: relPath });
        }
      } else if (entry.isFile()) {
        if (fileCount >= maxFiles) {
          skippedCount++;
          continue;
        }
        const stat = await fs.stat(fullPath);
        if (stat.size > maxFileBytes || totalBytes + stat.size > maxTotalBytes) {
          skippedCount++;
          continue;
        }
        const buf = await fs.readFile(fullPath);
        if (isProbablyBinary(buf)) {
          skippedCount++;
          continue;
        }
        const text = buf.toString('utf8');
        totalBytes += stat.size;
        files[relPath] = {
          path: relPath,
          content: text,
          originalContent: text,
          language: detectLanguageFromPath(relPath),
          lastModified: stat.mtimeMs || Date.now(),
        };
        fileCount++;
      }
    }

    if (fileCount < maxFiles) {
      for (const sub of childDirs) {
        queue.push(sub);
      }
    }
  }

  return {
    files,
    folders: Array.from(folders).sort(),
    skippedCount,
  };
}

async function createGitCredentialArgsAndEnv(
  tempRoot: string,
  token?: string
): Promise<{ gitPrefixArgs: string[]; env: NodeJS.ProcessEnv }> {
  const cleanToken = typeof token === 'string' ? token.trim() : '';
  if (!cleanToken) {
    return {
      gitPrefixArgs: [],
      env: buildSanitizedChildEnv(tempRoot),
    };
  }
  if (/[\r\n]/.test(cleanToken)) {
    throw new Error('Invalid GitHub token format.');
  }
  const helperPath = path.join(tempRoot, 'git-cred-helper.sh');
  await fs.writeFile(
    helperPath,
    '#!/bin/sh\nprintf "username=x-access-token\\npassword=%s\\n" "$HCE_GIT_TOKEN"\n',
    { mode: 0o700 }
  );
  return {
    gitPrefixArgs: ['-c', `credential.helper=${helperPath}`],
    env: buildSanitizedChildEnv(tempRoot, { HCE_GIT_TOKEN: cleanToken }),
  };
}

export interface ClonedCommitInfo {
  hash: string;
  message: string;
  timestamp: number;
}

export interface ClonedWorkspaceResult {
  workspaceName: string;
  repoUrl: string;
  branch: string;
  branches: string[];
  headCommit: string;
  headMessage: string;
  recentCommits: ClonedCommitInfo[];
  files: Record<string, WorkspaceFile>;
  folders: string[];
  skippedCount: number;
}

export interface GitHubRepoSummary {
  fullName: string;
  name: string;
  cloneUrl: string;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
  description: string;
  updatedAt: string;
}

export async function listGitHubRepositories(token: string): Promise<GitHubRepoSummary[]> {
  const cleanToken = token.trim();
  if (!cleanToken || /[\r\n]/.test(cleanToken)) {
    throw new Error('Please sign in with a valid GitHub token to list repositories.');
  }

  const res = await fetch(
    'https://api.github.com/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member',
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${cleanToken}`,
        'User-Agent': 'Hafiz-Code-Editor',
      },
      signal: AbortSignal.timeout(10000),
    }
  );

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('GitHub token rejected or missing repo permission.');
    }
    throw new Error(`Failed to fetch GitHub repositories (${res.status}).`);
  }

  const raw = (await res.json()) as Array<{
    full_name?: string;
    name?: string;
    clone_url?: string;
    html_url?: string;
    default_branch?: string;
    private?: boolean;
    description?: string | null;
    updated_at?: string;
  }>;

  return raw
    .filter((r) => typeof r.full_name === 'string' && typeof r.html_url === 'string')
    .map((r) => ({
      fullName: r.full_name!,
      name: r.name || r.full_name!.split('/')[1] || r.full_name!,
      cloneUrl: r.clone_url || `${r.html_url}.git`,
      htmlUrl: r.html_url!,
      defaultBranch: r.default_branch || 'main',
      private: Boolean(r.private),
      description: r.description || '',
      updatedAt: r.updated_at || '',
    }));
}

export async function cloneGitHubRepository(
  rawUrl: string,
  rawBranch?: string,
  token?: string
): Promise<ClonedWorkspaceResult> {
  const parsed = parseGitHubRepoUrl(rawUrl, rawBranch);
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-clone-'));
  const targetDir = path.join(tempRoot, parsed.repo);

  try {
    const { gitPrefixArgs, env } = await createGitCredentialArgsAndEnv(tempRoot, token);
    const gitArgs = [...gitPrefixArgs, 'clone', '--depth', '20'];
    if (parsed.branch) {
      gitArgs.push('--branch', parsed.branch);
    }
    gitArgs.push('--', parsed.cloneUrl, targetDir);

    await execFileAsync('git', gitArgs, {
      timeout: 45000,
      maxBuffer: 8 * 1024 * 1024,
      env,
    });

    let detectedBranch = parsed.branch ?? 'main';
    let headCommit = '';
    let headMessage = '';
    let branches: string[] = [];
    const recentCommits: ClonedCommitInfo[] = [];

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', targetDir, 'rev-parse', '--abbrev-ref', 'HEAD'],
        { timeout: 5000 }
      );
      if (stdout.trim()) detectedBranch = stdout.trim();
    } catch {
      // keep fallback branch
    }

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', targetDir, 'branch', '-r', '--format=%(refname:short)'],
        { timeout: 5000 }
      );
      branches = stdout
        .split('\n')
        .map((line) => line.trim().replace(/^origin\//, ''))
        .filter((b) => b && b !== 'HEAD');
    } catch {
      branches = [detectedBranch];
    }
    if (!branches.includes(detectedBranch)) {
      branches.unshift(detectedBranch);
    }

    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', targetDir, 'log', '-n', '20', '--format=%h%x1f%ct%x1f%s'],
        { timeout: 5000 }
      );
      for (const line of stdout.trim().split('\n')) {
        if (!line.trim()) continue;
        const [hash = '', unixSec = '', message = ''] = line.split('\x1f');
        const tsNum = Number(unixSec);
        recentCommits.push({
          hash: hash.trim(),
          message: message.trim(),
          timestamp: Number.isFinite(tsNum) && tsNum > 0 ? tsNum * 1000 : Date.now(),
        });
      }
      if (recentCommits.length > 0) {
        headCommit = recentCommits[0].hash;
        headMessage = recentCommits[0].message;
      }
    } catch {
      // ignore commit metadata failure
    }

    const { files, folders, skippedCount } = await collectWorkspaceFromDirectory(targetDir);

    return {
      workspaceName: parsed.repo,
      repoUrl: parsed.repoWebUrl,
      branch: detectedBranch,
      branches: Array.from(new Set(branches)),
      headCommit,
      headMessage,
      recentCommits,
      files,
      folders: Array.from(folders).sort(),
      skippedCount,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = token ? rawMsg.split(token).join('[REDACTED]') : rawMsg;
    if (
      sanitized.includes('Repository not found') ||
      sanitized.includes('could not read Username') ||
      sanitized.includes('Authentication failed') ||
      sanitized.includes('403')
    ) {
      throw new Error(
        `Unable to access "${parsed.owner}/${parsed.repo}". Verify the repository URL/branch exists, or provide a GitHub Personal Access Token if it is private.`
      );
    }
    throw new Error(`Git clone failed: ${sanitized}`);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

export interface PullWorkspaceResult {
  repoUrl: string;
  branch: string;
  headCommit: string;
  headMessage: string;
  updatedFiles: WorkspaceFile[];
  deletedPaths: string[];
  createdFolders: string[];
  skippedConflicts: string[];
  unchangedCount: number;
}

export async function pullGitHubRepository(params: {
  repoUrl: string;
  branch?: string;
  token?: string;
  existingFiles: Record<string, { path: string; content: string; originalContent: string }>;
}): Promise<PullWorkspaceResult> {
  const remote = await cloneGitHubRepository(params.repoUrl, params.branch, params.token);
  const updatedFiles: WorkspaceFile[] = [];
  const deletedPaths: string[] = [];
  const skippedConflicts: string[] = [];
  let unchangedCount = 0;

  for (const [relPath, remoteFile] of Object.entries(remote.files)) {
    const localFile = params.existingFiles[relPath];
    if (!localFile) {
      updatedFiles.push(remoteFile);
      continue;
    }
    const isLocallyDirty = localFile.content !== localFile.originalContent;
    if (localFile.content === remoteFile.content) {
      if (localFile.originalContent !== remoteFile.content) {
        updatedFiles.push(remoteFile);
      } else {
        unchangedCount++;
      }
      continue;
    }
    if (isLocallyDirty) {
      skippedConflicts.push(relPath);
    } else {
      updatedFiles.push(remoteFile);
    }
  }

  for (const [relPath, localFile] of Object.entries(params.existingFiles)) {
    if (!remote.files[relPath]) {
      if (localFile.content === localFile.originalContent) {
        deletedPaths.push(relPath);
      } else {
        skippedConflicts.push(relPath);
      }
    }
  }

  return {
    repoUrl: remote.repoUrl,
    branch: remote.branch,
    headCommit: remote.headCommit,
    headMessage: remote.headMessage,
    updatedFiles,
    deletedPaths,
    createdFolders: remote.folders,
    skippedConflicts,
    unchangedCount,
  };
}

export interface VerifiedGitHubUser {
  login: string;
  name: string;
  email: string;
  avatarUrl: string;
}

export async function verifyGitHubToken(token: string): Promise<VerifiedGitHubUser> {
  const cleanToken = token.trim();
  if (!cleanToken || /[\r\n]/.test(cleanToken)) {
    throw new Error('Please enter a valid GitHub access token.');
  }

  const res = await fetch('https://api.github.com/user', {
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${cleanToken}`,
      'User-Agent': 'Hafiz-Code-Editor',
    },
  });

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error('Invalid or expired GitHub token. Please check your token permissions (repo scope).');
    }
    throw new Error(`GitHub authentication failed (${res.status}).`);
  }

  const user = (await res.json()) as {
    login?: string;
    name?: string | null;
    email?: string | null;
    avatar_url?: string;
  };
  if (!user.login) {
    throw new Error('Could not retrieve GitHub user profile.');
  }

  let email = user.email || '';
  if (!email) {
    try {
      const emailRes = await fetch('https://api.github.com/user/emails', {
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${cleanToken}`,
          'User-Agent': 'Hafiz-Code-Editor',
        },
      });
      if (emailRes.ok) {
        const emails = (await emailRes.json()) as Array<{ email: string; primary?: boolean }>;
        email = emails.find((e) => e.primary)?.email || emails[0]?.email || '';
      }
    } catch {
      // fallback below
    }
  }

  return {
    login: user.login,
    name: user.name || user.login,
    email: email || `${user.login}@users.noreply.github.com`,
    avatarUrl: user.avatar_url || '',
  };
}

export interface PushWorkspaceResult {
  repoUrl: string;
  branch: string;
  headCommit: string;
  headMessage: string;
  filesPushed: number;
  nothingToCommit: boolean;
}

export async function pushGitHubRepository(params: {
  repoUrl: string;
  branch?: string;
  token: string;
  commitMessage: string;
  authorName?: string;
  authorEmail?: string;
  files: Array<{ path: string; content: string }>;
}): Promise<PushWorkspaceResult> {
  const cleanToken = (params.token || '').trim();
  if (!cleanToken) {
    throw new Error('Please sign in to GitHub first before pushing code.');
  }
  const commitMsg = (params.commitMessage || '').trim() || 'Update workspace from Hafiz Code Editor';
  const parsed = parseGitHubRepoUrl(params.repoUrl, params.branch);
  const targetBranch = parsed.branch || 'main';
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-push-'));
  const targetDir = path.join(tempRoot, parsed.repo);

  try {
    const { gitPrefixArgs, env } = await createGitCredentialArgsAndEnv(tempRoot, cleanToken);
    let clonedExisting = false;

    try {
      const cloneArgs = [...gitPrefixArgs, 'clone', '--depth', '1'];
      if (parsed.branch) {
        cloneArgs.push('--branch', parsed.branch, '--single-branch');
      }
      cloneArgs.push('--', parsed.cloneUrl, targetDir);
      await execFileAsync('git', cloneArgs, {
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
        env,
      });
      clonedExisting = true;
    } catch (cloneErr) {
      const msg = cloneErr instanceof Error ? cloneErr.message : String(cloneErr);
      // Handle empty repository or new branch gracefully
      if (
        msg.includes('Remote branch') ||
        msg.includes('not found in upstream origin') ||
        msg.includes('appears to have cloned an empty repository')
      ) {
        await fs.mkdir(targetDir, { recursive: true });
        await execFileAsync('git', ['-C', targetDir, 'init'], { env });
        await execFileAsync('git', ['-C', targetDir, 'checkout', '-b', targetBranch], { env });
        await execFileAsync('git', ['-C', targetDir, 'remote', 'add', 'origin', parsed.cloneUrl], { env });
      } else {
        throw cloneErr;
      }
    }

    if (clonedExisting) {
      // Remove tracked files that no longer exist in workspace (preserve .git)
      const existingEntries = await fs.readdir(targetDir, { withFileTypes: true });
      for (const entry of existingEntries) {
        if (entry.name === '.git') continue;
        await fs.rm(path.join(targetDir, entry.name), { recursive: true, force: true });
      }
    }

    // Write all current workspace files
    let writtenCount = 0;
    for (const f of params.files) {
      const cleanRel = f.path.replace(/^\/+/, '');
      if (!cleanRel || cleanRel.startsWith('.git/')) continue;
      const dest = resolveConfinedPath(targetDir, cleanRel);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, f.content, 'utf8');
      writtenCount++;
    }

    const authorName = (params.authorName || 'HCE User').replace(/[\r\n]/g, '');
    const authorEmail = (params.authorEmail || 'user@users.noreply.github.com').replace(/[\r\n]/g, '');

    await execFileAsync('git', ['-C', targetDir, 'config', 'user.name', authorName], { env });
    await execFileAsync('git', ['-C', targetDir, 'config', 'user.email', authorEmail], { env });
    await execFileAsync('git', ['-C', targetDir, 'add', '-A'], { env });

    const statusRes = await execFileAsync('git', ['-C', targetDir, 'status', '--porcelain'], { env });
    const hasChanges = statusRes.stdout.trim().length > 0;

    if (!hasChanges && clonedExisting) {
      let headCommit = '';
      let headMessage = '';
      try {
        const { stdout } = await execFileAsync('git', ['-C', targetDir, 'log', '-1', '--format=%h%n%s'], { env });
        const parts = stdout.trim().split('\n');
        headCommit = parts[0] ?? '';
        headMessage = parts[1] ?? '';
      } catch {
        // ignore
      }
      return {
        repoUrl: parsed.repoWebUrl,
        branch: targetBranch,
        headCommit,
        headMessage,
        filesPushed: 0,
        nothingToCommit: true,
      };
    }

    await execFileAsync('git', ['-C', targetDir, 'commit', '-m', commitMsg], { env });

    let activeBranch = targetBranch;
    try {
      const { stdout } = await execFileAsync(
        'git',
        ['-C', targetDir, 'rev-parse', '--abbrev-ref', 'HEAD'],
        { env }
      );
      if (stdout.trim() && stdout.trim() !== 'HEAD') {
        activeBranch = stdout.trim();
      }
    } catch {
      // keep targetBranch
    }

    await execFileAsync(
      'git',
      [...gitPrefixArgs, '-C', targetDir, 'push', '-u', 'origin', `HEAD:${activeBranch}`],
      {
        timeout: 45000,
        maxBuffer: 8 * 1024 * 1024,
        env,
      }
    );

    let headCommit = '';
    let headMessage = commitMsg;
    try {
      const { stdout } = await execFileAsync('git', ['-C', targetDir, 'log', '-1', '--format=%h%n%s'], { env });
      const parts = stdout.trim().split('\n');
      headCommit = parts[0] ?? '';
      headMessage = parts[1] ?? commitMsg;
    } catch {
      // ignore
    }

    return {
      repoUrl: parsed.repoWebUrl,
      branch: activeBranch,
      headCommit,
      headMessage,
      filesPushed: writtenCount,
      nothingToCommit: false,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = cleanToken ? rawMsg.split(cleanToken).join('[REDACTED]') : rawMsg;
    if (
      sanitized.includes('Permission to') ||
      sanitized.includes('403') ||
      sanitized.includes('Authentication failed') ||
      sanitized.includes('could not read Username')
    ) {
      throw new Error(
        `Git push rejected: verify your signed-in GitHub account has write ("repo") permission to ${parsed.owner}/${parsed.repo}.`
      );
    }
    throw new Error(`Git push failed: ${sanitized}`);
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}
