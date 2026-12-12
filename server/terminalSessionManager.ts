import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Writable } from 'node:stream';
import type { WorkspaceFile } from '../src/types/ide.ts';
import { detectLanguageFromPath } from '../src/utils/languageRegistry.ts';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';
import {
  resolveConfinedWorkspacePath,
  resolveWorkspaceExecutionRoot,
  snapshotSandboxFiles,
  syncWorkspaceFilesToPersistentSandbox,
  SYNC_MANIFEST_FILENAME,
  type IncomingTerminalFile,
} from './terminalRunner.ts';
import {
  detectAvailableShells,
  detectWorkspaceVenv,
  ensurePosixPythonShim,
  getPlatformOsLabel,
  resolveExecutable,
  type DetectedShellInfo,
  type ShellId,
} from './toolchain.ts';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

export interface DetectedListeningPort {
  port: number;
  url: string;
  label: string;
  detectedAt: number;
}

export interface TerminalSessionSummary {
  id: string;
  title: string;
  shellId: ShellId;
  shellLabel: string;
  platform: NodeJS.Platform;
  osLabel: string;
  executionMode: 'local' | 'cloud-sandbox';
  workspaceRoot: string;
  cwd: string;
  relCwd: string;
  venvDir?: string;
  pid: number;
  ptyMode: 'node-pty' | 'python-pty' | 'pipe';
  alive: boolean;
  exitCode: number | null;
  ports: DetectedListeningPort[];
  createdAt: number;
}

export type TerminalServerEvent =
  | { type: 'ready'; session: TerminalSessionSummary; scrollback: string }
  | { type: 'output'; sessionId: string; data: string }
  | { type: 'state'; session: TerminalSessionSummary }
  | { type: 'ports'; sessionId: string; ports: DetectedListeningPort[] }
  | { type: 'prompt_done'; sessionId: string; exitCode: number | null; relCwd: string }
  | { type: 'exit'; sessionId: string; exitCode: number | null; signal?: string | null }
  | { type: 'error'; sessionId?: string; message: string };

interface NodePtyInstance {
  pid: number;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
  onData(cb: (data: string) => void): { dispose(): void } | void;
  onExit(cb: (e: { exitCode: number; signal?: number }) => void): { dispose(): void } | void;
}

interface NodePtyModule {
  spawn(
    file: string,
    args: string[],
    options: {
      name?: string;
      cols?: number;
      rows?: number;
      cwd?: string;
      env?: Record<string, string | undefined>;
    }
  ): NodePtyInstance;
}

let cachedNodePty: NodePtyModule | null | undefined;
function getNodePtyModule(): NodePtyModule | null {
  if (cachedNodePty !== undefined) return cachedNodePty;
  try {
    const loaded = require('node-pty') as NodePtyModule;
    if (loaded && typeof loaded.spawn === 'function') {
      cachedNodePty = loaded;
      return loaded;
    }
  } catch {
    // node-pty optional (not installed in pure web builds)
  }
  cachedNodePty = null;
  return null;
}

