import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildSanitizedChildEnv } from './security.ts';

const execFileAsync = promisify(execFile);

export interface FilesystemProbe {
  stat(targetPath: string): Promise<{ isFile(): boolean; isDirectory(): boolean; size: number }>;
  readdir?(dirPath: string): Promise<string[]>;
}

const defaultFsProbe: FilesystemProbe = {
  stat: (targetPath) => fs.stat(targetPath),
  readdir: (dirPath) => fs.readdir(dirPath),
};

export interface ResolvedExecutable {
  resolvedPath: string;
  prependArgs?: string[];
  isBatchScript: boolean;
  viaVenv: boolean;
  source: string;
}

export type ShellId =
  | 'pwsh'
  | 'powershell'
  | 'cmd'
  | 'git-bash'
  | 'bash'
  | 'zsh'
  | 'sh';

export interface DetectedShellInfo {
  id: ShellId;
  label: string;
  executable: string;
  args: string[];
  available: boolean;
  isDefault: boolean;
}

export interface WorkspaceVenvInfo {
  venvName: string;
  venvDir: string;
  binDir: string;
  pythonBin: string;
  pipBin?: string;
  activateSh?: string;
  activatePs1?: string;
  activateBat?: string;
}

export interface SafeSpawnSpec {
  command: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  resolved: ResolvedExecutable;
}

function getEnvValueCI(env: NodeJS.ProcessEnv, key: string): string {
  if (env[key] !== undefined) return env[key] ?? '';
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v !== undefined) {
      return v;
    }
  }
  return '';
}

function getPathModule(platform: NodeJS.Platform) {
  return platform === 'win32' ? path.win32 : path.posix;
}

function isWindowsBatchFile(filePath: string): boolean {
  return /\.(?:cmd|bat)$/i.test(filePath);
}

function isWindowsStoreStub(filePath: string, size: number, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return false;
  return /\\Microsoft\\WindowsApps\\/i.test(filePath) && size === 0;
}

async function probeExecutableFile(
  candidate: string,
  platform: NodeJS.Platform,
  fsProbe: FilesystemProbe
): Promise<{ exists: boolean; stub: boolean }> {
  try {
    const stat = await fsProbe.stat(candidate);
    if (!stat.isFile()) return { exists: false, stub: false };
    if (isWindowsStoreStub(candidate, stat.size, platform)) {
      return { exists: false, stub: true };
    }
    return { exists: true, stub: false };
  } catch {
    return { exists: false, stub: false };
  }
}

export async function detectWorkspaceVenv(
  sandboxRoot: string | undefined,
  options: { platform?: NodeJS.Platform; fsProbe?: FilesystemProbe } = {}
): Promise<WorkspaceVenvInfo | null> {
  if (!sandboxRoot) return null;
  const platform = options.platform ?? process.platform;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const p = getPathModule(platform);

  for (const venvName of ['.venv', 'venv']) {
    const venvDir = p.join(sandboxRoot, venvName);
    const binDir = platform === 'win32' ? p.join(venvDir, 'Scripts') : p.join(venvDir, 'bin');
    const pythonCandidates =
      platform === 'win32'
        ? [p.join(binDir, 'python.exe'), p.join(binDir, 'python3.exe')]
        : [p.join(binDir, 'python3'), p.join(binDir, 'python')];

    for (const pyCand of pythonCandidates) {
      const probed = await probeExecutableFile(pyCand, platform, fsProbe);
      if (probed.exists) {
        const pipCandidates =
          platform === 'win32'
            ? [p.join(binDir, 'pip.exe'), p.join(binDir, 'pip3.exe')]
            : [p.join(binDir, 'pip3'), p.join(binDir, 'pip')];
        let pipBin: string | undefined;
        for (const pipCand of pipCandidates) {
          const pipProbe = await probeExecutableFile(pipCand, platform, fsProbe);
          if (pipProbe.exists) {
            pipBin = pipCand;
            break;
          }
        }
        const activateShCand = p.join(binDir, 'activate');
        const activatePs1Cand = p.join(binDir, 'Activate.ps1');
        const activateBatCand = p.join(binDir, 'activate.bat');
        const [shProbe, ps1Probe, batProbe] = await Promise.all([
          probeExecutableFile(activateShCand, platform, fsProbe),
          probeExecutableFile(activatePs1Cand, platform, fsProbe),
          probeExecutableFile(activateBatCand, platform, fsProbe),
        ]);
        return {
          venvName,
          venvDir,
          binDir,
          pythonBin: pyCand,
          pipBin,
          activateSh: shProbe.exists ? activateShCand : undefined,
          activatePs1: ps1Probe.exists ? activatePs1Cand : undefined,
          activateBat: batProbe.exists ? activateBatCand : undefined,
        };
      }
    }
  }
  return null;
}

