import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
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

export interface WorkspaceVenvInfo {
  venvName: string;
  venvDir: string;
  binDir: string;
  pythonBin: string;
  pipBin?: string;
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
        return {
          venvName,
          venvDir,
          binDir,
          pythonBin: pyCand,
          pipBin,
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

export async function detectInstalledToolchains(sandboxRoot?: string): Promise<{
  platform: NodeJS.Platform;
  venv: WorkspaceVenvInfo | null;
  toolchains: Record<string, ToolchainEntryStatus>;
}> {
  const venv = await detectWorkspaceVenv(sandboxRoot);
  const probes: Array<{ key: string; bin: string; flag?: string }> = [
    { key: 'python', bin: 'python' },
    { key: 'pip', bin: 'pip' },
    { key: 'node', bin: 'node' },
    { key: 'npm', bin: 'npm' },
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
      const resolved = await resolveExecutable(item.bin, { sandboxRoot });
      if (!resolved) {
        return [item.key, { available: false }];
      }
      const spec = await buildSafeSpawnCommand(resolved, []);
      const version = await readToolVersion(spec, item.flag ?? '--version', sandboxRoot);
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
    venv,
    toolchains: Object.fromEntries(entries),
  };
}