const POSIX_PTY_BRIDGE_PY = `
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios

def set_winsize(fd, rows, cols):
    try:
        rows = max(4, min(500, int(rows)))
        cols = max(10, min(500, int(cols)))
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except Exception:
        pass

def main():
    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    shell_exe = sys.argv[3]
    shell_args = sys.argv[4:]

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        try:
            os.setsid()
        except Exception:
            pass
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except Exception:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        for extra_fd in (3, 4):
            try:
                os.close(extra_fd)
            except Exception:
                pass
        os.execvp(shell_exe, [shell_exe] + shell_args)
        os._exit(127)

    os.close(slave_fd)

    def handle_sig(signum, frame):
        try:
            os.killpg(os.getpgid(pid), signum)
        except Exception:
            try:
                os.kill(pid, signum)
            except Exception:
                pass

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGHUP, handle_sig)

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    ctrl_fd = 3
    ctrl_buf = b""
    stdin_open = True
    ctrl_open = True

    try:
        while True:
            watch = [master_fd]
            if stdin_open:
                watch.append(stdin_fd)
            if ctrl_open:
                watch.append(ctrl_fd)

            try:
                readable, _, _ = select.select(watch, [], [], 0.25)
            except InterruptedError:
                continue

            if master_fd in readable:
                try:
                    data = os.read(master_fd, 8192)
                except OSError:
                    data = b""
                if not data:
                    break
                mv = memoryview(data)
                written = 0
                while written < len(mv):
                    written += os.write(stdout_fd, mv[written:])

            if stdin_open and stdin_fd in readable:
                try:
                    inp = os.read(stdin_fd, 4096)
                except OSError:
                    inp = b""
                if not inp:
                    stdin_open = False
                else:
                    mv = memoryview(inp)
                    written = 0
                    while written < len(mv):
                        written += os.write(master_fd, mv[written:])

            if ctrl_open and ctrl_fd in readable:
                try:
                    chunk = os.read(ctrl_fd, 1024)
                except OSError:
                    chunk = b""
                if not chunk:
                    ctrl_open = False
                else:
                    ctrl_buf += chunk
                    while b"\\n" in ctrl_buf:
                        line, ctrl_buf = ctrl_buf.split(b"\\n", 1)
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                            if "cols" in msg and "rows" in msg:
                                set_winsize(master_fd, msg["rows"], msg["cols"])
                                try:
                                    os.killpg(os.getpgid(pid), signal.SIGWINCH)
                                except Exception:
                                    pass
                        except Exception:
                            pass

            done_pid, status = os.waitpid(pid, os.WNOHANG)
            if done_pid == pid:
                while True:
                    try:
                        r, _, _ = select.select([master_fd], [], [], 0.02)
                        if not r:
                            break
                        tail = os.read(master_fd, 8192)
                        if not tail:
                            break
                        os.write(stdout_fd, tail)
                    except OSError:
                        break
                code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
                sys.exit(code)
    finally:
        try:
            os.close(master_fd)
        except Exception:
            pass

    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
    sys.exit(code)

if __name__ == "__main__":
    main()
`.trim();

const MAX_SCROLLBACK_CHARS = 250_000;
const HCE_OSC_PREFIX = '\x1b]1337;Hce';

interface InternalTerminalSession {
  id: string;
  ownerSid: string;
  title: string;
  shell: DetectedShellInfo;
  executionMode: 'local' | 'cloud-sandbox';
  sandboxParent: string;
  workspaceRoot: string;
  cwd: string;
  venvDir?: string;
  ptyMode: 'node-pty' | 'python-pty' | 'pipe';
  pid: number;
  alive: boolean;
  exitCode: number | null;
  createdAt: number;
  scrollback: string;
  oscCarry: string;
  rcTempDir?: string;
  ports: Map<number, DetectedListeningPort>;
  lastSnapshot: Map<string, string>;
  listeners: Set<(event: TerminalServerEvent) => void>;
  ptyProcess?: NodePtyInstance;
  childProcess?: ChildProcess;
  resizeStream?: Writable | null;
}

function appendScrollback(session: InternalTerminalSession, text: string): void {
  if (!text) return;
  session.scrollback += text;
  if (session.scrollback.length > MAX_SCROLLBACK_CHARS) {
    session.scrollback = session.scrollback.slice(session.scrollback.length - MAX_SCROLLBACK_CHARS);
  }
}

function computeRelativeCwd(workspaceRoot: string, currentCwd: string): string {
  const normRoot = path.resolve(workspaceRoot);
  const normCwd = path.resolve(currentCwd);
  if (normCwd === normRoot) return '';
  if (normCwd.startsWith(normRoot + path.sep)) {
    return path.relative(normRoot, normCwd).replace(/\\/g, '/');
  }
  return currentCwd;
}

function summarizeSession(session: InternalTerminalSession): TerminalSessionSummary {
  return {
    id: session.id,
    title: session.title,
    shellId: session.shell.id,
    shellLabel: session.shell.label,
    platform: process.platform,
    osLabel: getPlatformOsLabel(process.platform),
    executionMode: session.executionMode,
    workspaceRoot: session.workspaceRoot,
    cwd: session.cwd,
    relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd),
    venvDir: session.venvDir,
    pid: session.pid,
    ptyMode: session.ptyMode,
    alive: session.alive,
    exitCode: session.exitCode,
    ports: Array.from(session.ports.values()).sort((a, b) => a.port - b.port),
    createdAt: session.createdAt,
  };
}