async function getWindowsFallbackPythonDirs(
  env: NodeJS.ProcessEnv,
  fsProbe: FilesystemProbe
): Promise<string[]> {
  const winPath = path.win32;
  const candidateDirs: string[] = [];

  const localAppData = getEnvValueCI(env, 'LOCALAPPDATA');
  const programFiles = getEnvValueCI(env, 'ProgramFiles') || 'C:\\Program Files';
  const programW6432 = getEnvValueCI(env, 'ProgramW6432');
  const userProfile = getEnvValueCI(env, 'USERPROFILE');
  const programData = getEnvValueCI(env, 'ProgramData') || 'C:\\ProgramData';
  const winDir = getEnvValueCI(env, 'WINDIR') || getEnvValueCI(env, 'SystemRoot') || 'C:\\Windows';

  const parentRoots = [
    localAppData ? winPath.join(localAppData, 'Programs', 'Python') : '',
    programFiles,
    programW6432 && programW6432 !== programFiles ? programW6432 : '',
    'C:\\',
  ].filter(Boolean);

  for (const parent of parentRoots) {
    try {
      const entries = (await fsProbe.readdir?.(parent)) ?? [];
      const pyDirs = entries
        .filter((name) => /^Python3\d+$/i.test(name))
        .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const dirName of pyDirs) {
        const fullDir = winPath.join(parent, dirName);
        candidateDirs.push(fullDir);
        candidateDirs.push(winPath.join(fullDir, 'Scripts'));
      }
    } catch {
      // directory might not exist
    }
  }

  // Fallback well-known versioned paths in case readdir is mocked/omitted
  for (const ver of ['313', '312', '311', '310', '39']) {
    if (localAppData) {
      candidateDirs.push(winPath.join(localAppData, 'Programs', 'Python', `Python${ver}`));
      candidateDirs.push(winPath.join(localAppData, 'Programs', 'Python', `Python${ver}`, 'Scripts'));
    }
    candidateDirs.push(winPath.join(programFiles, `Python${ver}`));
    candidateDirs.push(`C:\\Python${ver}`);
  }

  if (userProfile) {
    candidateDirs.push(winPath.join(userProfile, 'anaconda3'));
    candidateDirs.push(winPath.join(userProfile, 'miniconda3'));
    candidateDirs.push(winPath.join(userProfile, 'AppData', 'Local', 'anaconda3'));
    candidateDirs.push(winPath.join(userProfile, 'AppData', 'Local', 'miniconda3'));
  }
  candidateDirs.push(winPath.join(programData, 'Anaconda3'));
  candidateDirs.push(winPath.join(programData, 'Miniconda3'));

  if (localAppData) {
    candidateDirs.push(winPath.join(localAppData, 'Programs', 'Python', 'Launcher'));
  }
  candidateDirs.push(winDir);

  return candidateDirs;
}

async function getWindowsFallbackGitDirs(
  env: NodeJS.ProcessEnv,
  fsProbe: FilesystemProbe
): Promise<string[]> {
  const winPath = path.win32;
  const candidateDirs: string[] = [];
  const programFiles = getEnvValueCI(env, 'ProgramFiles') || 'C:\\Program Files';
  const programFilesX86 = getEnvValueCI(env, 'ProgramFiles(x86)') || 'C:\\Program Files (x86)';
  const localAppData = getEnvValueCI(env, 'LOCALAPPDATA');
  const programData = getEnvValueCI(env, 'ProgramData') || 'C:\\ProgramData';

  candidateDirs.push(winPath.join(programFiles, 'Git', 'cmd'));
  candidateDirs.push(winPath.join(programFiles, 'Git', 'bin'));
  candidateDirs.push(winPath.join(programFilesX86, 'Git', 'cmd'));
  candidateDirs.push(winPath.join(programFilesX86, 'Git', 'bin'));
  if (localAppData) {
    candidateDirs.push(winPath.join(localAppData, 'Programs', 'Git', 'cmd'));
    candidateDirs.push(winPath.join(localAppData, 'Programs', 'Git', 'bin'));
  }
  candidateDirs.push(winPath.join(programData, 'Git', 'cmd'));
  candidateDirs.push('C:\\Git\\cmd');
  candidateDirs.push('C:\\Git\\bin');
  return candidateDirs;
}

