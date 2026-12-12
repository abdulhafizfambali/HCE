import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { detectLanguageFromPath } from '../src/utils/languageRegistry.ts';
import type { WorkspaceFile } from '../src/types/ide.ts';
import {
  cloneGitHubRepository,
  pullGitHubRepository,
  pushGitHubRepository,
  type ClonedWorkspaceResult,
} from './gitWorkspace.ts';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';
import {
  buildSafeSpawnCommand,
  detectAvailableShells,
  detectWorkspaceVenv,
  ensurePosixPythonShim,
  resolveExecutable,
  type ShellId,
} from './toolchain.ts';

const execFileAsync = promisify(execFile);

export interface IncomingTerminalFile {
  path: string;
  content: string;
}

export interface ParsedCommandSegment {
  cmd: string;
  args: string[];
  redirectOut?: { path: string; append: boolean };
}

export interface TerminalExecResponse {
  stdout: string;
  stderr: string;
  exitCode: number;
  newCwd: string;
  workspacePath?: string;
  executionMode?: 'local' | 'cloud-sandbox';
  platform?: NodeJS.Platform;
  clear?: boolean;
  killed?: boolean;
  timedOut?: boolean;
  updatedFiles: WorkspaceFile[];
  deletedPaths: string[];
  createdFolders: string[];
  clonedWorkspace?: ClonedWorkspaceResult;
  gitStatusUpdate?: {
    repoUrl: string;
    branch: string;
    headCommit: string;
    headMessage: string;
  };
  gitStageUpdate?: {
    stagedPaths: string[];
  };
  gitCommitCreated?: {
    message: string;
    committedPaths: string[];
    pushed?: boolean;
    commitHash?: string;
  };
}

export interface TerminalStreamCallbacks {
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  onPhase?: (message: string) => void;
}

const ALLOWED_BINARIES = new Set([
  'python3',
  'python',
  'py',
  'node',
  'npm',
  'npx',
  'git',
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'find',
  'wc',
  'mkdir',
  'touch',
  'rm',
  'cp',
  'mv',
  'which',
  'where',
  'pytest',
  'pip',
  'pip3',
  'sort',
  'uniq',
  'date',
  'uname',
  'whoami',
  'printf',
  'tsc',
  'tsx',
  'vitest',
  'jest',
  'g++',
  'clang++',
  'gcc',
  'clang',
  'gradle',
  'javac',
  'java',
  'pyinstaller',
  'makensis',
]);

const TOOLCHAIN_AVAILABILITY_HINTS: Record<string, string> = {
  python:
    'Python interpreter was not found on this machine. Install Python 3 from https://www.python.org/downloads/ (or create a .venv in your workspace).',
  python3:
    'Python 3 interpreter was not found on this machine. Install Python 3 from https://www.python.org/downloads/ (or create a .venv in your workspace).',
  pip: 'pip is not installed in the active Python environment. On Windows, run `python -m ensurepip --upgrade` or reinstall Python with pip selected.',
  pip3: 'pip3 is not installed in the active Python environment. Try `python -m ensurepip --upgrade` or `python -m pip`.',
  'g++':
    'C++ compiler (g++) is not installed on this machine. Install MinGW-w64 / MSYS2 / GCC (Windows) or g++ / build-essential (Linux/macOS).',
  'clang++': 'C++ compiler (clang++) is not installed on this machine.',
  gcc: 'C compiler (gcc) is not installed on this machine.',
  javac: 'Java JDK compiler (javac) is not installed on this machine. Install JDK 17+ to compile Java files.',
  java: 'Java Runtime (java) is not installed on this machine.',
  gradle:
    'Gradle / Android SDK is not installed on this host. Use `build_deliverable_package` with target "android-apk" to bundle an Android Gradle & GitHub Actions APK build kit, or install Android Studio + Gradle locally.',
  pyinstaller:
    'PyInstaller is not installed on this host. Run `pip install pyinstaller` or use `build_deliverable_package` with target "desktop-python".',
  makensis:
    'NSIS (makensis) is not installed on this host. Use `build_deliverable_package` with target "windows-exe" to generate an installer kit.',
};

const COMMAND_ALIASES: Record<string, { cmd: string; prependArgs?: string[] }> = {
  dir: { cmd: 'ls', prependArgs: ['-la'] },
  cls: { cmd: 'clear' },
  type: { cmd: 'cat' },
  del: { cmd: 'rm', prependArgs: ['-f'] },
  erase: { cmd: 'rm', prependArgs: ['-f'] },
  copy: { cmd: 'cp', prependArgs: ['-r'] },
  move: { cmd: 'mv' },
  ren: { cmd: 'mv' },
  md: { cmd: 'mkdir', prependArgs: ['-p'] },
  rmdir: { cmd: 'rm', prependArgs: ['-rf'] },
  rd: { cmd: 'rm', prependArgs: ['-rf'] },
  findstr: { cmd: 'grep', prependArgs: ['-rn'] },
  'Get-ChildItem': { cmd: 'ls', prependArgs: ['-la'] },
  gci: { cmd: 'ls', prependArgs: ['-la'] },
  'Get-Content': { cmd: 'cat' },
  gc: { cmd: 'cat' },
  'Clear-Host': { cmd: 'clear' },
  'Remove-Item': { cmd: 'rm', prependArgs: ['-rf'] },
  ri: { cmd: 'rm', prependArgs: ['-rf'] },
  'New-Item': { cmd: 'touch' },
  ni: { cmd: 'touch' },
  'Get-Location': { cmd: 'pwd' },
  gl: { cmd: 'pwd' },
  'Set-Location': { cmd: 'cd' },
  sl: { cmd: 'cd' },
  'Write-Output': { cmd: 'echo' },
};

const SANDBOX_BASE_DIR = path.join(os.tmpdir(), 'hce-terminal-sandboxes');
const SANDBOX_TTL_MS = 4 * 60 * 60 * 1000;
export const SYNC_MANIFEST_FILENAME = '.hce-sync-manifest.json';
const MAX_OUTPUT_BYTES = 1024 * 1024;

interface ActiveProcessEntry {
  child: ChildProcess;
  pid: number;
  killRequested: boolean;
  startedAt: number;
}

const activeTerminalProcesses = new Map<string, ActiveProcessEntry>();

async function terminateProcessTree(entry: ActiveProcessEntry): Promise<void> {
  entry.killRequested = true;
  const pid = entry.pid;
  if (!pid || pid <= 0) return;

  if (process.platform === 'win32') {
    try {
      await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        timeout: 4000,
        windowsHide: true,
      });
      return;
    } catch {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // already exited
      }
    }
    return;
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      entry.child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }

  await new Promise((resolve) => setTimeout(resolve, 250));
  if (entry.child.exitCode === null && entry.child.signalCode === null) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        entry.child.kill('SIGKILL');
      } catch {
        // ignore
      }
    }
  }
}

export async function killWorkspaceProcess(
  sessionId: string
): Promise<{ killed: boolean; pid?: number }> {
  const entry = activeTerminalProcesses.get(sessionId);
  if (!entry) {
    return { killed: false };
  }
  const pid = entry.pid;
  await terminateProcessTree(entry);
  return { killed: true, pid };
}

export async function killAllWorkspaceProcesses(): Promise<void> {
  const entries = Array.from(activeTerminalProcesses.values());
  await Promise.all(entries.map((entry) => terminateProcessTree(entry)));
  activeTerminalProcesses.clear();
}

export function resolveConfinedWorkspacePath(rootDir: string, relativePath: string): string {
  const normalizedBase = path.resolve(rootDir);
  if (/[\0\r\n]/.test(relativePath)) {
    throw new Error('Path contains invalid control characters.');
  }
  const normalizedRel = relativePath.replace(/\\/g, '/');
  if (path.isAbsolute(relativePath) || normalizedRel.startsWith('/') || /^[A-Za-z]:/.test(normalizedRel)) {
    throw new Error(`Absolute paths outside project root are not allowed: ${relativePath}`);
  }
  const resolved = path.resolve(normalizedBase, normalizedRel);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error(`Path escapes project root directory: ${relativePath}`);
  }
  return resolved;
}