function parseHceOscPayload(payload: string): {
  cwd?: string;
  venvDir?: string;
  exitCode?: number | null;
} | null {
  // Expected: "Cwd=...;Venv=...;Exit=..." or legacy "State=..."
  if (!payload.startsWith('Cwd=')) return null;
  const fields = payload.split(';');
  let cwd: string | undefined;
  let venvDir: string | undefined;
  let exitCode: number | null | undefined;
  for (const field of fields) {
    const eq = field.indexOf('=');
    if (eq === -1) continue;
    const key = field.slice(0, eq);
    const val = field.slice(eq + 1);
    if (key === 'Cwd' && val) cwd = val;
    if (key === 'Venv') venvDir = val || undefined;
    if (key === 'Exit') {
      const parsed = Number.parseInt(val, 10);
      exitCode = Number.isFinite(parsed) ? parsed : null;
    }
  }
  return { cwd, venvDir, exitCode };
}

function detectPortsInOutput(chunk: string): DetectedListeningPort[] {
  const clean = chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const found: DetectedListeningPort[] = [];
  const patterns = [
    /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::\]):(\d{2,5})/gi,
    /(?:listening|running|started|serving)(?:\s+http)?(?:\s+on)?(?:\s+port|\s+at)?\s*[: ](\d{4,5})\b/gi,
  ];
  for (const re of patterns) {
    let match: RegExpExecArray | null;
    while ((match = re.exec(clean)) !== null) {
      const portNum = Number.parseInt(match[1], 10);
      if (portNum >= 80 && portNum <= 65535 && portNum !== 3000) {
        found.push({
          port: portNum,
          url: `http://localhost:${portNum}`,
          label: `localhost:${portNum}`,
          detectedAt: Date.now(),
        });
      }
    }
  }
  return found;
}

class TerminalSessionManager {
  private sessions = new Map<string, InternalTerminalSession>();
  private sessionCounter = 0;

  private emit(session: InternalTerminalSession, event: TerminalServerEvent): void {
    for (const listener of session.listeners) {
      try {
        listener(event);
      } catch {
        // ignore broken listener
      }
    }
  }