async function searchDirsForCommand(
  names: string[],
  dirs: string[],
  extensions: string[],
  platform: NodeJS.Platform,
  fsProbe: FilesystemProbe
): Promise<string | null> {
  const p = getPathModule(platform);

  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const hasExt = Boolean(p.extname(name));
      const candidates = hasExt
        ? [p.join(dir, name)]
        : [
            p.join(dir, name),
            ...extensions.map((ext) => p.join(dir, `${name}${ext.toLowerCase()}`)),
          ];

      for (const candidate of candidates) {
        const probed = await probeExecutableFile(candidate, platform, fsProbe);
        if (probed.exists) {
          return candidate;
        }
      }
    }
  }

  return null;
}

export async function resolveExecutable(
  commandName: string,
  options: {
    cwd?: string;
    sandboxRoot?: string;
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    fsProbe?: FilesystemProbe;
  } = {}
): Promise<ResolvedExecutable | null> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const p = getPathModule(platform);
  const rawTrimmed = commandName.trim();
  if (!rawTrimmed || /[\0\r\n]/.test(rawTrimmed)) {
    return null;
  }

  const extList =
    platform === 'win32'
      ? (getEnvValueCI(env, 'PATHEXT') || '.EXE;.CMD;.BAT;.COM')
          .split(';')
          .map((e) => e.trim())
          .filter(Boolean)
      : [''];

  // 1. Relative workspace-local binary (e.g. ./app or .hce-bin/main)
  if (rawTrimmed.startsWith('./') || rawTrimmed.startsWith('.\\') || rawTrimmed.includes('/') || rawTrimmed.includes('\\')) {
    if (!options.sandboxRoot || !options.cwd) return null;
    const rel = rawTrimmed.replace(/\\/g, '/');
    if (path.isAbsolute(rawTrimmed) || /^[A-Za-z]:/.test(rel)) return null;
    const base = p.resolve(options.sandboxRoot);
    const targetBase = p.resolve(options.cwd, rawTrimmed);
    if (targetBase !== base && !targetBase.startsWith(base + p.sep)) {
      return null;
    }
    const candidates =
      platform === 'win32' && !p.extname(targetBase)
        ? [targetBase, ...extList.map((ext) => `${targetBase}${ext.toLowerCase()}`)]
        : [targetBase];
    for (const cand of candidates) {
      const probed = await probeExecutableFile(cand, platform, fsProbe);
      if (probed.exists) {
        return {
          resolvedPath: cand,
          isBatchScript: isWindowsBatchFile(cand),
          viaVenv: false,
          source: 'workspace-binary',
        };
      }
    }
    return null;
  }

  const cmdLower = rawTrimmed.toLowerCase();

  // 2. Active workspace .venv / venv for Python commands
  if (
    options.sandboxRoot &&
    (cmdLower === 'python' ||
      cmdLower === 'python3' ||
      cmdLower === 'pip' ||
      cmdLower === 'pip3' ||
      cmdLower === 'pytest')
  ) {
    const venv = await detectWorkspaceVenv(options.sandboxRoot, { platform, fsProbe });
    if (venv) {
      if (cmdLower === 'python' || cmdLower === 'python3') {
        return {
          resolvedPath: venv.pythonBin,
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`,
        };
      }
      if (cmdLower === 'pip' || cmdLower === 'pip3') {
        if (venv.pipBin) {
          return {
            resolvedPath: venv.pipBin,
            isBatchScript: isWindowsBatchFile(venv.pipBin),
            viaVenv: true,
            source: `${venv.venvName}`,
          };
        }
        return {
          resolvedPath: venv.pythonBin,
          prependArgs: ['-m', 'pip'],
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`,
        };
      }
      const venvTool = await searchDirsForCommand([rawTrimmed], [venv.binDir], extList, platform, fsProbe);
      if (venvTool) {
        return {
          resolvedPath: venvTool,
          isBatchScript: isWindowsBatchFile(venvTool),
          viaVenv: true,
          source: `${venv.venvName}`,
        };
      }
      if (cmdLower === 'pytest') {
        return {
          resolvedPath: venv.pythonBin,
          prependArgs: ['-m', 'pytest'],
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`,
        };
      }
    }
  }

  // 3. Local workspace node_modules/.bin
  if (options.sandboxRoot) {
    const nodeBinDir = p.join(options.sandboxRoot, 'node_modules', '.bin');
    const localNodeBin = await searchDirsForCommand(
      [rawTrimmed],
      [nodeBinDir],
      extList,
      platform,
      fsProbe
    );
    if (localNodeBin) {
      return {
        resolvedPath: localNodeBin,
        isBatchScript: isWindowsBatchFile(localNodeBin),
        viaVenv: false,
        source: 'workspace-node-bin',
      };
    }
  }

  // 4. Host PATH lookup (cross-platform delimiter, no POSIX `which`)
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const rawPathEnv = getEnvValueCI(env, 'PATH');
  const pathDirs = rawPathEnv
    .split(pathDelimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  // Order names cleanly: exact command first, then Python/pip fallback names
  const nameOrder = [rawTrimmed];
  if (cmdLower === 'python3' && !nameOrder.includes('python')) nameOrder.push('python');
  if (cmdLower === 'python' && !nameOrder.includes('python3')) nameOrder.push('python3');
  if (cmdLower === 'pip3' && !nameOrder.includes('pip')) nameOrder.push('pip');
  if (cmdLower === 'pip' && !nameOrder.includes('pip3')) nameOrder.push('pip3');

  const pathMatch = await searchDirsForCommand(nameOrder, pathDirs, extList, platform, fsProbe);
  if (pathMatch) {
    return {
      resolvedPath: pathMatch,
      isBatchScript: isWindowsBatchFile(pathMatch),
      viaVenv: false,
      source: 'path',
    };
  }

  if (platform === 'win32' && cmdLower === 'git') {
    const winGitDirs = await getWindowsFallbackGitDirs(env, fsProbe);
    const gitExe = await searchDirsForCommand(['git'], winGitDirs, extList, platform, fsProbe);
    if (gitExe) {
      return {
        resolvedPath: gitExe,
        isBatchScript: isWindowsBatchFile(gitExe),
        viaVenv: false,
        source: 'windows-git',
      };
    }
  }

  // 5. Windows standard Python & launcher fallback locations (handles python not added to PATH or WindowsApps 0-byte stub)
  if (platform === 'win32' && (cmdLower === 'python' || cmdLower === 'python3' || cmdLower === 'pip' || cmdLower === 'pip3' || cmdLower === 'pytest')) {
    const winPyDirs = await getWindowsFallbackPythonDirs(env, fsProbe);
    const pyExe = await searchDirsForCommand(['python', 'python3'], winPyDirs, extList, platform, fsProbe);
    if (pyExe) {
      if (cmdLower === 'pip' || cmdLower === 'pip3') {
        const directPip = await searchDirsForCommand(['pip', 'pip3'], winPyDirs, extList, platform, fsProbe);
        if (directPip) {
          return {
            resolvedPath: directPip,
            isBatchScript: isWindowsBatchFile(directPip),
            viaVenv: false,
            source: 'windows-python',
          };
        }
        return {
          resolvedPath: pyExe,
          prependArgs: ['-m', 'pip'],
          isBatchScript: false,
          viaVenv: false,
          source: 'windows-python-module',
        };
      }
      if (cmdLower === 'pytest') {
        return {
          resolvedPath: pyExe,
          prependArgs: ['-m', 'pytest'],
          isBatchScript: false,
          viaVenv: false,
          source: 'windows-python-module',
        };
      }
      return {
        resolvedPath: pyExe,
        isBatchScript: false,
        viaVenv: false,
        source: 'windows-python',
      };
    }

    // Windows Python launcher (`py.exe -3`)
    const pyLauncher = await searchDirsForCommand(['py'], [...pathDirs, ...winPyDirs], extList, platform, fsProbe);
    if (pyLauncher) {
      if (cmdLower === 'pip' || cmdLower === 'pip3') {
        return {
          resolvedPath: pyLauncher,
          prependArgs: ['-3', '-m', 'pip'],
          isBatchScript: false,
          viaVenv: false,
          source: 'windows-py-launcher',
        };
      }
      if (cmdLower === 'pytest') {
        return {
          resolvedPath: pyLauncher,
          prependArgs: ['-3', '-m', 'pytest'],
          isBatchScript: false,
          viaVenv: false,
          source: 'windows-py-launcher',
        };
      }
      return {
        resolvedPath: pyLauncher,
        prependArgs: ['-3'],
        isBatchScript: false,
        viaVenv: false,
        source: 'windows-py-launcher',
      };
    }
  }

  // 6. Cross-platform `pip` / `pytest` via resolved `python3` / `python`
  if (cmdLower === 'pip' || cmdLower === 'pip3' || cmdLower === 'pytest') {
    const pyResolved = await resolveExecutable('python3', options);
    if (pyResolved) {
      return {
        resolvedPath: pyResolved.resolvedPath,
        prependArgs: [...(pyResolved.prependArgs ?? []), '-m', cmdLower === 'pytest' ? 'pytest' : 'pip'],
        isBatchScript: pyResolved.isBatchScript,
        viaVenv: pyResolved.viaVenv,
        source: `${pyResolved.source}:module`,
      };
    }
  }

  return null;
}

const WINDOWS_CMD_UNSAFE_CHARS = /[&|<>^%!\r\n\0]/;

function quoteCmdArg(arg: string): string {
  if (WINDOWS_CMD_UNSAFE_CHARS.test(arg)) {
    throw new Error(`Argument "${arg}" contains disallowed Windows cmd metacharacters.`);
  }
  if (!arg) return '""';
  if (/[\s"]/.test(arg)) {
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  return arg;
}

export async function buildSafeSpawnCommand(
  resolved: ResolvedExecutable,
  args: string[],
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; fsProbe?: FilesystemProbe } = {}
): Promise<SafeSpawnSpec> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const fullArgs = [...(resolved.prependArgs ?? []), ...args];

  if (platform === 'win32' && resolved.isBatchScript) {
    const baseLower = path.win32.basename(resolved.resolvedPath).toLowerCase();
    // Node.js CVE-2024-27980 rejects spawning .cmd/.bat directly without cmd.exe.
    // For npm.cmd / npx.cmd, prefer sibling JS CLI entrypoints with Node directly when present.
    if (baseLower === 'npm.cmd' || baseLower === 'npx.cmd') {
      const binDir = path.win32.dirname(resolved.resolvedPath);
      const cliName = baseLower === 'npm.cmd' ? 'npm-cli.js' : 'npx-cli.js';
      const cliCandidate = path.win32.join(binDir, 'node_modules', 'npm', 'bin', cliName);
      const nodeCandidate = path.win32.join(binDir, 'node.exe');
      const [cliProbe, nodeProbe] = await Promise.all([
        probeExecutableFile(cliCandidate, platform, fsProbe),
        probeExecutableFile(nodeCandidate, platform, fsProbe),
      ]);
      if (cliProbe.exists) {
        return {
          command: nodeProbe.exists ? nodeCandidate : process.execPath,
          args: [cliCandidate, ...fullArgs],
          resolved,
        };
      }
    }

    const comSpec = getEnvValueCI(env, 'ComSpec') || 'C:\\Windows\\System32\\cmd.exe';
    const cmdLine = [quoteCmdArg(resolved.resolvedPath), ...fullArgs.map(quoteCmdArg)].join(' ');
    return {
      command: comSpec,
      args: ['/d', '/s', '/c', `"${cmdLine}"`],
      windowsVerbatimArguments: true,
      resolved,
    };
  }

  return {
    command: resolved.resolvedPath,
    args: fullArgs,
    resolved,
  };
}

export async function commandExistsOnHost(
  bin: string,
  options: { platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; sandboxRoot?: string } = {}
): Promise<boolean> {
  const resolved = await resolveExecutable(bin, options);
  return resolved !== null;
}

/**
 * On POSIX hosts where `python3` exists on PATH but `python` does not,
 * materializes an executable `python` symlink/wrapper pointing strictly to the real `python3`.
 * Never fabricates missing packages (e.g. pip) or missing compilers (e.g. javac).
 */
export async function ensurePosixPythonShim(
  shimBinDir: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<string | null> {
  if (platform === 'win32' || !shimBinDir) return null;

  const rawPath = getEnvValueCI(env, 'PATH');
  const cleanPathDirs = rawPath
    .split(':')
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter((d) => Boolean(d) && path.resolve(d) !== path.resolve(shimBinDir));

  const directPython = await searchDirsForCommand(['python'], cleanPathDirs, [''], platform, defaultFsProbe);
  if (directPython) {
    return null;
  }

  const realPython3 = await searchDirsForCommand(
    ['python3'],
    [...cleanPathDirs, '/usr/bin', '/bin', '/usr/local/bin'],
    [''],
    platform,
    defaultFsProbe
  );
  if (!realPython3) {
    return null;
  }

  await fs.mkdir(shimBinDir, { recursive: true });
  const shimPath = path.join(shimBinDir, 'python');
  try {
    await fs.rm(shimPath, { force: true }).catch(() => undefined);
    await fs.symlink(realPython3, shimPath);
  } catch {
    const wrapper = `#!/bin/sh\nexec "${realPython3.replace(/"/g, '\\"')}" "$@"\n`;
    await fs.writeFile(shimPath, wrapper, { mode: 0o755 });
  }
  return shimBinDir;
}

export interface ToolchainEntryStatus {
  available: boolean;
  path?: string;
  version?: string;
  viaVenv?: boolean;
}

async function readToolVersion(
  spec: SafeSpawnSpec,
  versionFlag = '--version',
  sandboxRoot = process.cwd()
): Promise<string | undefined> {
  try {
    const { stdout, stderr } = await execFileAsync(spec.command, [...spec.args, versionFlag], {
      timeout: 3000,
      windowsHide: true,
      env: buildSanitizedChildEnv(sandboxRoot),
    });
    const combined = `${stdout}\n${stderr}`.trim();
    const firstLine = combined.split(/\r?\n/).find((l) => l.trim().length > 0);
    return firstLine?.trim().slice(0, 120);
  } catch {
    return undefined;
  }
}

export async function detectAvailableShells(options: {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  fsProbe?: FilesystemProbe;
} = {}): Promise<{ defaultShellId: ShellId; shells: DetectedShellInfo[] }> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const pathDelimiter = platform === 'win32' ? ';' : ':';
  const pathDirs = (getEnvValueCI(env, 'PATH') || '')
    .split(pathDelimiter)
    .map((d) => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);

  if (platform === 'win32') {
    const winPath = path.win32;
    const systemRoot = getEnvValueCI(env, 'SystemRoot') || getEnvValueCI(env, 'WINDIR') || 'C:\\Windows';
    const programFiles = getEnvValueCI(env, 'ProgramFiles') || 'C:\\Program Files';
    const programFilesX86 = getEnvValueCI(env, 'ProgramFiles(x86)') || 'C:\\Program Files (x86)';
    const localAppData = getEnvValueCI(env, 'LOCALAPPDATA') || '';

    const pwshPath = await searchDirsForCommand(
      ['pwsh.exe'],
      [
        ...pathDirs,
        winPath.join(programFiles, 'PowerShell', '7'),
        winPath.join(programFiles, 'PowerShell', '7-preview'),
        winPath.join(localAppData, 'Microsoft', 'WindowsApps'),
      ],
      ['.exe'],
      platform,
      fsProbe
    );

    const powershellPath = await searchDirsForCommand(
      ['powershell.exe'],
      [
        winPath.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0'),
        ...pathDirs,
      ],
      ['.exe'],
      platform,
      fsProbe
    );

    const comSpec = getEnvValueCI(env, 'ComSpec');
    const cmdPath = await searchDirsForCommand(
      ['cmd.exe'],
      [
        comSpec ? winPath.dirname(comSpec) : '',
        winPath.join(systemRoot, 'System32'),
        ...pathDirs,
      ],
      ['.exe'],
      platform,
      fsProbe
    );

    const gitBashPath = await searchDirsForCommand(
      ['bash.exe'],
      [
        winPath.join(programFiles, 'Git', 'bin'),
        winPath.join(programFiles, 'Git', 'usr', 'bin'),
        winPath.join(programFilesX86, 'Git', 'bin'),
        localAppData ? winPath.join(localAppData, 'Programs', 'Git', 'bin') : '',
      ],
      ['.exe'],
      platform,
      fsProbe
    );

    const defaultShellId: ShellId = pwshPath ? 'pwsh' : powershellPath ? 'powershell' : 'cmd';
    const candidates: DetectedShellInfo[] = [
      ...(pwshPath
        ? [
            {
              id: 'pwsh' as const,
              label: 'PowerShell 7',
              executable: pwshPath,
              args: ['-NoLogo'],
              available: true,
              isDefault: defaultShellId === 'pwsh',
            },
          ]
        : []),
      ...(powershellPath
        ? [
            {
              id: 'powershell' as const,
              label: 'PowerShell',
              executable: powershellPath,
              args: ['-NoLogo'],
              available: true,
              isDefault: defaultShellId === 'powershell',
            },
          ]
        : []),
      ...(cmdPath
        ? [
            {
              id: 'cmd' as const,
              label: 'Command Prompt',
              executable: cmdPath,
              args: ['/K'],
              available: true,
              isDefault: defaultShellId === 'cmd',
            },
          ]
        : []),
      ...(gitBashPath
        ? [
            {
              id: 'git-bash' as const,
              label: 'Git Bash',
              executable: gitBashPath,
              args: ['--login', '-i'],
              available: true,
              isDefault: false,
            },
          ]
        : []),
    ];

    if (candidates.length === 0) {
      candidates.push({
        id: 'cmd',
        label: 'Command Prompt',
        executable: comSpec || winPath.join(systemRoot, 'System32', 'cmd.exe'),
        args: ['/K'],
        available: true,
        isDefault: true,
      });
    }

    return { defaultShellId, shells: candidates };
  }

  const bashPath = await searchDirsForCommand(
    ['bash'],
    ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', ...pathDirs],
    [''],
    platform,
    fsProbe
  );
  const zshPath = await searchDirsForCommand(
    ['zsh'],
    ['/bin', '/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', ...pathDirs],
    [''],
    platform,
    fsProbe
  );
  const shPath = await searchDirsForCommand(
    ['sh'],
    ['/bin', '/usr/bin', ...pathDirs],
    [''],
    platform,
    fsProbe
  );
  const pwshUnixPath = await searchDirsForCommand(
    ['pwsh'],
    ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin', ...pathDirs],
    [''],
    platform,
    fsProbe
  );

  const envShellBase = path.posix.basename(env.SHELL || '').toLowerCase();
  const defaultShellId: ShellId =
    platform === 'darwin' && envShellBase === 'zsh' && zshPath
      ? 'zsh'
      : bashPath
        ? 'bash'
        : zshPath
          ? 'zsh'
          : 'sh';

  const shells: DetectedShellInfo[] = [];
  if (bashPath) {
    shells.push({
      id: 'bash',
      label: 'bash',
      executable: bashPath,
      args: ['-i'],
      available: true,
      isDefault: defaultShellId === 'bash',
    });
  }
  if (zshPath) {
    shells.push({
      id: 'zsh',
      label: 'zsh',
      executable: zshPath,
      args: ['-i'],
      available: true,
      isDefault: defaultShellId === 'zsh',
    });
  }
  if (shPath) {
    shells.push({
      id: 'sh',
      label: 'sh',
      executable: shPath,
      args: ['-i'],
      available: true,
      isDefault: defaultShellId === 'sh',
    });
  }
  if (pwshUnixPath) {
    shells.push({
      id: 'pwsh',
      label: 'PowerShell',
      executable: pwshUnixPath,
      args: ['-NoLogo'],
      available: true,
      isDefault: false,
    });
  }

  if (shells.length === 0) {
    shells.push({
      id: 'sh',
      label: 'sh',
      executable: '/bin/sh',
      args: ['-i'],
      available: true,
      isDefault: true,
    });
  }

  return { defaultShellId, shells };
}

export interface PythonDiagnostics {
  available: boolean;
  executablePath?: string;
  version?: string;
  pipAvailable: boolean;
  pipVersion?: string;
  ensurepipAvailable: boolean;
  venvModuleAvailable: boolean;
  pytestAvailable: boolean;
  pytestVersion?: string;
  diagnosticNote?: string;
}

export async function inspectPythonDiagnostics(sandboxRoot?: string): Promise<PythonDiagnostics> {
  const pyResolved =
    (await resolveExecutable('python3', { sandboxRoot })) ||
    (await resolveExecutable('python', { sandboxRoot }));
  if (!pyResolved) {
    return {
      available: false,
      pipAvailable: false,
      ensurepipAvailable: false,
      venvModuleAvailable: false,
      pytestAvailable: false,
      diagnosticNote: 'No Python interpreter found in workspace .venv, system PATH, or standard install folders.',
    };
  }

  const pySpec = await buildSafeSpawnCommand(pyResolved, []);
  const childEnv = buildSanitizedChildEnv(sandboxRoot || process.cwd(), {}, { allowPythonUserSite: true });
  const version = await readToolVersion(pySpec, '--version', sandboxRoot);

  const probeModule = async (args: string[]): Promise<{ ok: boolean; output: string }> => {
    try {
      const { stdout, stderr } = await execFileAsync(pySpec.command, [...pySpec.args, ...args], {
        timeout: 3000,
        windowsHide: true,
        env: childEnv,
      });
      return { ok: true, output: `${stdout}\n${stderr}`.trim() };
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      return {
        ok: false,
        output: `${e.stdout || ''}\n${e.stderr || ''}\n${e.message || ''}`.trim(),
      };
    }
  };

  const [pipProbe, venvProbe, pytestProbe] = await Promise.all([
    probeModule(['-m', 'pip', '--version']),
    probeModule(['-c', 'import venv; has_ep=True\ntry:\n import ensurepip\nexcept Exception:\n has_ep=False\nprint("VENV=1;ENSUREPIP=" + ("1" if has_ep else "0"))']),
    probeModule(['-m', 'pytest', '--version']),
  ]);

  const venvModuleAvailable = venvProbe.ok && venvProbe.output.includes('VENV=1');
  const ensurepipAvailable = venvProbe.ok && venvProbe.output.includes('ENSUREPIP=1');

  const notes: string[] = [];
  if (!pipProbe.ok) {
    notes.push('pip is not installed for this Python interpreter.');
  }
  if (venvModuleAvailable && !ensurepipAvailable) {
    notes.push('ensurepip is unavailable on host; `python -m venv .venv` requires `python3-venv` or `--without-pip`.');
  }
  if (!pytestProbe.ok) {
    notes.push('pytest is not installed in the active Python environment.');
  }

  return {
    available: true,
    executablePath: pyResolved.resolvedPath,
    version,
    pipAvailable: pipProbe.ok,
    pipVersion: pipProbe.ok ? pipProbe.output.split(/\r?\n/)[0]?.slice(0, 120) : undefined,
    ensurepipAvailable,
    venvModuleAvailable,
    pytestAvailable: pytestProbe.ok,
    pytestVersion: pytestProbe.ok ? pytestProbe.output.split(/\r?\n/)[0]?.slice(0, 120) : undefined,
    diagnosticNote: notes.length > 0 ? notes.join(' ') : undefined,
  };
}

export function getPlatformOsLabel(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'win32') return 'Windows';
  if (platform === 'darwin') return 'macOS';
  if (platform === 'linux') return 'Linux';
  return platform;
}

