import { execFile } from 'node:child_process';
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
  clear?: boolean;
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

const ALLOWED_BINARIES = new Set([
  'python3',
  'python',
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
  'gradle',
  'javac',
  'java',
  'pyinstaller',
  'makensis',
]);

const TOOLCHAIN_AVAILABILITY_HINTS: Record<string, string> = {
  gradle: 'Gradle / Android SDK is not installed in this Linux container. Use `build_deliverable_package` with target "android-apk" to bundle a validated Android Gradle & GitHub Actions APK build kit, or run locally with Android Studio.',
  javac: 'Java JDK (javac) is not installed in this Linux container.',
  java: 'Java Runtime (java) is not installed in this Linux container.',
  pyinstaller: 'PyInstaller is not installed in this Linux container. Use `build_deliverable_package` with target "desktop-python" or "windows-exe" to bundle a validated PyInstaller + Inno Setup installer kit for Desktop.',
  makensis: 'NSIS (makensis) is not installed in this Linux container. Use `build_deliverable_package` with target "windows-exe" to generate the NSIS/Inno Setup Windows installer kit.',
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

async function assertRealPathWithinSandbox(realSandboxRoot: string, targetPath: string): Promise<void> {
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

const SAFE_PYTHON_MODULES = new Set(['unittest', 'py_compile', 'doctest', 'pytest', 'json.tool']);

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

export function validateArgsForSandbox(
  cmd: string,
  args: string[],
  sandboxRoot: string,
  cwdDir: string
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

  if (cmd === 'python3' || cmd === 'python') {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (
        arg === '-c' ||
        arg === '--command' ||
        arg === '-i' ||
        arg === '--interactive' ||
        arg === '-' ||
        /^-[A-Za-z]*[ci]/.test(arg) ||
        arg.startsWith('--command=')
      ) {
        throw new Error(
          `Inline or interactive Python execution flag "${arg}" is blocked. Write code to a workspace .py file and run python3 <file.py> instead.`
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

const SKIP_SYNC_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv']);

async function snapshotSandboxFiles(rootDir: string): Promise<Map<string, string>> {
  const map = new Map<string, string>();

  async function walk(dir: string, prefix: string) {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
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
  const visible = entries.filter((e) => !SKIP_SYNC_DIRS.has(e.name));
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

export async function runWorkspaceCommand(params: {
  sessionId: string;
  workspaceName: string;
  command: string;
  cwd: string;
  files: IncomingTerminalFile[];
  folders: string[];
  timeoutMs?: number;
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
  const segments = parseCommandSegments(params.command);
  if (segments.length === 0) {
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

  const safeProjectName =
    (params.workspaceName || 'workspace').replace(/[^A-Za-z0-9._-]/g, '_') || 'workspace';
  const sessionHash = crypto.createHash('sha256').update(params.sessionId || 'default').digest('hex').slice(0, 12);
  const sandboxParent = path.join(os.tmpdir(), 'hce-terminal-sandboxes', sessionHash);
  const sandboxRoot = path.join(sandboxParent, safeProjectName);

  await fs.rm(sandboxParent, { recursive: true, force: true }).catch(() => undefined);
  await fs.mkdir(sandboxRoot, { recursive: true });
  const realSandboxRoot = await fs.realpath(sandboxRoot);

  const originalMap = new Map<string, string>();
  try {
    for (const f of params.files) {
      if (!f.path || f.content.length > 1_000_000) continue;
      const checkedPath = validateWorkspaceRelativePath(f.path);
      if (!checkedPath.ok) {
        throw new Error(checkedPath.error);
      }
      const full = resolveConfinedWorkspacePath(sandboxRoot, checkedPath.path);
      await assertRealPathWithinSandbox(realSandboxRoot, full);
      await fs.mkdir(path.dirname(full), { recursive: true });
      await fs.writeFile(full, f.content, 'utf8');
      originalMap.set(checkedPath.path, f.content);
    }
    for (const folder of params.folders) {
      const checkedFolder = validateWorkspaceRelativePath(folder, { allowEmpty: true });
      if (!checkedFolder.ok) {
        throw new Error(checkedFolder.error);
      }
      if (!checkedFolder.path) continue;
      const full = resolveConfinedWorkspacePath(sandboxRoot, checkedFolder.path);
      await assertRealPathWithinSandbox(realSandboxRoot, full);
      await fs.mkdir(full, { recursive: true });
    }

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
      await fs.mkdir(checkDir, { recursive: true });
    }

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    let exitCode = 0;
    let shouldClear = false;
    let clonedWorkspace: ClonedWorkspaceResult | undefined;
    let gitStatusUpdate:
      | { repoUrl: string; branch: string; headCommit: string; headMessage: string }
      | undefined;
    let stagedSet = new Set<string>(params.gitContext?.stagedPaths ?? []);
    let stageTouched = false;
    let gitCommitCreated:
      | { message: string; committedPaths: string[]; pushed?: boolean; commitHash?: string }
      | undefined;
    let activeBranch = params.gitContext?.branch || 'main';
    let lastCommitMessage = params.gitContext?.commits?.[0]?.message || '';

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
        stdoutChunks.push(display);
        continue;
      }

      if (seg.cmd === 'env' || seg.cmd === 'printenv') {
        stdoutChunks.push(
          [
            `TERM_PROGRAM=HafizCodeEditor`,
            `TERM_PROGRAM_VERSION=1.0`,
            `SHELL=hce-bash`,
            `PWD=/${safeProjectName}${currentRelCwd ? `/${currentRelCwd}` : ''}`,
            `LANG=C.UTF-8`,
          ].join('\n')
        );
        continue;
      }

      if (seg.cmd === 'tree') {
        const targetRel = seg.args[0] ? (currentRelCwd ? `${currentRelCwd}/${seg.args[0]}` : seg.args[0]) : currentRelCwd;
        const targetAbs = targetRel ? resolveConfinedWorkspacePath(sandboxRoot, targetRel) : sandboxRoot;
        await assertRealPathWithinSandbox(realSandboxRoot, targetAbs);
        const treeLines = await buildDirectoryTree(targetAbs);
        stdoutChunks.push([targetRel || '.', ...treeLines].join('\n'));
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
          stdoutChunks.push(outText);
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
            stderrChunks.push(`cd: not a directory: ${target}`);
            exitCode = 1;
            break;
          }
          currentRelCwd = path.relative(sandboxRoot, resolvedAbs).replace(/\\/g, '/');
        } catch {
          stderrChunks.push(`cd: no such file or directory: ${target}`);
          exitCode = 1;
          break;
        }
        continue;
      }

      if (seg.cmd === 'help') {
        stdoutChunks.push(
          [
            `Project Root: /${safeProjectName}`,
            'Supported commands (VS Code Bash & PowerShell parity):',
            '  Runtime:   python3, python, node, npm, npx, pytest, pip',
            '  Git:       git status, git add, git reset, git commit, git push, git pull, git clone, git branch, git checkout, git log, git diff, git remote',
            '  Files:     ls / dir, tree, cat / type, grep / findstr, head, tail, wc, find, mkdir / md, touch, rm / del, cp / copy, mv / move, cd, pwd, echo, clear / cls',
          ].join('\n')
        );
        continue;
      }

      // Full VS Code-style Git subcommands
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
          stdoutChunks.push(
            'usage: git <command> [<args>]\nCommands: clone, status, add, reset, commit, push, pull, branch, checkout, switch, log, diff, remote, init'
          );
          continue;
        }

        if (sub === 'init') {
          stdoutChunks.push(`Initialized Git repository in /${safeProjectName}/.git/ (branch: ${activeBranch})`);
          continue;
        }

        if (sub === 'remote') {
          if (params.gitContext?.repoUrl) {
            if (seg.args.includes('-v')) {
              stdoutChunks.push(
                `origin  ${params.gitContext.repoUrl}.git (fetch)\norigin  ${params.gitContext.repoUrl}.git (push)`
              );
            } else {
              stdoutChunks.push('origin');
            }
          } else {
            stdoutChunks.push('(no remote configured — clone a GitHub repo or sign in via Accounts to push)');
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
            stdoutChunks.push(`Created/selected branch '${activeBranch}'`);
          } else {
            stdoutChunks.push(`* ${activeBranch}`);
          }
          continue;
        }

        if (sub === 'checkout' || sub === 'switch') {
          const isNew = seg.args.includes('-b') || seg.args.includes('-c');
          const targetBranch = seg.args.filter((a, idx) => idx > 0 && !a.startsWith('-'))[0];
          if (!targetBranch) {
            stderrChunks.push(`usage: git ${sub} ${isNew ? '-b ' : ''}<branch>`);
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
          stdoutChunks.push(`Switched to ${isNew ? 'a new ' : ''}branch '${activeBranch}'`);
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
          stdoutChunks.push(lines.join('\n'));
          continue;
        }

        if (sub === 'add') {
          const targets = seg.args.slice(1);
          if (targets.length === 0) {
            stderrChunks.push('Nothing specified, nothing added. Use: git add . or git add <file>');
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
          stdoutChunks.push(
            addedCount > 0
              ? `Staged ${addedCount} file(s) for commit.`
              : 'No modified files matched to stage.'
          );
          continue;
        }

        if (sub === 'reset') {
          const targets = seg.args.slice(1).filter((a) => !a.startsWith('-'));
          if (targets.length === 0) {
            stagedSet.clear();
            stageTouched = true;
            stdoutChunks.push('Unstaged all changes.');
          } else {
            for (const t of targets) {
              const clean = (currentRelCwd ? `${currentRelCwd}/${t}` : t).replace(/^\.\//, '');
              stagedSet.delete(clean);
            }
            stageTouched = true;
            stdoutChunks.push(`Unstaged ${targets.join(', ')}.`);
          }
          continue;
        }

        if (sub === 'commit') {
          const mIdx = seg.args.findIndex((a) => a === '-m' || a === '-am');
          const msg = mIdx !== -1 ? seg.args[mIdx + 1] : '';
          if (!msg || !msg.trim()) {
            stderrChunks.push('error: please supply a commit message with -m "message"');
            exitCode = 1;
            break;
          }
          const isAllFlag = seg.args.includes('-a') || seg.args.includes('-am');
          const toCommit =
            isAllFlag || stagedSet.size === 0
              ? changedPaths
              : changedPaths.filter((p) => stagedSet.has(p));
          if (toCommit.length === 0) {
            stdoutChunks.push(`On branch ${activeBranch}\nnothing to commit, working tree clean`);
            continue;
          }
          lastCommitMessage = msg.trim();
          for (const p of toCommit) stagedSet.delete(p);
          stageTouched = true;
          gitCommitCreated = {
            message: lastCommitMessage,
            committedPaths: toCommit,
          };
          stdoutChunks.push(`[${activeBranch}] ${lastCommitMessage}\n ${toCommit.length} file(s) committed.`);
          continue;
        }

        if (sub === 'log') {
          const commits = params.gitContext?.commits ?? [];
          if (commits.length === 0) {
            stdoutChunks.push('No commits recorded in this session yet.');
          } else {
            stdoutChunks.push(
              commits
                .slice(0, 15)
                .map(
                  (c) =>
                    `commit ${c.commitHash || 'local'} (${new Date(c.timestamp).toLocaleString()})\n    ${c.message}`
                )
                .join('\n\n')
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
          stdoutChunks.push(diffs.length ? diffs.join('\n') : 'No differences.');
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
            stderrChunks.push('usage: git clone [-b <branch>] <https://github.com/owner/repo>');
            exitCode = 1;
            break;
          }
          try {
            const cloned = await cloneGitHubRepository(repoArg, branchArg, params.gitContext?.token);
            if (params.files.length === 0) {
              clonedWorkspace = cloned;
              stdoutChunks.push(
                `Cloning into '${cloned.workspaceName}'...\nCloned ${cloned.repoUrl} (branch: ${cloned.branch}${cloned.headCommit ? ` @ ${cloned.headCommit}` : ''}) — opened ${Object.keys(cloned.files).length} files in workspace.`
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
              stdoutChunks.push(
                `Cloning into '${cloned.workspaceName}'...\nCloned ${Object.keys(cloned.files).length} files into ./${cloned.workspaceName}/ (use "Clone GitHub Repository..." to switch workspace root).`
              );
              continue;
            }
          } catch (err) {
            stderrChunks.push(err instanceof Error ? err.message : 'git clone failed.');
            exitCode = 1;
            break;
          }
        }

        if (sub === 'pull') {
          if (!params.gitContext?.repoUrl) {
            stderrChunks.push(
              'No GitHub repository is linked to this workspace yet. Use "Clone GitHub Repository..." or run: git clone https://github.com/<owner>/<repo>'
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
            stdoutChunks.push(
              [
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
                .join('\n')
            );
            continue;
          } catch (err) {
            stderrChunks.push(err instanceof Error ? err.message : 'git pull failed.');
            exitCode = 1;
            break;
          }
        }

        if (sub === 'push') {
          if (!params.gitContext?.token) {
            stderrChunks.push(
              'GitHub authentication required: click the Accounts icon (bottom-left) to sign in to GitHub before pushing.'
            );
            exitCode = 1;
            break;
          }
          const argRepo = seg.args.find((a, idx) => idx > 0 && a.includes('github.com'));
          const targetRepo = argRepo || params.gitContext.repoUrl;
          if (!targetRepo) {
            stderrChunks.push(
              'No GitHub remote linked. Clone a repository or push from the Source Control sidebar to set your GitHub repository URL.'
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
            stdoutChunks.push(
              pushRes.nothingToCommit
                ? `Everything up-to-date on ${pushRes.repoUrl} (${pushRes.branch}).`
                : `To ${pushRes.repoUrl}.git\n   ${pushRes.headCommit || 'HEAD'}  HEAD -> ${pushRes.branch} (${pushRes.filesPushed} files synced)`
            );
            continue;
          } catch (err) {
            stderrChunks.push(err instanceof Error ? err.message : 'git push failed.');
            exitCode = 1;
            break;
          }
        }

        stderrChunks.push(
          `git: '${sub}' is not supported here. Try: status, add, reset, commit, push, pull, clone, branch, checkout, log, diff, remote.`
        );
        exitCode = 1;
        break;
      }

      if (!ALLOWED_BINARIES.has(seg.cmd)) {
        stderrChunks.push(
          `hce-sh: command not available in workspace sandbox: ${seg.cmd}. Type 'help' for supported VS Code / Bash / PowerShell commands.`
        );
        exitCode = 127;
        break;
      }

      validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, currentAbsCwd);

      if (TOOLCHAIN_AVAILABILITY_HINTS[seg.cmd]) {
        try {
          await execFileAsync('which', [seg.cmd], { timeout: 2500 });
        } catch {
          stderrChunks.push(TOOLCHAIN_AVAILABILITY_HINTS[seg.cmd]);
          exitCode = 127;
          break;
        }
      }

      const cmdTimeout = Math.max(
        1000,
        Math.min(120000, typeof params.timeoutMs === 'number' ? params.timeoutMs : 15000)
      );

      try {
        await assertRealPathWithinSandbox(realSandboxRoot, currentAbsCwd);
        for (const arg of seg.args) {
          if (!arg) continue;
          const candidate =
            arg.startsWith('--') && arg.includes('=')
              ? arg.slice(arg.indexOf('=') + 1)
              : arg.startsWith('-')
                ? ''
                : arg;
          if (!candidate) continue;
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
        const { stdout, stderr } = await execFileAsync(seg.cmd, seg.args, {
          cwd: currentAbsCwd,
          timeout: cmdTimeout,
          maxBuffer: 1024 * 1024,
          env: buildSanitizedChildEnv(sandboxRoot),
        });
        if (seg.redirectOut) {
          const target = resolveConfinedWorkspacePath(
            sandboxRoot,
            currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
          );
          await assertRealPathWithinSandbox(realSandboxRoot, target);
          await fs.mkdir(path.dirname(target), { recursive: true });
          if (seg.redirectOut.append) {
            await fs.appendFile(target, stdout, 'utf8');
          } else {
            await fs.writeFile(target, stdout, 'utf8');
          }
        } else if (stdout) {
          stdoutChunks.push(stdout.replace(/\n$/, ''));
        }
        if (stderr) stderrChunks.push(stderr.replace(/\n$/, ''));
      } catch (err) {
        const execErr = err as { code?: number | string; stdout?: string; stderr?: string; message?: string };
        if (execErr.stdout) stdoutChunks.push(execErr.stdout.replace(/\n$/, ''));
        if (execErr.stderr) {
          stderrChunks.push(execErr.stderr.replace(/\n$/, ''));
        } else if (execErr.message) {
          stderrChunks.push(execErr.message);
        }
        exitCode = typeof execErr.code === 'number' ? execErr.code : 1;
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

    return {
      stdout: stdoutChunks.join('\n'),
      stderr: stderrChunks.join('\n'),
      exitCode,
      newCwd: currentRelCwd,
      clear: shouldClear,
      updatedFiles,
      deletedPaths,
      createdFolders: Array.from(createdFoldersSet),
      clonedWorkspace,
      gitStatusUpdate,
      gitStageUpdate: stageTouched ? { stagedPaths: Array.from(stagedSet) } : undefined,
      gitCommitCreated,
    };
  } finally {
    await fs.rm(sandboxParent, { recursive: true, force: true }).catch(() => undefined);
  }
}