  private processIncomingOutput(session: InternalTerminalSession, rawChunk: string): void {
    if (!rawChunk) return;
    const combined = session.oscCarry + rawChunk;
    session.oscCarry = '';

    let cursor = 0;
    let visibleOut = '';
    let stateChanged = false;
    let promptDoneExit: number | null | undefined;

    while (cursor < combined.length) {
      const start = combined.indexOf(HCE_OSC_PREFIX, cursor);
      if (start === -1) {
        // Check if tail might be a truncated prefix of HCE_OSC_PREFIX
        let partialLen = 0;
        for (let l = Math.min(HCE_OSC_PREFIX.length - 1, combined.length - cursor); l >= 1; l--) {
          if (HCE_OSC_PREFIX.startsWith(combined.slice(combined.length - l))) {
            partialLen = l;
            break;
          }
        }
        visibleOut += combined.slice(cursor, combined.length - partialLen);
        if (partialLen > 0) {
          session.oscCarry = combined.slice(combined.length - partialLen);
        }
        break;
      }

      visibleOut += combined.slice(cursor, start);
      const payloadStart = start + HCE_OSC_PREFIX.length;
      const belEnd = combined.indexOf('\x07', payloadStart);
      const stEnd = combined.indexOf('\x1b\\', payloadStart);
      let endIdx = -1;
      let terminatorLen = 0;

      if (belEnd !== -1 && (stEnd === -1 || belEnd < stEnd)) {
        endIdx = belEnd;
        terminatorLen = 1;
      } else if (stEnd !== -1) {
        endIdx = stEnd;
        terminatorLen = 2;
      }

      if (endIdx === -1) {
        // Incomplete OSC sequence split across chunks; buffer tail if reasonably short
        const remaining = combined.slice(start);
        if (remaining.length < 4096) {
          session.oscCarry = remaining;
        } else {
          visibleOut += remaining;
        }
        break;
      }

      const payload = combined.slice(payloadStart, endIdx);
      const parsed = parseHceOscPayload(payload);
      if (parsed) {
        if (parsed.cwd && parsed.cwd !== session.cwd) {
          session.cwd = parsed.cwd;
          stateChanged = true;
        }
        if (parsed.venvDir !== session.venvDir) {
          session.venvDir = parsed.venvDir;
          stateChanged = true;
        }
        if (parsed.exitCode !== undefined) {
          promptDoneExit = parsed.exitCode;
        }
      }
      cursor = endIdx + terminatorLen;
    }

    if (visibleOut) {
      appendScrollback(session, visibleOut);
      this.emit(session, { type: 'output', sessionId: session.id, data: visibleOut });

      const detectedPorts = detectPortsInOutput(visibleOut);
      if (detectedPorts.length > 0) {
        let portAdded = false;
        for (const p of detectedPorts) {
          if (!session.ports.has(p.port)) {
            session.ports.set(p.port, p);
            portAdded = true;
          }
        }
        if (portAdded) {
          this.emit(session, {
            type: 'ports',
            sessionId: session.id,
            ports: Array.from(session.ports.values()).sort((a, b) => a.port - b.port),
          });
        }
      }
    }

    if (stateChanged) {
      this.emit(session, { type: 'state', session: summarizeSession(session) });
    }
    if (promptDoneExit !== undefined) {
      this.emit(session, {
        type: 'prompt_done',
        sessionId: session.id,
        exitCode: promptDoneExit,
        relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd),
      });
    }
  }

  private async prepareShellLaunch(params: {
    sessionId: string;
    shell: DetectedShellInfo;
    workspaceRoot: string;
    workspaceLabel: string;
    executionMode: 'local' | 'cloud-sandbox';
    initialCwd: string;
    env: NodeJS.ProcessEnv;
  }): Promise<{
    command: string;
    args: string[];
    env: NodeJS.ProcessEnv;
    rcTempDir?: string;
    preferPty: boolean;
  }> {
    const { shell, sessionId } = params;
    const oscEmitPosix = `printf '\\033]1337;HceCwd=%s;Venv=%s;Exit=%s\\007' "$PWD" "\${VIRTUAL_ENV:-}" "$__hce_ec"`;

    const applyPosixPythonShim = async (rcDir: string, baseEnv: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv> => {
      const shimDir = await ensurePosixPythonShim(path.join(rcDir, 'bin'), baseEnv);
      if (!shimDir) return baseEnv;
      const currentPath = baseEnv.PATH || '';
      const pathParts = currentPath.split(':').filter(Boolean);
      // Keep workspace .venv/bin and node_modules/.bin ahead of shim, shim ahead of system dirs
      const sysIdx = pathParts.findIndex((p) => p === '/usr/local/bin' || p === '/usr/bin' || p === '/bin');
      if (sysIdx >= 0) {
        pathParts.splice(sysIdx, 0, shimDir);
      } else {
        pathParts.unshift(shimDir);
      }
      return { ...baseEnv, PATH: pathParts.join(':') };
    };

    const promptPrefix =
      params.executionMode === 'cloud-sandbox'
        ? 'hce-cloud'
        : '\\u@\\h';
    const wsDisplayExprBash =
      params.executionMode === 'cloud-sandbox'
        ? [
            '  local __hce_rel',
            '  if [ "$PWD" = "$HCE_WORKSPACE_ROOT" ]; then',
            `    __hce_rel="/${params.workspaceLabel.replace(/[^A-Za-z0-9._-]/g, '_') || 'workspace'}"`,
            '  elif [ "${PWD#"$HCE_WORKSPACE_ROOT/"}" != "$PWD" ]; then',
            `    __hce_rel="/${params.workspaceLabel.replace(/[^A-Za-z0-9._-]/g, '_') || 'workspace'}/\${PWD#"$HCE_WORKSPACE_ROOT/"}"`,
            '  else',
            '    __hce_rel="\\w"',
            '  fi',
          ].join('\n')
        : '  local __hce_rel="\\w"';

    if (shell.id === 'bash' || shell.id === 'git-bash') {
      const rcTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const launchEnv = await applyPosixPythonShim(rcTempDir, {
        ...params.env,
        HCE_SHELL_SESSION: sessionId,
        HCE_WORKSPACE_ROOT: params.workspaceRoot,
      });
      const rcFile = path.join(rcTempDir, '.bashrc');
      const rcScript = [
        'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc" 2>/dev/null || true; fi',
        `export PATH="${(launchEnv.PATH || '').replace(/"/g, '\\"')}"`,
        '__hce_prompt_cmd() {',
        '  local __hce_ec=$?',
        `  ${oscEmitPosix}`,
        wsDisplayExprBash,
        '  if [ -n "${VIRTUAL_ENV:-}" ]; then',
        '    local __venv_name',
        '    __venv_name="$(basename "$VIRTUAL_ENV")"',
        `    PS1="($__venv_name) \\[\\033[01;32m\\]${promptPrefix}\\[\\033[00m\\]:\\[\\033[01;34m\\]\${__hce_rel}\\[\\033[00m\\]\\$ "`,
        '  else',
        `    PS1="\\[\\033[01;32m\\]${promptPrefix}\\[\\033[00m\\]:\\[\\033[01;34m\\]\${__hce_rel}\\[\\033[00m\\]\\$ "`,
        '  fi',
        '}',
        'PROMPT_COMMAND="__hce_prompt_cmd"',
      ].join('\n');
      await fs.writeFile(rcFile, rcScript, 'utf8');
      return {
        command: shell.executable,
        args: ['--rcfile', rcFile, '-i'],
        env: launchEnv,
        rcTempDir,
        preferPty: process.platform !== 'win32',
      };
    }

    if (shell.id === 'zsh') {
      const rcTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const launchEnv = await applyPosixPythonShim(rcTempDir, {
        ...params.env,
        ZDOTDIR_ORIG: params.env.ZDOTDIR || params.env.HOME || '',
        ZDOTDIR: rcTempDir,
        HCE_SHELL_SESSION: sessionId,
        HCE_WORKSPACE_ROOT: params.workspaceRoot,
      });
      const rcFile = path.join(rcTempDir, '.zshrc');
      const rcScript = [
        'if [ -f "${ZDOTDIR_ORIG:-$HOME}/.zshrc" ]; then . "${ZDOTDIR_ORIG:-$HOME}/.zshrc" 2>/dev/null || true; fi',
        'setopt PROMPT_SUBST',
        'precmd() {',
        '  local __hce_ec=$?',
        `  ${oscEmitPosix}`,
        '  if [ -n "${VIRTUAL_ENV:-}" ]; then',
        '    local __venv_name="$(basename "$VIRTUAL_ENV")"',
        `    PROMPT="($__venv_name) %F{green}${params.executionMode === 'cloud-sandbox' ? 'hce-cloud' : '%n@%m'}%f:%F{blue}%~%f%# "`,
        '  else',
        `    PROMPT="%F{green}${params.executionMode === 'cloud-sandbox' ? 'hce-cloud' : '%n@%m'}%f:%F{blue}%~%f%# "`,
        '  fi',
        '}',
      ].join('\n');
      await fs.writeFile(rcFile, rcScript, 'utf8');
      return {
        command: shell.executable,
        args: ['-i'],
        env: launchEnv,
        rcTempDir,
        preferPty: process.platform !== 'win32',
      };
    }

    if (shell.id === 'sh') {
      const rcTempDir = await fs.mkdtemp(path.join(os.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const launchEnv = await applyPosixPythonShim(rcTempDir, {
        ...params.env,
        ENV: path.join(rcTempDir, '.shrc'),
        HCE_SHELL_SESSION: sessionId,
      });
      const envFile = path.join(rcTempDir, '.shrc');
      await fs.writeFile(envFile, 'PS1="$ "\n', 'utf8');
      return {
        command: shell.executable,
        args: ['-i'],
        env: launchEnv,
        rcTempDir,
        preferPty: process.platform !== 'win32',
      };
    }

    if (shell.id === 'pwsh' || shell.id === 'powershell') {
      const initCmd =
        'function global:prompt { $ec = $LASTEXITCODE; if ($null -eq $ec) { $ec = 0 }; ' +
        '$loc = (Get-Location).Path; $ve = $env:VIRTUAL_ENV; ' +
        '[Console]::Write("$([char]27)]1337;HceCwd=$loc;Venv=$ve;Exit=$ec$([char]7)"); ' +
        'if ($ve) { "($(Split-Path $ve -Leaf)) PS $loc> " } else { "PS $loc> " } }';
      return {
        command: shell.executable,
        args: ['-NoLogo', '-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', initCmd],
        env: params.env,
        preferPty: true,
      };
    }

    // cmd.exe
    return {
      command: shell.executable,
      args: shell.args.length ? shell.args : ['/K'],
      env: params.env,
      preferPty: true,
    };
  }

  public async createSession(params: {
    ownerSid: string;
    workspaceSessionKey: string;
    workspaceName: string;
    localWorkspaceRoot?: string;
    shellId?: ShellId;
    title?: string;
    initialRelCwd?: string;
    cols?: number;
    rows?: number;
    files?: IncomingTerminalFile[];
    folders?: string[];
  }): Promise<TerminalSessionSummary> {
    const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
      sessionId: params.workspaceSessionKey,
      workspaceName: params.workspaceName,
      localWorkspaceRoot: params.localWorkspaceRoot,
    });

    let baselineMap: Map<string, string>;
    if (executionMode === 'local') {
      baselineMap = await snapshotSandboxFiles(sandboxRoot);
    } else {
      baselineMap = await syncWorkspaceFilesToPersistentSandbox({
        sandboxParent,
        sandboxRoot,
        files: params.files ?? [],
        folders: params.folders ?? [],
      });
    }

    let startCwd = sandboxRoot;
    if (params.initialRelCwd) {
      const checked = validateWorkspaceRelativePath(params.initialRelCwd, {
        allowEmpty: true,
        allowDotDir: true,
      });
      if (checked.ok && checked.path) {
        const candidate = resolveConfinedWorkspacePath(sandboxRoot, checked.path);
        const st = await fs.stat(candidate).catch(() => null);
        if (st?.isDirectory()) {
          startCwd = candidate;
        }
      }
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
      interactiveUserShell: true,
      preserveHostHome: executionMode === 'local',
    });

    const { defaultShellId, shells } = await detectAvailableShells({ env: childEnv });
    const chosenShell =
      shells.find((s) => s.id === params.shellId) ||
      shells.find((s) => s.id === defaultShellId) ||
      shells[0];

    const sessionId = `term-${crypto.randomBytes(6).toString('hex')}`;
    this.sessionCounter += 1;
    const cols = Math.max(20, Math.min(400, params.cols ?? 110));
    const rows = Math.max(6, Math.min(200, params.rows ?? 28));

    const launch = await this.prepareShellLaunch({
      sessionId,
      shell: chosenShell,
      workspaceRoot: sandboxRoot,
      workspaceLabel: params.workspaceName || path.basename(sandboxRoot) || 'workspace',
      executionMode,
      initialCwd: startCwd,
      env: childEnv,
    });

    const session: InternalTerminalSession = {
      id: sessionId,
      ownerSid: params.ownerSid,
      title: params.title?.trim() || `${chosenShell.label} #${this.sessionCounter}`,
      shell: chosenShell,
      executionMode,
      sandboxParent,
      workspaceRoot: sandboxRoot,
      cwd: startCwd,
      venvDir: venvInfo?.venvDir,
      ptyMode: 'pipe',
      pid: 0,
      alive: true,
      exitCode: null,
      createdAt: Date.now(),
      scrollback: '',
      oscCarry: '',
      rcTempDir: launch.rcTempDir,
      ports: new Map(),
      lastSnapshot: baselineMap,
      listeners: new Set(),
    };

    this.sessions.set(sessionId, session);

    const finalizeExit = (exitCode: number | null, signal?: string | null) => {
      if (!session.alive && session.exitCode !== null) return;
      session.alive = false;
      session.exitCode = exitCode;
      if (session.rcTempDir) {
        void fs.rm(session.rcTempDir, { recursive: true, force: true }).catch(() => undefined);
      }
      this.emit(session, { type: 'exit', sessionId: session.id, exitCode, signal });
      this.emit(session, { type: 'state', session: summarizeSession(session) });
    };

    const nodePty = launch.preferPty ? getNodePtyModule() : null;
    if (nodePty) {
      try {
        const ptyProc = nodePty.spawn(launch.command, launch.args, {
          name: 'xterm-256color',
          cols,
          rows,
          cwd: startCwd,
          env: launch.env as Record<string, string | undefined>,
        });
        session.ptyMode = 'node-pty';
        session.pid = ptyProc.pid;
        session.ptyProcess = ptyProc;
        ptyProc.onData((data) => this.processIncomingOutput(session, data));
        ptyProc.onExit((ev) => finalizeExit(ev.exitCode, ev.signal ? String(ev.signal) : null));
        return summarizeSession(session);
      } catch {
        // Fallback to Python PTY bridge or pipe spawn
      }
    }

    if (process.platform !== 'win32' && launch.preferPty) {
      const pyExec =
        (await resolveExecutable('python3', { sandboxRoot })) ||
        (await resolveExecutable('python', { sandboxRoot }));
      if (pyExec) {
        const child = spawn(
          pyExec.resolvedPath,
          ['-u', '-c', POSIX_PTY_BRIDGE_PY, String(cols), String(rows), launch.command, ...launch.args],
          {
            cwd: startCwd,
            env: launch.env,
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
          }
        );
        session.ptyMode = 'python-pty';
        session.pid = child.pid ?? 0;
        session.childProcess = child;
        session.resizeStream = child.stdio[3] as Writable | null;

        child.stdout?.on('data', (chunk: Buffer) => {
          this.processIncomingOutput(session, chunk.toString('utf8'));
        });
        child.stderr?.on('data', (chunk: Buffer) => {
          this.processIncomingOutput(session, chunk.toString('utf8'));
        });
        child.on('error', (err) => {
          this.emit(session, { type: 'error', sessionId: session.id, message: err.message });
          finalizeExit(1);
        });
        child.on('close', (code, signal) => {
          finalizeExit(typeof code === 'number' ? code : null, signal);
        });
        return summarizeSession(session);
      }
    }

    // Standard interactive piped fallback (e.g., Windows without node-pty, or minimal POSIX host without Python)
    const fallbackArgs =
      chosenShell.id === 'bash' || chosenShell.id === 'zsh' || chosenShell.id === 'sh'
        ? launch.args
        : launch.args;
    const child = spawn(launch.command, fallbackArgs, {
      cwd: startCwd,
      env: launch.env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    session.ptyMode = 'pipe';
    session.pid = child.pid ?? 0;
    session.childProcess = child;

    child.stdout?.on('data', (chunk: Buffer) => {
      this.processIncomingOutput(session, chunk.toString('utf8'));
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.processIncomingOutput(session, chunk.toString('utf8'));
    });
    child.on('error', (err) => {
      this.emit(session, { type: 'error', sessionId: session.id, message: err.message });
      finalizeExit(1);
    });
    child.on('close', (code, signal) => {
      finalizeExit(typeof code === 'number' ? code : null, signal);
    });

    return summarizeSession(session);
  }

  public getSession(sessionId: string, ownerSid: string): InternalTerminalSession | null {
    const s = this.sessions.get(sessionId);
    if (!s || s.ownerSid !== ownerSid) return null;
    return s;
  }

  public getSessionSummary(sessionId: string, ownerSid: string): TerminalSessionSummary | null {
    const s = this.getSession(sessionId, ownerSid);
    return s ? summarizeSession(s) : null;
  }

  public listSessions(ownerSid: string): TerminalSessionSummary[] {
    return Array.from(this.sessions.values())
      .filter((s) => s.ownerSid === ownerSid)
      .map(summarizeSession);
  }

  public attachListener(
    sessionId: string,
    ownerSid: string,
    listener: (event: TerminalServerEvent) => void
  ): { session: TerminalSessionSummary; scrollback: string; detach: () => void } | null {
    const session = this.getSession(sessionId, ownerSid);
    if (!session) return null;
    session.listeners.add(listener);
    return {
      session: summarizeSession(session),
      scrollback: session.scrollback,
      detach: () => {
        session.listeners.delete(listener);
      },
    };
  }

  public writeInput(sessionId: string, ownerSid: string, data: string): boolean {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;

    if (session.ptyProcess) {
      session.ptyProcess.write(data);
      return true;
    }

    if (session.childProcess?.stdin && !session.childProcess.stdin.destroyed) {
      if (session.ptyMode === 'pipe') {
        if (data === '\x03') {
          void this.interruptForeground(sessionId, ownerSid);
          return true;
        }
        // Echo printable carriage return nicely in non-PTY pipe mode
        const normalized = data.replace(/\r(?!\n)/g, '\n');
        session.childProcess.stdin.write(normalized);
        return true;
      }
      session.childProcess.stdin.write(data);
      return true;
    }
    return false;
  }

  public resize(sessionId: string, ownerSid: string, cols: number, rows: number): boolean {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;
    const safeCols = Math.max(10, Math.min(500, Math.floor(cols)));
    const safeRows = Math.max(4, Math.min(500, Math.floor(rows)));

    if (session.ptyProcess) {
      try {
        session.ptyProcess.resize(safeCols, safeRows);
        return true;
      } catch {
        return false;
      }
    }
    if (session.resizeStream && !session.resizeStream.destroyed) {
      try {
        session.resizeStream.write(`${JSON.stringify({ cols: safeCols, rows: safeRows })}\n`);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }

  public async interruptForeground(sessionId: string, ownerSid: string): Promise<boolean> {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;

    if (session.ptyProcess) {
      session.ptyProcess.write('\x03');
      return true;
    }
    if (session.ptyMode === 'python-pty' && session.childProcess?.stdin && !session.childProcess.stdin.destroyed) {
      session.childProcess.stdin.write('\x03');
      return true;
    }

    if (session.pid > 0 && process.platform !== 'win32') {
      try {
        process.kill(-session.pid, 'SIGINT');
        return true;
      } catch {
        try {
          session.childProcess?.kill('SIGINT');
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }

  public async syncSessionFiles(params: {
    sessionId: string;
    ownerSid: string;
    files?: IncomingTerminalFile[];
    folders?: string[];
  }): Promise<{
    updatedFiles: WorkspaceFile[];
    deletedPaths: string[];
    createdFolders: string[];
    relCwd: string;
    workspaceRoot: string;
  } | null> {
    const session = this.getSession(params.sessionId, params.ownerSid);
    if (!session) return null;

    if (params.files && session.executionMode === 'cloud-sandbox') {
      await syncWorkspaceFilesToPersistentSandbox({
        sandboxParent: session.sandboxParent,
        sandboxRoot: session.workspaceRoot,
        files: params.files,
        folders: params.folders ?? [],
      });
    }

    const afterMap = await snapshotSandboxFiles(session.workspaceRoot);
    const updatedFiles: WorkspaceFile[] = [];
    const deletedPaths: string[] = [];
    const createdFoldersSet = new Set<string>();

    for (const [relPath, content] of afterMap.entries()) {
      const prev = session.lastSnapshot.get(relPath);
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
    for (const prevPath of session.lastSnapshot.keys()) {
      if (!afterMap.has(prevPath)) {
        deletedPaths.push(prevPath);
      }
    }

    session.lastSnapshot = afterMap;

    if (session.executionMode === 'cloud-sandbox') {
      try {
        const manifestPath = path.join(session.sandboxParent, SYNC_MANIFEST_FILENAME);
        await fs.writeFile(
          manifestPath,
          JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
          'utf8'
        );
      } catch {
        // ignore manifest write failure
      }
    }

    return {
      updatedFiles,
      deletedPaths,
      createdFolders: Array.from(createdFoldersSet),
      relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd),
      workspaceRoot: session.workspaceRoot,
    };
  }

  public async killSession(sessionId: string, ownerSid?: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (ownerSid && session.ownerSid !== ownerSid) return false;

    session.alive = false;
    session.listeners.clear();

    if (session.ptyProcess) {
      try {
        session.ptyProcess.kill();
      } catch {
        // ignore
      }
    }

    if (session.childProcess) {
      const pid = session.pid;
      if (pid > 0 && process.platform === 'win32') {
        try {
          await execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F'], {
            timeout: 4000,
            windowsHide: true,
          });
        } catch {
          try {
            session.childProcess.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      } else if (pid > 0) {
        try {
          process.kill(-pid, 'SIGTERM');
        } catch {
          try {
            session.childProcess.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (session.childProcess.exitCode === null && session.childProcess.signalCode === null) {
          try {
            process.kill(-pid, 'SIGKILL');
          } catch {
            try {
              session.childProcess.kill('SIGKILL');
            } catch {
              // ignore
            }
          }
        }
      }
    }

    if (session.rcTempDir) {
      await fs.rm(session.rcTempDir, { recursive: true, force: true }).catch(() => undefined);
    }

    this.sessions.delete(sessionId);
    return true;
  }

  public async killAll(): Promise<void> {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.killSession(id)));
  }
}

export const terminalSessionManager = new TerminalSessionManager();

export async function shutdownAllInteractiveTerminals(): Promise<void> {
  await terminalSessionManager.killAll();
}