export async function detectInstalledToolchains(sandboxRoot?: string): Promise<{
  platform: NodeJS.Platform;
  osLabel: string;
  arch: string;
  hostname: string;
  venv: WorkspaceVenvInfo | null;
  defaultShellId: ShellId;
  shells: DetectedShellInfo[];
  pythonDiagnostics: PythonDiagnostics;
  toolchains: Record<string, ToolchainEntryStatus>;
}> {
  const [venv, shellInfo, pythonDiagnostics] = await Promise.all([
    detectWorkspaceVenv(sandboxRoot),
    detectAvailableShells(),
    inspectPythonDiagnostics(sandboxRoot),
  ]);

  const probes: Array<{ key: string; bin: string; flag?: string }> = [
    { key: 'python', bin: 'python' },
    { key: 'python3', bin: 'python3' },
    { key: 'pip', bin: 'pip' },
    { key: 'pytest', bin: 'pytest' },
    { key: 'node', bin: 'node' },
    { key: 'npm', bin: 'npm' },
    { key: 'npx', bin: 'npx' },
    { key: 'git', bin: 'git' },
    { key: 'g++', bin: 'g++' },
    { key: 'clang++', bin: 'clang++' },
    { key: 'gcc', bin: 'gcc' },
    { key: 'javac', bin: 'javac', flag: '-version' },
    { key: 'java', bin: 'java', flag: '-version' },
    { key: 'tsc', bin: 'tsc', flag: '-v' },
    { key: 'gradle', bin: 'gradle', flag: '-v' },
  ];

  const entries = await Promise.all(
    probes.map(async (item): Promise<[string, ToolchainEntryStatus]> => {
      if (item.key === 'pip' && !pythonDiagnostics.pipAvailable) {
        const directPip = await resolveExecutable('pip', { sandboxRoot });
        if (!directPip || directPip.prependArgs?.includes('pip')) {
          return [item.key, { available: false }];
        }
      }
      if (item.key === 'pytest' && !pythonDiagnostics.pytestAvailable) {
        return [item.key, { available: false }];
      }
      const resolved = await resolveExecutable(item.bin, { sandboxRoot });
      if (!resolved) {
        return [item.key, { available: false }];
      }
      const spec = await buildSafeSpawnCommand(resolved, []);
      const version = await readToolVersion(spec, item.flag ?? '--version', sandboxRoot);
      if ((item.key === 'pip' || item.key === 'pytest') && !version) {
        return [item.key, { available: false, path: resolved.resolvedPath, viaVenv: resolved.viaVenv }];
      }
      return [
        item.key,
        {
          available: true,
          path: resolved.resolvedPath,
          version,
          viaVenv: resolved.viaVenv,
        },
      ];
    })
  );

  return {
    platform: process.platform,
    osLabel: getPlatformOsLabel(process.platform),
    arch: process.arch,
    hostname: os.hostname(),
    venv,
    defaultShellId: shellInfo.defaultShellId,
    shells: shellInfo.shells,
    pythonDiagnostics,
    toolchains: Object.fromEntries(entries),
  };
}