export async function assertRealPathWithinSandbox(realSandboxRoot: string, targetPath: string): Promise<void> {
  let cursor = path.resolve(targetPath);
  while (true) {
    try {
      const stat = await fs.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic links are blocked inside workspace sandbox: ${cursor}`);
      }
      const realCursor = await fs.realpath(cursor);
      if (realCursor !== realSandboxRoot && !realCursor.startsWith(realSandboxRoot + path.sep)) {
        throw new Error('Resolved path escapes sandbox boundary.');
      }
      return;
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'ENOENT') {
        const parent = path.dirname(cursor);
        if (parent === cursor) return;
        if (cursor === realSandboxRoot) return;
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
}

const READ_ONLY_COMMANDS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'grep',
  'find',
  'wc',
  'pwd',
  'tree',
  'which',
  'where',
  'date',
  'uname',
  'whoami',
  'printf',
  'sort',
  'uniq',
  'clear',
  'help',
  'env',
  'printenv',
]);

export function classifyCommandSensitivity(rawCommand: string): {
  requiresApproval: boolean;
  reason: string;
} {
  const segments = parseCommandSegments(rawCommand);
  if (segments.length === 0) {
    return { requiresApproval: false, reason: '' };
  }

  for (const seg of segments) {
    if (seg.redirectOut) {
      return {
        requiresApproval: true,
        reason: `Redirects output to workspace file "${seg.redirectOut.path}".`,
      };
    }

    if (seg.cmd === 'git') {
      const sub = (seg.args[0] ?? '').toLowerCase();
      const readOnlyGitSubs = new Set(['', '--help', 'status', 'log', 'diff', 'remote']);
      const isReadOnlyBranch =
        sub === 'branch' &&
        seg.args.slice(1).every((a) => a === '-a' || a === '-r' || a === '--list' || a === '-v' || a === '-vv');
      if (!readOnlyGitSubs.has(sub) && !isReadOnlyBranch) {
        return {
          requiresApproval: true,
          reason: `Git subcommand "git ${sub}" modifies repository or remote state.`,
        };
      }
      continue;
    }

    if (!READ_ONLY_COMMANDS.has(seg.cmd)) {
      return {
        requiresApproval: true,
        reason: `Command "${seg.cmd}" executes runtime scripts, modifies files, or installs packages.`,
      };
    }
  }

  return { requiresApproval: false, reason: 'Read-only inspection command.' };
}

export function tokenizeCommandArgs(segment: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaping = false;

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      // Preserve Windows-style relative paths like src\app.ts when next char is alphanumeric
      const next = segment[i + 1];
      if (next && /[A-Za-z0-9_.]/.test(next)) {
        current += '/';
        continue;
      }
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if ((ch === '>' && segment[i + 1] === '>') || ch === '>') {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
      if (segment[i + 1] === '>') {
        tokens.push('>>');
        i++;
      } else {
        tokens.push('>');
      }
      continue;
    }
    current += ch;
  }

  if (quote) {
    throw new Error('Unterminated quote in command.');
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

export function parseCommandSegments(rawCommand: string): ParsedCommandSegment[] {
  const trimmed = rawCommand.trim();
  if (!trimmed) return [];

  // Split by unquoted && or ;
  const segments: string[] = [];
  let buf = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote && trimmed[i - 1] !== '\\') quote = null;
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === '&' && trimmed[i + 1] === '&') {
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      i++;
      continue;
    }
    if (ch === ';') {
      if (buf.trim()) segments.push(buf.trim());
      buf = '';
      continue;
    }
    if (ch === '|' || ch === '`') {
      throw new Error(`Unsupported shell operator "${ch}". Use simple commands, ";", or "&&" chaining.`);
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());

  return segments.map((seg) => {
    const tokens = tokenizeCommandArgs(seg);
    if (tokens.length === 0) {
      throw new Error('Empty command segment.');
    }

    let redirectOut: { path: string; append: boolean } | undefined;
    const cleanTokens: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === '>' || tokens[i] === '>>') {
        const target = tokens[i + 1];
        if (!target) throw new Error('Missing output file after redirection.');
        redirectOut = { path: target, append: tokens[i] === '>>' };
        i++;
      } else {
        cleanTokens.push(tokens[i]);
      }
    }

    const [rawCmd, ...rawArgs] = cleanTokens;
    if (!rawCmd) throw new Error('Missing command name.');
    const alias = COMMAND_ALIASES[rawCmd] ?? COMMAND_ALIASES[rawCmd.toLowerCase()];
    if (alias) {
      return {
        cmd: alias.cmd,
        args: [...(alias.prependArgs ?? []), ...rawArgs],
        redirectOut,
      };
    }
    return { cmd: rawCmd, args: rawArgs, redirectOut };
  });
}

const SAFE_PYTHON_MODULES = new Set([
  'unittest',
  'py_compile',
  'doctest',
  'pytest',
  'json.tool',
  'venv',
  'pip',
  'ensurepip',
]);

function validateGitArgsForSandbox(args: string[]): void {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (
      a === '-C' ||
      a === '-c' ||
      a.startsWith('--upload-pack') ||
      a.startsWith('--exec') ||
      a.startsWith('--git-dir') ||
      a.startsWith('--work-tree') ||
      a.startsWith('--config') ||
      a.startsWith('--receive-pack')
    ) {
      throw new Error(`Restricted git flag "${a}" is disabled for workspace safety.`);
    }
  }
}

function isWorkspaceCompiledBinaryInvocation(cmd: string): boolean {
  const normalized = cmd.replace(/\\/g, '/');
  return normalized.startsWith('./') || normalized.startsWith('.hce-bin/');
}

export function validateArgsForSandbox(
  cmd: string,
  args: string[],
  sandboxRoot: string,
  cwdDir: string,
  options?: { callerContext?: 'human' | 'agent' }
): void {
  if (
    cmd === 'find' &&
    args.some((a) =>
      ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fls', '-fprint', '-fprint0', '-fprintf'].includes(a)
    )
  ) {
    throw new Error('Destructive or command-executing find flags are disabled for workspace safety.');
  }

  if (cmd === 'git') {
    validateGitArgsForSandbox(args);
  }

  if (cmd === 'python3' || cmd === 'python' || cmd === 'py') {
    const isHuman = options?.callerContext === 'human';
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (
        (!isHuman &&
          (arg === '-c' ||
            arg === '--command' ||
            /^-[A-Za-z]*c/.test(arg) ||
            arg.startsWith('--command='))) ||
        arg === '-i' ||
        arg === '--interactive' ||
        arg === '-' ||
        /^-[A-Za-z]*i/.test(arg)
      ) {
        throw new Error(
          `Inline or interactive Python execution flag "${arg}" is blocked${isHuman ? '' : ' for AI agents'}. Write code to a workspace .py file and run python <file.py> instead.`
        );
      }
      if (arg === '-m' || arg.startsWith('-m')) {
        const modName = arg === '-m' ? args[i + 1] ?? '' : arg.slice(2);
        if (!SAFE_PYTHON_MODULES.has(modName)) {
          throw new Error(
            `Python module "-m ${modName}" is not in the sandbox allowlist (${Array.from(SAFE_PYTHON_MODULES).join(', ')}).`
          );
        }
      }
    }
  }

  if (cmd === 'node') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (
        arg === '-e' ||
        arg === '--eval' ||
        arg.startsWith('--eval=') ||
        arg === '-p' ||
        arg === '--print' ||
        arg.startsWith('--print=') ||
        arg === '-i' ||
        arg === '--interactive' ||
        arg === '-' ||
        arg === '-r' ||
        arg === '--require' ||
        arg.startsWith('--require=') ||
        arg === '--import' ||
        arg.startsWith('--import=') ||
        arg === '--loader' ||
        arg.startsWith('--loader=') ||
        arg === '--experimental-loader' ||
        arg.startsWith('--experimental-loader=') ||
        arg === '--input-type' ||
        arg.startsWith('--input-type=') ||
        /^-[A-Za-z]*[epri]/.test(arg)
      ) {
        throw new Error(
          `Inline or module-preload Node.js flag "${arg}" is blocked. Write code to a workspace .js file and run node <file.js> instead.`
        );
      }
    }
  }

  // Pip arguments allow package specs (==, >=, <=, extras) but still block path traversal
  const isPipCmd = cmd === 'pip' || cmd === 'pip3' || ((cmd === 'python' || cmd === 'python3') && args[0] === '-m' && args[1] === 'pip');

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith('-')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        const flagValue = arg.slice(eqIdx + 1);
        if (flagValue && (flagValue.includes('/') || flagValue.includes('\\') || flagValue.includes('..'))) {
          validatePathTokenInSandbox(flagValue, sandboxRoot, cwdDir);
        }
      }
      continue;
    }

    if (isPipCmd && !arg.includes('/') && !arg.includes('\\') && !arg.includes('..')) {
      continue;
    }

    validatePathTokenInSandbox(arg, sandboxRoot, cwdDir);
  }
}

function validatePathTokenInSandbox(token: string, sandboxRoot: string, cwdDir: string): void {
  const normalizedTok = token.replace(/\\/g, '/');
  if (path.isAbsolute(token) || normalizedTok.startsWith('/') || /^[A-Za-z]:/.test(normalizedTok)) {
    throw new Error(`Absolute path "${token}" is outside the project root directory.`);
  }
  if (normalizedTok.includes('..')) {
    const resolved = path.resolve(cwdDir, normalizedTok);
    const base = path.resolve(sandboxRoot);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) {
      throw new Error(`Path "${token}" escapes the project root directory.`);
    }
  }
}

const SKIP_SYNC_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv', '.hce-bin']);

export async function snapshotSandboxFiles(rootDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();

  async function walk(dir: string, prefix: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.name === SYNC_MANIFEST_FILENAME) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = resolveConfinedWorkspacePath(rootDir, rel);
      if (entry.isDirectory()) {
        if (SKIP_SYNC_DIRS.has(entry.name)) continue;
        await walk(full, rel);
      } else if (entry.isFile()) {
        const stat = await fs.stat(full);
        if (stat.size > 512 * 1024) continue;
        const buf = await fs.readFile(full);
        if (buf.subarray(0, 2048).includes(0)) continue;
        map.set(rel, buf.toString('utf8'));
      }
    }
  }

  await walk(rootDir, '');
  return map;
}

async function buildDirectoryTree(dir: string, prefix = ''): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const visible = entries.filter((e) => !SKIP_SYNC_DIRS.has(e.name) && e.name !== SYNC_MANIFEST_FILENAME);
  const lines: string[] = [];
  for (let i = 0; i < visible.length; i++) {
    const entry = visible[i];
    const isLast = i === visible.length - 1;
    const connector = isLast ? '└── ' : '├── ';
    const childPrefix = prefix + (isLast ? '    ' : '│   ');
    lines.push(`${prefix}${connector}${entry.name}${entry.isDirectory() ? '/' : ''}`);
    if (entry.isDirectory()) {
      const sub = await buildDirectoryTree(path.join(dir, entry.name), childPrefix);
      lines.push(...sub);
    }
  }
  return lines;
}

async function pruneOldSandboxes(): Promise<void> {
  try {
    const entries = await fs.readdir(SANDBOX_BASE_DIR, { withFileTypes: true });
    const cutoff = Date.now() - SANDBOX_TTL_MS;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path.join(SANDBOX_BASE_DIR, entry.name);
      try {
        const stat = await fs.stat(dirPath);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(dirPath, { recursive: true, force: true }).catch(() => undefined);
        }
      } catch {
        // ignore
      }
    }
  } catch {
    // base dir may not exist yet
  }
}

export async function cleanupWorkspaceSandboxes(): Promise<void> {
  await killAllWorkspaceProcesses();
  await fs.rm(SANDBOX_BASE_DIR, { recursive: true, force: true }).catch(() => undefined);
}

export function getSandboxBaseDir(): string {
  return SANDBOX_BASE_DIR;
}

export async function resolveWorkspaceExecutionRoot(params: {
  sessionId: string;
  workspaceName: string;
  localWorkspaceRoot?: string;
}): Promise<{
  sandboxParent: string;
  sandboxRoot: string;
  executionMode: 'local' | 'cloud-sandbox';
}> {
  const envLocalRoot = process.env.HCE_WORKSPACE_ROOT?.trim();
  const candidateLocal = params.localWorkspaceRoot?.trim() || envLocalRoot;
  if (candidateLocal) {
    const resolvedLocal = path.resolve(candidateLocal);
    const stat = await fs.stat(resolvedLocal).catch(() => null);
    if (stat?.isDirectory()) {
      return {
        sandboxParent: path.dirname(resolvedLocal),
        sandboxRoot: resolvedLocal,
        executionMode: 'local',
      };
    }
  }

  const safeProjectName =
    (params.workspaceName || 'workspace').replace(/[^A-Za-z0-9._-]/g, '_') || 'workspace';
  // Share one physical sandbox directory per authenticated HCE session + workspace across
  // interactive terminal tabs, HTTP fallback commands, Run File, and Agent builds/verifications,
  // while keeping standalone test sessionIds isolated.
  const unifiedMatch = /^([^:]+):(?:main|interactive|default|local-tab-[^:]+|agent-(?:build|verify):.+)$/.exec(
    params.sessionId || ''
  );
  const bucketKey = unifiedMatch
    ? `hce-shared-ws:${unifiedMatch[1]}`
    : (params.sessionId || 'default');
  const sessionHash = crypto
    .createHash('sha256')
    .update(bucketKey)
    .digest('hex')
    .slice(0, 16);
  const sandboxParent = path.join(SANDBOX_BASE_DIR, sessionHash);
  const sandboxRoot = path.join(sandboxParent, safeProjectName);
  return {
    sandboxParent,
    sandboxRoot,
    executionMode: 'cloud-sandbox',
  };
}

export async function prepareSandboxWorkspace(params: {
  sessionId: string;
  workspaceName: string;
  files: IncomingTerminalFile[];
  folders: string[];
  localWorkspaceRoot?: string;
}): Promise<{
  sandboxParent: string;
  sandboxRoot: string;
  realSandboxRoot: string;
  executionMode: 'local' | 'cloud-sandbox';
}> {
  const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
    sessionId: params.sessionId,
    workspaceName: params.workspaceName,
    localWorkspaceRoot: params.localWorkspaceRoot,
  });

  if (executionMode === 'local') {
    const realSandboxRoot = await fs.realpath(sandboxRoot);
    return { sandboxParent, sandboxRoot, realSandboxRoot, executionMode };
  }

  await syncWorkspaceFilesToPersistentSandbox({
    sandboxParent,
    sandboxRoot,
    files: params.files,
    folders: params.folders,
  });
  const realSandboxRoot = await fs.realpath(sandboxRoot);
  return { sandboxParent, sandboxRoot, realSandboxRoot, executionMode };
}

export async function syncWorkspaceFilesToPersistentSandbox(params: {
  sandboxParent: string;
  sandboxRoot: string;
  files: IncomingTerminalFile[];
  folders: string[];
}): Promise<Map<string, string>> {
  await fs.mkdir(params.sandboxRoot, { recursive: true });
  const realSandboxRoot = await fs.realpath(params.sandboxRoot);
  const manifestPath = path.join(params.sandboxParent, SYNC_MANIFEST_FILENAME);

  let prevSynced = new Set<string>();
  try {
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    const parsed = JSON.parse(rawManifest) as { files?: unknown };
    if (Array.isArray(parsed.files)) {
      prevSynced = new Set(parsed.files.filter((x): x is string => typeof x === 'string'));
    }
  } catch {
    prevSynced = new Set<string>();
  }

  const originalMap = new Map<string, string>();
  const nextSynced = new Set<string>();

  for (const f of params.files) {
    if (!f.path || f.content.length > 1_000_000) continue;
    const checkedPath = validateWorkspaceRelativePath(f.path);
    if (!checkedPath.ok) {
      throw new Error(checkedPath.error);
    }
    const full = resolveConfinedWorkspacePath(params.sandboxRoot, checkedPath.path);
    await assertRealPathWithinSandbox(realSandboxRoot, full);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, f.content, 'utf8');
    originalMap.set(checkedPath.path, f.content);
    nextSynced.add(checkedPath.path);
  }

  // Delete previously synced source files removed from IDE without touching .venv / node_modules / build artifacts
  for (const oldRel of prevSynced) {
    if (!nextSynced.has(oldRel)) {
      try {
        const checkedOld = validateWorkspaceRelativePath(oldRel);
        if (checkedOld.ok) {
          const oldAbs = resolveConfinedWorkspacePath(params.sandboxRoot, checkedOld.path);
          await assertRealPathWithinSandbox(realSandboxRoot, oldAbs);
          await fs.rm(oldAbs, { force: true }).catch(() => undefined);
        }
      } catch {
        // ignore stale invalid entries
      }
    }
  }

  for (const folder of params.folders) {
    const checkedFolder = validateWorkspaceRelativePath(folder, { allowEmpty: true });
    if (!checkedFolder.ok) {
      throw new Error(checkedFolder.error);
    }
    if (!checkedFolder.path) continue;
    const full = resolveConfinedWorkspacePath(params.sandboxRoot, checkedFolder.path);
    await assertRealPathWithinSandbox(realSandboxRoot, full);
    await fs.mkdir(full, { recursive: true });
  }

  await fs.writeFile(
    manifestPath,
    JSON.stringify({ updatedAt: Date.now(), files: Array.from(nextSynced) }),
    'utf8'
  );

  return originalMap;
}

// Built-in Node fallbacks for basic POSIX/PowerShell file commands when absent on Windows
async function runBuiltinFileCommandFallback(params: {
  cmd: string;
  args: string[];
  sandboxRoot: string;
  realSandboxRoot: string;
  currentAbsCwd: string;
}): Promise<{ handled: boolean; stdout: string; stderr: string; exitCode: number }> {
  const { cmd, args, realSandboxRoot, currentAbsCwd } = params;

  if (cmd === 'ls') {
    const flags = args.filter((a) => a.startsWith('-')).join('');
    const targetArg = args.find((a) => !a.startsWith('-')) ?? '.';
    const targetAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, targetArg)) || '.'
    );
    await assertRealPathWithinSandbox(realSandboxRoot, targetAbs);
    const entries = await fs.readdir(targetAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const showAll = flags.includes('a');
    const visible = entries.filter((e) => showAll || !e.name.startsWith('.'));
    if (flags.includes('l')) {
      const lines = await Promise.all(
        visible.map(async (e) => {
          const st = await fs.stat(path.join(targetAbs, e.name)).catch(() => null);
          const typeChar = e.isDirectory() ? 'd' : '-';
          const sizeStr = String(st?.size ?? 0).padStart(8, ' ');
          return `${typeChar}rwxr-xr-x ${sizeStr} ${e.name}${e.isDirectory() ? '/' : ''}`;
        })
      );
      return { handled: true, stdout: lines.join('\n'), stderr: '', exitCode: 0 };
    }
    return {
      handled: true,
      stdout: visible.map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`).join('  '),
      stderr: '',
      exitCode: 0,
    };
  }

  if (cmd === 'cat') {
    const files = args.filter((a) => !a.startsWith('-'));
    if (files.length === 0) {
      return { handled: true, stdout: '', stderr: 'cat: missing file operand', exitCode: 1 };
    }
    const out: string[] = [];
    for (const f of files) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, f))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      out.push(await fs.readFile(abs, 'utf8'));
    }
    return { handled: true, stdout: out.join('\n'), stderr: '', exitCode: 0 };
  }

  if (cmd === 'mkdir') {
    const dirs = args.filter((a) => !a.startsWith('-'));
    for (const d of dirs) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, d))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs.mkdir(abs, { recursive: true });
    }
    return { handled: true, stdout: '', stderr: '', exitCode: 0 };
  }

  if (cmd === 'touch') {
    const files = args.filter((a) => !a.startsWith('-'));
    for (const f of files) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, f))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      try {
        await fs.access(abs);
        const now = new Date();
        await fs.utimes(abs, now, now);
      } catch {
        await fs.writeFile(abs, '', 'utf8');
      }
    }
    return { handled: true, stdout: '', stderr: '', exitCode: 0 };
  }

  if (cmd === 'rm') {
    const recursive = args.some((a) => a.startsWith('-') && (a.includes('r') || a.includes('R')));
    const force = args.some((a) => a.startsWith('-') && a.includes('f'));
    const targets = args.filter((a) => !a.startsWith('-'));
    for (const t of targets) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, t))
      );
      if (abs === path.resolve(params.sandboxRoot)) {
        return { handled: true, stdout: '', stderr: 'rm: refusing to delete project root', exitCode: 1 };
      }
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs.rm(abs, { recursive, force });
    }
    return { handled: true, stdout: '', stderr: '', exitCode: 0 };
  }

  if (cmd === 'mv' || cmd === 'cp') {
    const positional = args.filter((a) => !a.startsWith('-'));
    if (positional.length < 2) {
      return { handled: true, stdout: '', stderr: `${cmd}: missing source or destination`, exitCode: 1 };
    }
    const srcAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, positional[0]))
    );
    const dstAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path.relative(params.sandboxRoot, path.resolve(currentAbsCwd, positional[1]))
    );
    await assertRealPathWithinSandbox(realSandboxRoot, srcAbs);
    await assertRealPathWithinSandbox(realSandboxRoot, dstAbs);
    await fs.mkdir(path.dirname(dstAbs), { recursive: true });
    if (cmd === 'mv') {
      await fs.rename(srcAbs, dstAbs);
    } else {
      await fs.cp(srcAbs, dstAbs, { recursive: true });
    }
    return { handled: true, stdout: '', stderr: '', exitCode: 0 };
  }

  return { handled: false, stdout: '', stderr: '', exitCode: 127 };
}

async function spawnStreamedSegment(params: {
  sessionId: string;
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  captureOnlyStdout?: boolean;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
}): Promise<{ stdout: string; stderr: string; exitCode: number; killed: boolean; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      windowsHide: true,
      windowsVerbatimArguments: params.windowsVerbatimArguments,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const entry: ActiveProcessEntry = {
      child,
      pid: child.pid ?? 0,
      killRequested: false,
      startedAt: Date.now(),
    };
    activeTerminalProcesses.set(params.sessionId, entry);

    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutBuf = '';
    let stderrBuf = '';
    let outputTruncated = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(entry);
    }, params.timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stdoutBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining).toString('utf8') : text;
        stdoutBytes += Buffer.byteLength(slice, 'utf8');
        stdoutBuf += slice;
        if (!params.captureOnlyStdout) {
          params.onStdout?.(slice);
        }
      } else if (!outputTruncated) {
        outputTruncated = true;
        const notice = '\n[Output truncated at 1 MB limit]';
        stderrBuf += notice;
        params.onStderr?.(notice);
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (stderrBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining).toString('utf8') : text;
        stderrBytes += Buffer.byteLength(slice, 'utf8');
        stderrBuf += slice;
        params.onStderr?.(slice);
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      activeTerminalProcesses.delete(params.sessionId);
      const errMsg = err.message || 'Process spawn failed.';
      params.onStderr?.(errMsg);
      resolve({
        stdout: stdoutBuf,
        stderr: stderrBuf ? `${stderrBuf}\n${errMsg}` : errMsg,
        exitCode: 1,
        killed: entry.killRequested,
        timedOut,
      });
    });

    child.on('close', (code, signal) => {
      clearTimeout(timer);
      activeTerminalProcesses.delete(params.sessionId);
      if (timedOut) {
        const msg = `\nProcess timed out after ${Math.round(params.timeoutMs / 1000)}s.`;
        stderrBuf += msg;
        params.onStderr?.(msg);
      } else if (entry.killRequested) {
        const msg = '\nProcess stopped by user (SIGINT/SIGTERM).';
        stderrBuf += msg;
        params.onStderr?.(msg);
      }
      const normalizedExit =
        typeof code === 'number'
          ? code
          : entry.killRequested
            ? 130
            : timedOut
              ? 124
              : signal
                ? 1
                : 0;
      resolve({
        stdout: stdoutBuf,
        stderr: stderrBuf,
        exitCode: normalizedExit,
        killed: entry.killRequested,
        timedOut,
      });
    });
  });
}

export async function buildHumanShellSpawnSpec(params: {
  command: string;
  shellId?: ShellId;
  env: NodeJS.ProcessEnv;
}): Promise<{ command: string; args: string[]; windowsVerbatimArguments?: boolean }> {
  const { defaultShellId, shells } = await detectAvailableShells({ env: params.env });
  const chosen =
    shells.find((s) => s.id === params.shellId) ||
    shells.find((s) => s.id === defaultShellId) ||
    shells[0];

  if (process.platform === 'win32') {
    if (chosen.id === 'cmd') {
      return {
        command: chosen.executable,
        args: ['/d', '/c', params.command],
      };
    }
    if (chosen.id === 'git-bash') {
      return {
        command: chosen.executable,
        args: ['-lc', params.command],
      };
    }
    return {
      command: chosen.executable,
      args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', params.command],
    };
  }

  if (chosen.id === 'pwsh') {
    return {
      command: chosen.executable,
      args: ['-NoLogo', '-NoProfile', '-Command', params.command],
    };
  }

  return {
    command: chosen.executable,
    args: ['-c', params.command],
  };
}

export async function runWorkspaceCommand(params: {
  sessionId: string;
  workspaceName: string;
  command: string;
  cwd: string;
  files: IncomingTerminalFile[];
  folders: string[];
  localWorkspaceRoot?: string;
  shellId?: ShellId;
  timeoutMs?: number;
  callerContext?: 'human' | 'agent';
  callbacks?: TerminalStreamCallbacks;
  gitContext?: {
    repoUrl: string;
    branch?: string;
    token?: string;
    authorName?: string;
    authorEmail?: string;
    stagedPaths?: string[];
    commits?: Array<{ message: string; timestamp: number; commitHash?: string }>;
    originalContents?: Record<string, string>;
  };
}): Promise<TerminalExecResponse> {
  const rawCommand = params.command.trim();
  if (!rawCommand) {
    return {
      stdout: '',
      stderr: '',
      exitCode: 0,
      newCwd: params.cwd,
      updatedFiles: [],
      deletedPaths: [],
      createdFolders: [],
    };
  }

  const callerContext = params.callerContext ?? 'agent';
  const segments = callerContext === 'agent' ? parseCommandSegments(rawCommand) : [];
  if (callerContext === 'agent' && segments.length === 0) {
    return {
      stdout: '',
      stderr: '',
      exitCode: 0,
      newCwd: params.cwd,
      updatedFiles: [],
      deletedPaths: [],
      createdFolders: [],
    };
  }

  void pruneOldSandboxes();

  const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
    sessionId: params.sessionId,
    workspaceName: params.workspaceName,
    localWorkspaceRoot: params.localWorkspaceRoot,
  });

  const safeProjectName =
    (params.workspaceName || path.basename(sandboxRoot) || 'workspace').replace(/[^A-Za-z0-9._-]/g, '_') || 'workspace';

  const originalMap =
    executionMode === 'local'
      ? await snapshotSandboxFiles(sandboxRoot)
      : await syncWorkspaceFilesToPersistentSandbox({
          sandboxParent,
          sandboxRoot,
          files: params.files,
          folders: params.folders,
        });
  const realSandboxRoot = await fs.realpath(sandboxRoot);

  const checkedCwd = validateWorkspaceRelativePath(params.cwd || '', {
    allowEmpty: true,
    allowDotDir: true,
  });
  if (!checkedCwd.ok) {
    throw new Error(checkedCwd.error);
  }
  let currentRelCwd = checkedCwd.path;
  if (currentRelCwd) {
    const checkDir = resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd);
    await assertRealPathWithinSandbox(realSandboxRoot, checkDir);
    const stat = await fs.stat(checkDir).catch(() => null);
    if (!stat?.isDirectory()) {
      currentRelCwd = '';
    }
  }

  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  let exitCode = 0;
  let shouldClear = false;
  let processKilled = false;
  let processTimedOut = false;
  let clonedWorkspace: ClonedWorkspaceResult | undefined;
  let gitStatusUpdate:
    | { repoUrl: string; branch: string; headCommit: string; headMessage: string }
    | undefined;
  const stagedSet = new Set<string>(params.gitContext?.stagedPaths ?? []);
  let stageTouched = false;
  let gitCommitCreated:
    | { message: string; committedPaths: string[]; pushed?: boolean; commitHash?: string }
    | undefined;
  let activeBranch = params.gitContext?.branch || 'main';
  let lastCommitMessage = params.gitContext?.commits?.[0]?.message || '';

  const emitStdout = (text: string) => {
    if (!text) return;
    const clean = text.replace(/\n$/, '');
    stdoutChunks.push(clean);
    params.callbacks?.onStdout?.(text);
  };

  const emitStderr = (text: string) => {
    if (!text) return;
    const clean = text.replace(/\n$/, '');
    stderrChunks.push(clean);
    params.callbacks?.onStderr?.(text);
  };

  // Human interactive / shell-unrestricted execution path (pipes, redirection, arbitrary binaries, env, etc.)
  if (callerContext === 'human') {
    const currentAbsCwd = currentRelCwd
      ? resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd)
      : sandboxRoot;

    const lowerTrimmed = rawCommand.toLowerCase();
    if (lowerTrimmed === 'clear' || lowerTrimmed === 'cls' || lowerTrimmed === 'clear-host') {
      return {
        stdout: '',
        stderr: '',
        exitCode: 0,
        newCwd: currentRelCwd,
        workspacePath: sandboxRoot,
        executionMode,
        platform: process.platform,
        clear: true,
        updatedFiles: [],
        deletedPaths: [],
        createdFolders: [],
      };
    }

    const cdMatch = /^cd(?:\s+(.*))?$/i.exec(rawCommand);
    if (cdMatch && !/[;&|`$<>]/.test(rawCommand)) {
      const rawTarget = (cdMatch[1] ?? '').trim().replace(/^["']|["']$/g, '');
      if (!rawTarget || rawTarget === '~' || rawTarget === '/' || rawTarget === '\\') {
        return {
          stdout: '',
          stderr: '',
          exitCode: 0,
          newCwd: '',
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: [],
        };
      }
      const nextAbs = resolveConfinedWorkspacePath(
        sandboxRoot,
        currentRelCwd ? `${currentRelCwd}/${rawTarget}` : rawTarget
      );
      const stat = await fs.stat(nextAbs).catch(() => null);
      if (!stat) {
        emitStderr(`cd: no such file or directory: ${rawTarget}\n`);
        return {
          stdout: '',
          stderr: stderrChunks.join('\n'),
          exitCode: 1,
          newCwd: currentRelCwd,
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: [],
        };
      }
      if (!stat.isDirectory()) {
        emitStderr(`cd: not a directory: ${rawTarget}\n`);
        return {
          stdout: '',
          stderr: stderrChunks.join('\n'),
          exitCode: 1,
          newCwd: currentRelCwd,
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: [],
        };
      }
      const nextRel = path.relative(sandboxRoot, nextAbs).replace(/\\/g, '/');
      return {
        stdout: '',
        stderr: '',
        exitCode: 0,
        newCwd: nextRel,
        workspacePath: sandboxRoot,
        executionMode,
        platform: process.platform,
        updatedFiles: [],
        deletedPaths: [],
        createdFolders: [],
      };
    }

    const venvInfo = await detectWorkspaceVenv(sandboxRoot);
    const prependedPathEntries: string[] = [];
    const extraEnv: Record<string, string> = {};
    if (venvInfo) {
      prependedPathEntries.push(venvInfo.binDir);
      extraEnv.VIRTUAL_ENV = venvInfo.venvDir;
    }
    prependedPathEntries.push(path.join(sandboxRoot, 'node_modules', '.bin'));
    const shimDir = await ensurePosixPythonShim(path.join(sandboxParent, '.hce-bin'), process.env);
    if (shimDir) {
      prependedPathEntries.push(shimDir);
    }

    const childEnv = buildSanitizedChildEnv(sandboxRoot, extraEnv, {
      prependedPathEntries,
      allowPythonUserSite: true,
      interactiveUserShell: true,
      preserveHostHome: executionMode === 'local',
    });

    const spawnSpec = await buildHumanShellSpawnSpec({
      command: rawCommand,
      shellId: params.shellId,
      env: childEnv,
    });

    const cmdTimeout = Math.max(
      1000,
      typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : 600_000
    );

    const execRes = await spawnStreamedSegment({
      sessionId: params.sessionId,
      command: spawnSpec.command,
      args: spawnSpec.args,
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
      cwd: currentAbsCwd,
      env: childEnv,
      timeoutMs: cmdTimeout,
      onStdout: (chunk) => params.callbacks?.onStdout?.(chunk),
      onStderr: (chunk) => params.callbacks?.onStderr?.(chunk),
    });

    const afterMap = await snapshotSandboxFiles(sandboxRoot);
    const updatedFiles: WorkspaceFile[] = [];
    const deletedPaths: string[] = [];
    const createdFoldersSet = new Set<string>();

    for (const [relPath, content] of afterMap.entries()) {
      const prev = originalMap.get(relPath);
      if (prev === undefined || prev !== content) {
        updatedFiles.push({
          path: relPath,
          content,
          originalContent: prev ?? content,
          language: detectLanguageFromPath(relPath),
          lastModified: Date.now(),
        });
        const parts = relPath.split('/');
        for (let i = 1; i < parts.length; i++) {
          createdFoldersSet.add(parts.slice(0, i).join('/'));
        }
      }
    }
    for (const prevPath of originalMap.keys()) {
      if (!afterMap.has(prevPath)) {
        deletedPaths.push(prevPath);
      }
    }

    if (executionMode === 'cloud-sandbox') {
      try {
        const manifestPath = path.join(sandboxParent, SYNC_MANIFEST_FILENAME);
        await fs.writeFile(
          manifestPath,
          JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
          'utf8'
        );
      } catch {
        // ignore manifest write error
      }
    }

    return {
      stdout: execRes.stdout.replace(/\n$/, ''),
      stderr: execRes.stderr.replace(/\n$/, ''),
      exitCode: execRes.exitCode,
      newCwd: currentRelCwd,
      workspacePath: sandboxRoot,
      executionMode,
      platform: process.platform,
      clear: shouldClear,
      killed: execRes.killed,
      timedOut: execRes.timedOut,
      updatedFiles,
      deletedPaths,
      createdFolders: Array.from(createdFoldersSet),
    };
  }

  for (const seg of segments) {
    const currentAbsCwd = currentRelCwd
      ? resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd)
      : sandboxRoot;

    if (seg.cmd === 'clear') {
      shouldClear = true;
      continue;
    }

    if (seg.cmd === 'pwd') {
      const display = currentRelCwd ? `/${safeProjectName}/${currentRelCwd}` : `/${safeProjectName}`;
      emitStdout(`${display}\n`);
      continue;
    }

    if (seg.cmd === 'env' || seg.cmd === 'printenv') {
      const venvInfo = await detectWorkspaceVenv(sandboxRoot);
      const lines = [
        `TERM_PROGRAM=HafizCodeEditor`,
        `TERM_PROGRAM_VERSION=1.0`,
        `SHELL=${process.platform === 'win32' ? 'hce-terminal' : 'hce-bash'}`,
        `PWD=/${safeProjectName}${currentRelCwd ? `/${currentRelCwd}` : ''}`,
        `LANG=C.UTF-8`,
        venvInfo ? `VIRTUAL_ENV=${venvInfo.venvDir}` : '',
      ].filter(Boolean);
      emitStdout(`${lines.join('\n')}\n`);
      continue;
    }

    if (seg.cmd === 'which' || seg.cmd === 'where') {
      const targets = seg.args.filter((a) => !a.startsWith('-'));
      if (targets.length === 0) {
        emitStderr(`${seg.cmd}: missing command name\n`);
        exitCode = 1;
        break;
      }
      const foundPaths: string[] = [];
      let allFound = true;
      for (const t of targets) {
        const resolved = await resolveExecutable(t, { sandboxRoot, cwd: currentAbsCwd });
        if (resolved) {
          foundPaths.push(resolved.resolvedPath);
        } else {
          allFound = false;
          emitStderr(`${t}: not found\n`);
        }
      }
      if (foundPaths.length > 0) {
        emitStdout(`${foundPaths.join('\n')}\n`);
      }
      if (!allFound) {
        exitCode = 1;
        break;
      }
      continue;
    }

    if (seg.cmd === 'tree') {
      const targetRel = seg.args[0]
        ? currentRelCwd
          ? `${currentRelCwd}/${seg.args[0]}`
          : seg.args[0]
        : currentRelCwd;
      const targetAbs = targetRel ? resolveConfinedWorkspacePath(sandboxRoot, targetRel) : sandboxRoot;
      await assertRealPathWithinSandbox(realSandboxRoot, targetAbs);
      const treeLines = await buildDirectoryTree(targetAbs);
      emitStdout(`${[targetRel || '.', ...treeLines].join('\n')}\n`);
      continue;
    }

    if (seg.cmd === 'echo') {
      const outText = seg.args.join(' ');
      if (seg.redirectOut) {
        const target = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, target);
        await fs.mkdir(path.dirname(target), { recursive: true });
        if (seg.redirectOut.append) {
          await fs.appendFile(target, `${outText}\n`, 'utf8');
        } else {
          await fs.writeFile(target, `${outText}\n`, 'utf8');
        }
      } else {
        emitStdout(`${outText}\n`);
      }
      continue;
    }

    if (seg.cmd === 'cd') {
      const target = seg.args[0] ?? '';
      if (!target || target === '~' || target === '/' || target === '\\') {
        currentRelCwd = '';
        continue;
      }
      const resolvedAbs = resolveConfinedWorkspacePath(
        sandboxRoot,
        currentRelCwd ? `${currentRelCwd}/${target}` : target
      );
      await assertRealPathWithinSandbox(realSandboxRoot, resolvedAbs);
      try {
        const stat = await fs.stat(resolvedAbs);
        if (!stat.isDirectory()) {
          emitStderr(`cd: not a directory: ${target}\n`);
          exitCode = 1;
          break;
        }
        currentRelCwd = path.relative(sandboxRoot, resolvedAbs).replace(/\\/g, '/');
      } catch {
        emitStderr(`cd: no such file or directory: ${target}\n`);
        exitCode = 1;
        break;
      }
      continue;
    }

    if (seg.cmd === 'help') {
      emitStdout(
        `${[
          `Project Root: /${safeProjectName}`,
          'Supported commands (Cross-Platform Developer Terminal):',
          '  Runtimes:  python, python3, pip, pip3, pytest, node, npm, npx, tsc, tsx',
          '  Compilers: g++, clang++, gcc, javac, java',
          '  Git:       git status, git add, git reset, git commit, git push, git pull, git clone, git branch, git checkout, git log, git diff, git remote',
          '  Files:     ls / dir, tree, cat / type, grep / findstr, head, tail, wc, find, mkdir / md, touch, rm / del, cp / copy, mv / move, cd, pwd, echo, which / where, clear / cls',
        ].join('\n')}\n`
      );
      continue;
    }

    // Full Git subcommands
    if (seg.cmd === 'git') {
      validateGitArgsForSandbox(seg.args);
      const sub = seg.args[0] ?? '';
      const origMap = params.gitContext?.originalContents ?? {};
      const currentFilesNow = await snapshotSandboxFiles(sandboxRoot);
      const changedPaths = Array.from(currentFilesNow.entries())
        .filter(([p, content]) => origMap[p] !== content)
        .map(([p]) => p)
        .sort();

      if (!sub || sub === '--help') {
        emitStdout(
          'usage: git <command> [<args>]\nCommands: clone, status, add, reset, commit, push, pull, branch, checkout, switch, log, diff, remote, init\n'
        );
        continue;
      }

      if (sub === '--version') {
        try {
          const resolvedGit = await resolveExecutable('git', { sandboxRoot, cwd: currentAbsCwd });
          if (resolvedGit) {
            const spec = await buildSafeSpawnCommand(resolvedGit, seg.args);
            const execRes = await spawnStreamedSegment({
              sessionId: params.sessionId,
              command: spec.command,
              args: spec.args,
              cwd: currentAbsCwd,
              env: buildSanitizedChildEnv(sandboxRoot),
              timeoutMs: 10000,
            });
            emitStdout(execRes.stdout);
            if (execRes.stderr) emitStderr(execRes.stderr);
            exitCode = execRes.exitCode;
            continue;
          }
        } catch {}
        emitStdout('git version 2.40.0-HCE-Virtual\n');
        continue;
      }

      if (sub === 'init') {
        emitStdout(`Initialized Git repository in /${safeProjectName}/.git/ (branch: ${activeBranch})\n`);
        continue;
      }

      if (sub === 'remote') {
        if (params.gitContext?.repoUrl) {
          if (seg.args.includes('-v')) {
            emitStdout(
              `origin  ${params.gitContext.repoUrl}.git (fetch)\norigin  ${params.gitContext.repoUrl}.git (push)\n`
            );
          } else {
            emitStdout('origin\n');
          }
        } else {
          emitStdout('(no remote configured — clone a GitHub repo or sign in via Accounts to push)\n');
        }
        continue;
      }

      if (sub === 'branch') {
        const newName = seg.args[1];
        if (newName && !newName.startsWith('-')) {
          activeBranch = newName;
          if (params.gitContext?.repoUrl) {
            gitStatusUpdate = {
              repoUrl: params.gitContext.repoUrl,
              branch: activeBranch,
              headCommit: '',
              headMessage: '',
            };
          }
          emitStdout(`Created/selected branch '${activeBranch}'\n`);
        } else {
          emitStdout(`* ${activeBranch}\n`);
        }
        continue;
      }

      if (sub === 'checkout' || sub === 'switch') {
        const isNew = seg.args.includes('-b') || seg.args.includes('-c');
        const targetBranch = seg.args.filter((a, idx) => idx > 0 && !a.startsWith('-'))[0];
        if (!targetBranch) {
          emitStderr(`usage: git ${sub} ${isNew ? '-b ' : ''}<branch>\n`);
          exitCode = 1;
          break;
        }
        activeBranch = targetBranch;
        if (params.gitContext?.repoUrl) {
          gitStatusUpdate = {
            repoUrl: params.gitContext.repoUrl,
            branch: activeBranch,
            headCommit: '',
            headMessage: '',
          };
        }
        emitStdout(`Switched to ${isNew ? 'a new ' : ''}branch '${activeBranch}'\n`);
        continue;
      }

      if (sub === 'status') {
        const stagedList = changedPaths.filter((p) => stagedSet.has(p));
        const unstagedList = changedPaths.filter((p) => !stagedSet.has(p));
        const lines = [`On branch ${activeBranch}`];
        if (params.gitContext?.repoUrl) {
          lines.push(`Remote: ${params.gitContext.repoUrl}`);
        }
        if (changedPaths.length === 0) {
          lines.push('nothing to commit, working tree clean');
        } else {
          if (stagedList.length > 0) {
            lines.push('Changes to be committed:');
            for (const p of stagedList) {
              const label = origMap[p] === undefined ? 'new file' : 'modified';
              lines.push(`  ${label}:   ${p}`);
            }
          }
          if (unstagedList.length > 0) {
            lines.push('Changes not staged for commit:');
            for (const p of unstagedList) {
              const label = origMap[p] === undefined ? 'untracked' : 'modified';
              lines.push(`  ${label}:   ${p}`);
            }
          }
        }
        emitStdout(`${lines.join('\n')}\n`);
        continue;
      }

      if (sub === 'add') {
        const targets = seg.args.slice(1);
        if (targets.length === 0) {
          emitStderr('Nothing specified, nothing added. Use: git add . or git add <file>\n');
          exitCode = 1;
          break;
        }
        let addedCount = 0;
        for (const t of targets) {
          if (t === '.' || t === '-A' || t === '--all') {
            for (const p of changedPaths) {
              stagedSet.add(p);
              addedCount++;
            }
          } else {
            const relTarget = currentRelCwd ? `${currentRelCwd}/${t}` : t;
            const cleanTarget = relTarget.replace(/^\.\//, '').replace(/\/+$/, '');
            for (const p of changedPaths) {
              if (p === cleanTarget || p.startsWith(`${cleanTarget}/`)) {
                stagedSet.add(p);
                addedCount++;
              }
            }
          }
        }
        stageTouched = true;
        emitStdout(
          addedCount > 0
            ? `Staged ${addedCount} file(s) for commit.\n`
            : 'No modified files matched to stage.\n'
        );
        continue;
      }

      if (sub === 'reset') {
        const targets = seg.args.slice(1).filter((a) => !a.startsWith('-'));
        if (targets.length === 0) {
          stagedSet.clear();
          stageTouched = true;
          emitStdout('Unstaged all changes.\n');
        } else {
          for (const t of targets) {
            const clean = (currentRelCwd ? `${currentRelCwd}/${t}` : t).replace(/^\.\//, '');
            stagedSet.delete(clean);
          }
          stageTouched = true;
          emitStdout(`Unstaged ${targets.join(', ')}.\n`);
        }
        continue;
      }

      if (sub === 'commit') {
        const mIdx = seg.args.findIndex((a) => a === '-m' || a === '-am');
        const msg = mIdx !== -1 ? seg.args[mIdx + 1] : '';
        if (!msg || !msg.trim()) {
          emitStderr('error: please supply a commit message with -m "message"\n');
          exitCode = 1;
          break;
        }
        const isAllFlag = seg.args.includes('-a') || seg.args.includes('-am');
        const toCommit =
          isAllFlag || stagedSet.size === 0
            ? changedPaths
            : changedPaths.filter((p) => stagedSet.has(p));
        if (toCommit.length === 0) {
          emitStdout(`On branch ${activeBranch}\nnothing to commit, working tree clean\n`);
          continue;
        }
        lastCommitMessage = msg.trim();
        for (const p of toCommit) stagedSet.delete(p);
        stageTouched = true;
        gitCommitCreated = {
          message: lastCommitMessage,
          committedPaths: toCommit,
        };
        emitStdout(`[${activeBranch}] ${lastCommitMessage}\n ${toCommit.length} file(s) committed.\n`);
        continue;
      }

      if (sub === 'log') {
        const commits = params.gitContext?.commits ?? [];
        if (commits.length === 0) {
          emitStdout('No commits recorded in this session yet.\n');
        } else {
          emitStdout(
            `${commits
              .slice(0, 15)
              .map(
                (c) =>
                  `commit ${c.commitHash || 'local'} (${new Date(c.timestamp).toLocaleString()})\n    ${c.message}`
              )
              .join('\n\n')}\n`
          );
        }
        continue;
      }

      if (sub === 'diff') {
        const filterPath = seg.args[1];
        const diffs: string[] = [];
        for (const p of changedPaths) {
          if (filterPath && p !== filterPath) continue;
          diffs.push(`diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n(modified in workspace)`);
        }
        emitStdout(`${diffs.length ? diffs.join('\n') : 'No differences.'}\n`);
        continue;
      }

      if (sub === 'clone') {
        let branchArg: string | undefined;
        let repoArg = '';
        for (let idx = 1; idx < seg.args.length; idx++) {
          const tok = seg.args[idx];
          if ((tok === '-b' || tok === '--branch') && seg.args[idx + 1]) {
            branchArg = seg.args[++idx];
          } else if (!tok.startsWith('-') && !repoArg) {
            repoArg = tok;
          }
        }
        if (!repoArg) {
          emitStderr('usage: git clone [-b <branch>] <https://github.com/owner/repo>\n');
          exitCode = 1;
          break;
        }
        try {
          const cloned = await cloneGitHubRepository(repoArg, branchArg, params.gitContext?.token);
          if (params.files.length === 0) {
            clonedWorkspace = cloned;
            emitStdout(
              `Cloning into '${cloned.workspaceName}'...\nCloned ${cloned.repoUrl} (branch: ${cloned.branch}${cloned.headCommit ? ` @ ${cloned.headCommit}` : ''}) — opened ${Object.keys(cloned.files).length} files in workspace.\n`
            );
            return {
              stdout: stdoutChunks.join('\n'),
              stderr: '',
              exitCode: 0,
              newCwd: '',
              clear: false,
              updatedFiles: [],
              deletedPaths: [],
              createdFolders: [],
              clonedWorkspace,
            };
          } else {
            for (const [relPath, file] of Object.entries(cloned.files)) {
              const nestedRel = `${cloned.workspaceName}/${relPath}`;
              const dest = resolveConfinedWorkspacePath(sandboxRoot, nestedRel);
              await assertRealPathWithinSandbox(realSandboxRoot, dest);
              await fs.mkdir(path.dirname(dest), { recursive: true });
              await fs.writeFile(dest, file.content, 'utf8');
            }
            emitStdout(
              `Cloning into '${cloned.workspaceName}'...\nCloned ${Object.keys(cloned.files).length} files into ./${cloned.workspaceName}/ (use "Clone GitHub Repository..." to switch workspace root).\n`
            );
            continue;
          }
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : 'git clone failed.'}\n`);
          exitCode = 1;
          break;
        }
      }

      if (sub === 'pull') {
        if (!params.gitContext?.repoUrl) {
          emitStderr(
            'No GitHub repository is linked to this workspace yet. Use "Clone GitHub Repository..." or run: git clone https://github.com/<owner>/<repo>\n'
          );
          exitCode = 1;
          break;
        }
        const branchOverride =
          seg.args[2] && !seg.args[2].startsWith('-')
            ? seg.args[2]
            : seg.args[1] && seg.args[1] !== 'origin' && !seg.args[1].startsWith('-')
              ? seg.args[1]
              : params.gitContext.branch;
        const existingFilesMap: Record<
          string,
          { path: string; content: string; originalContent: string }
        > = {};
        for (const f of params.files) {
          existingFilesMap[f.path] = {
            path: f.path,
            content: f.content,
            originalContent: params.gitContext.originalContents?.[f.path] ?? f.content,
          };
        }
        try {
          const pullRes = await pullGitHubRepository({
            repoUrl: params.gitContext.repoUrl,
            branch: branchOverride,
            token: params.gitContext.token,
            existingFiles: existingFilesMap,
          });
          for (const updated of pullRes.updatedFiles) {
            const dest = resolveConfinedWorkspacePath(sandboxRoot, updated.path);
            await assertRealPathWithinSandbox(realSandboxRoot, dest);
            await fs.mkdir(path.dirname(dest), { recursive: true });
            await fs.writeFile(dest, updated.content, 'utf8');
          }
          for (const delPath of pullRes.deletedPaths) {
            const dest = resolveConfinedWorkspacePath(sandboxRoot, delPath);
            await assertRealPathWithinSandbox(realSandboxRoot, dest);
            await fs.rm(dest, { force: true }).catch(() => undefined);
          }
          gitStatusUpdate = {
            repoUrl: pullRes.repoUrl,
            branch: pullRes.branch,
            headCommit: pullRes.headCommit,
            headMessage: pullRes.headMessage,
          };
          emitStdout(
            `${[
              `From ${pullRes.repoUrl}`,
              ` * branch ${pullRes.branch} -> FETCH_HEAD (${pullRes.headCommit || 'HEAD'})`,
              pullRes.updatedFiles.length === 0 && pullRes.deletedPaths.length === 0
                ? 'Already up to date.'
                : `Updated ${pullRes.updatedFiles.length} file(s), removed ${pullRes.deletedPaths.length} file(s).`,
              pullRes.skippedConflicts.length > 0
                ? `Skipped ${pullRes.skippedConflicts.length} locally modified file(s): ${pullRes.skippedConflicts.join(', ')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n')}\n`
          );
          continue;
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : 'git pull failed.'}\n`);
          exitCode = 1;
          break;
        }
      }

      if (sub === 'push') {
        if (!params.gitContext?.token) {
          emitStderr(
            'GitHub authentication required: click the Accounts icon (bottom-left) to sign in to GitHub before pushing.\n'
          );
          exitCode = 1;
          break;
        }
        const argRepo = seg.args.find((a, idx) => idx > 0 && a.includes('github.com'));
        const targetRepo = argRepo || params.gitContext.repoUrl;
        if (!targetRepo) {
          emitStderr(
            'No GitHub remote linked. Clone a repository or push from the Source Control sidebar to set your GitHub repository URL.\n'
          );
          exitCode = 1;
          break;
        }
        const branchArg = seg.args
          .filter((a, idx) => idx > 0 && !a.startsWith('-') && a !== 'origin' && !a.includes('github.com'))
          .pop();
        const targetBranch = branchArg || activeBranch;

        try {
          const filesToPush = Array.from(currentFilesNow.entries()).map(([p, content]) => ({
            path: p,
            content,
          }));
          const pushRes = await pushGitHubRepository({
            repoUrl: targetRepo,
            branch: targetBranch,
            token: params.gitContext.token,
            commitMessage: lastCommitMessage || `Update from Hafiz Code Editor`,
            authorName: params.gitContext.authorName,
            authorEmail: params.gitContext.authorEmail,
            files: filesToPush,
          });
          gitStatusUpdate = {
            repoUrl: pushRes.repoUrl,
            branch: pushRes.branch,
            headCommit: pushRes.headCommit,
            headMessage: pushRes.headMessage,
          };
          if (!pushRes.nothingToCommit) {
            gitCommitCreated = {
              message: pushRes.headMessage,
              committedPaths: filesToPush.map((f) => f.path),
              pushed: true,
              commitHash: pushRes.headCommit,
            };
          }
          emitStdout(
            `${
              pushRes.nothingToCommit
                ? `Everything up-to-date on ${pushRes.repoUrl} (${pushRes.branch}).`
                : `To ${pushRes.repoUrl}.git\n   ${pushRes.headCommit || 'HEAD'}  HEAD -> ${pushRes.branch} (${pushRes.filesPushed} files synced)`
            }\n`
          );
          continue;
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : 'git push failed.'}\n`);
          exitCode = 1;
          break;
        }
      }

      emitStderr(
        `git: '${sub}' is not supported here. Try: status, add, reset, commit, push, pull, clone, branch, checkout, log, diff, remote.\n`
      );
      exitCode = 1;
      break;
    }

    const isCompiledBinary = isWorkspaceCompiledBinaryInvocation(seg.cmd);
    if (!ALLOWED_BINARIES.has(seg.cmd) && !isCompiledBinary) {
      emitStderr(
        `hce-sh: command not available in workspace sandbox: ${seg.cmd}. Type 'help' for supported commands.\n`
      );
      exitCode = 127;
      break;
    }

    if (isCompiledBinary) {
      const binAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.cmd);
      await assertRealPathWithinSandbox(realSandboxRoot, binAbs);
    }

    validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, currentAbsCwd, {
      callerContext: params.callerContext,
    });

    const resolvedExec = await resolveExecutable(seg.cmd, {
      sandboxRoot,
      cwd: currentAbsCwd,
    });

    if (!resolvedExec) {
      // Fall back to confined Node-based implementation for core file ops (important on Windows without Git Bash)
      const builtinResult = await runBuiltinFileCommandFallback({
        cmd: seg.cmd,
        args: seg.args,
        sandboxRoot,
        realSandboxRoot,
        currentAbsCwd,
      });
      if (builtinResult.handled) {
        if (builtinResult.stdout) {
          if (seg.redirectOut) {
            const target = resolveConfinedWorkspacePath(
              sandboxRoot,
              currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
            );
            await assertRealPathWithinSandbox(realSandboxRoot, target);
            await fs.mkdir(path.dirname(target), { recursive: true });
            if (seg.redirectOut.append) {
              await fs.appendFile(target, `${builtinResult.stdout}\n`, 'utf8');
            } else {
              await fs.writeFile(target, `${builtinResult.stdout}\n`, 'utf8');
            }
          } else {
            emitStdout(`${builtinResult.stdout}\n`);
          }
        }
        if (builtinResult.stderr) {
          emitStderr(`${builtinResult.stderr}\n`);
        }
        exitCode = builtinResult.exitCode;
        if (exitCode !== 0) break;
        continue;
      }

      const hint =
        TOOLCHAIN_AVAILABILITY_HINTS[seg.cmd] ||
        `Executable "${seg.cmd}" could not be found on this host (checked workspace .venv, node_modules/.bin, and system PATH).`;
      emitStderr(`${hint}\n`);
      exitCode = 127;
      break;
    }

    const cmdTimeout = Math.max(
      1000,
      Math.min(300_000, typeof params.timeoutMs === 'number' ? params.timeoutMs : 60_000)
    );

    try {
      await assertRealPathWithinSandbox(realSandboxRoot, currentAbsCwd);
      const isPipInvocation =
        seg.cmd === 'pip' ||
        seg.cmd === 'pip3' ||
        ((seg.cmd === 'python' || seg.cmd === 'python3') && seg.args[0] === '-m' && seg.args[1] === 'pip');

      for (const arg of seg.args) {
        if (!arg) continue;
        const candidate =
          arg.startsWith('--') && arg.includes('=')
            ? arg.slice(arg.indexOf('=') + 1)
            : arg.startsWith('-')
              ? ''
              : arg;
        if (!candidate) continue;
        if (isPipInvocation && !candidate.includes('/') && !candidate.includes('\\') && !candidate.includes('..')) {
          continue;
        }
        const resolvedArg = resolveConfinedWorkspacePath(currentAbsCwd, candidate);
        await assertRealPathWithinSandbox(realSandboxRoot, resolvedArg);
      }
      if (seg.redirectOut) {
        const redirectAbs = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, redirectAbs);
      }

      // Auto-create parent directory for compiler `-o .hce-bin/...` output flags
      const oIdx = seg.args.indexOf('-o');
      if (oIdx !== -1 && seg.args[oIdx + 1]) {
        const outAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.args[oIdx + 1]);
        await assertRealPathWithinSandbox(realSandboxRoot, outAbs);
        await fs.mkdir(path.dirname(outAbs), { recursive: true });
      }
      const dIdx = seg.args.indexOf('-d');
      if (seg.cmd === 'javac' && dIdx !== -1 && seg.args[dIdx + 1]) {
        const outAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.args[dIdx + 1]);
        await assertRealPathWithinSandbox(realSandboxRoot, outAbs);
        await fs.mkdir(outAbs, { recursive: true });
      }

      const venvInfo = await detectWorkspaceVenv(sandboxRoot);
      const prependedPathEntries: string[] = [];
      const extraEnv: Record<string, string> = {};
      if (venvInfo) {
        prependedPathEntries.push(venvInfo.binDir);
        extraEnv.VIRTUAL_ENV = venvInfo.venvDir;
      }
      prependedPathEntries.push(path.join(sandboxRoot, 'node_modules', '.bin'));

      const childEnv = buildSanitizedChildEnv(sandboxRoot, extraEnv, {
        prependedPathEntries,
        allowPythonUserSite: true,
      });
      const spawnSpec = await buildSafeSpawnCommand(resolvedExec, seg.args, { env: childEnv });

      const execRes = await spawnStreamedSegment({
        sessionId: params.sessionId,
        command: spawnSpec.command,
        args: spawnSpec.args,
        windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
        cwd: currentAbsCwd,
        env: childEnv,
        timeoutMs: cmdTimeout,
        captureOnlyStdout: Boolean(seg.redirectOut),
        onStdout: (chunk) => params.callbacks?.onStdout?.(chunk),
        onStderr: (chunk) => params.callbacks?.onStderr?.(chunk),
      });

      if (seg.redirectOut) {
        const target = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, target);
        await fs.mkdir(path.dirname(target), { recursive: true });
        if (seg.redirectOut.append) {
          await fs.appendFile(target, execRes.stdout, 'utf8');
        } else {
          await fs.writeFile(target, execRes.stdout, 'utf8');
        }
      } else if (execRes.stdout) {
        stdoutChunks.push(execRes.stdout.replace(/\n$/, ''));
      }
      if (execRes.stderr) {
        stderrChunks.push(execRes.stderr.replace(/\n$/, ''));
      }
      exitCode = execRes.exitCode;
      processKilled = execRes.killed;
      processTimedOut = execRes.timedOut;
      if (exitCode !== 0) {
        break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitStderr(`${msg}\n`);
      exitCode = 1;
      break;
    }
  }

  const afterMap = await snapshotSandboxFiles(sandboxRoot);
  const updatedFiles: WorkspaceFile[] = [];
  const deletedPaths: string[] = [];
  const createdFoldersSet = new Set<string>();

  for (const [relPath, content] of afterMap.entries()) {
    const prev = originalMap.get(relPath);
    if (prev === undefined || prev !== content) {
      updatedFiles.push({
        path: relPath,
        content,
        originalContent: prev ?? content,
        language: detectLanguageFromPath(relPath),
        lastModified: Date.now(),
      });
      const parts = relPath.split('/');
      for (let i = 1; i < parts.length; i++) {
        createdFoldersSet.add(parts.slice(0, i).join('/'));
      }
    }
  }

  for (const prevPath of originalMap.keys()) {
    if (!afterMap.has(prevPath)) {
      deletedPaths.push(prevPath);
    }
  }

  // Update manifest so IDE-deleted files aren't desynchronized
  if (executionMode === 'cloud-sandbox') {
    try {
      const manifestPath = path.join(sandboxParent, SYNC_MANIFEST_FILENAME);
      await fs.writeFile(
        manifestPath,
        JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
        'utf8'
      );
    } catch {
      // ignore manifest write error
    }
  }

  return {
    stdout: stdoutChunks.join('\n'),
    stderr: stderrChunks.join('\n'),
    exitCode,
    newCwd: currentRelCwd,
    workspacePath: sandboxRoot,
    executionMode,
    platform: process.platform,
    clear: shouldClear,
    killed: processKilled,
    timedOut: processTimedOut,
    updatedFiles,
    deletedPaths,
    createdFolders: Array.from(createdFoldersSet),
    clonedWorkspace,
    gitStatusUpdate,
    gitStageUpdate: stageTouched ? { stagedPaths: Array.from(stagedSet) } : undefined,
    gitCommitCreated,
  };
}
