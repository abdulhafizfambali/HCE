import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  FolderOpen,
  Globe,
  Info,
  Maximize2,
  Minimize2,
  Plus,
  Square,
  Terminal as TerminalIcon,
  Trash2,
  X,
} from 'lucide-react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type {
  BottomPanelView,
  DiagnosticItem,
  ForwardedPort,
  WorkspaceFile,
} from '../types/ide';
import { ensureHceSession, hceFetch } from '../utils/apiClient';
import { removeTerminalSession } from '../utils/agentAndTerminalHelpers';
import {
  createForwardedPortEntry,
  evaluateDebugExpression,
  validatePortNumber,
} from '../utils/bottomPanelHelpers';

export interface WorkspaceTerminalExecResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  newCwd?: string;
  clear?: boolean;
  killed?: boolean;
}

export interface TerminalExecStreamCallbacks {
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
}

export interface WorkspaceTerminalDelta {
  updatedFiles: WorkspaceFile[];
  deletedPaths: string[];
  createdFolders: string[];
}

interface DetectedShellOption {
  id: string;
  label: string;
  executable: string;
  isDefault: boolean;
}

interface TerminalEnvironmentInfo {
  platform: string;
  osLabel: string;
  arch: string;
  hostname: string;
  executionMode: 'local' | 'cloud-sandbox';
  localWorkspaceRoot: string | null;
  allowLocalWorkspace: boolean;
  defaultShellId: string;
  shells: DetectedShellOption[];
  pythonDiagnostics?: {
    available: boolean;
    version?: string;
    pipAvailable: boolean;
    ensurepipAvailable: boolean;
    pytestAvailable: boolean;
    diagnosticNote?: string;
  };
}

interface DetectedListeningPort {
  port: number;
  url: string;
  label: string;
  detectedAt: number;
}

interface BackendTerminalSummary {
  id: string;
  title: string;
  shellId: string;
  shellLabel: string;
  platform: string;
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

interface TerminalTabSession {
  id: string;
  backendId?: string;
  name: string;
  shellId: string;
  shellLabel: string;
  osLabel: string;
  executionMode: 'local' | 'cloud-sandbox';
  workspaceRoot: string;
  cwd: string;
  relCwd: string;
  venvDir?: string;
  alive: boolean;
  exitCode: number | null;
  ports: DetectedListeningPort[];
  ptyMode?: string;
  statusNote?: string;
}

interface BottomPanelProps {
  workspaceName: string;
  activeFilePath: string | null;
  activeTab: BottomPanelView;
  height: number;
  isMaximized: boolean;
  files: Record<string, WorkspaceFile>;
  folders: string[];
  diagnostics: DiagnosticItem[];
  outputLogs: string[];
  forwardedPorts: ForwardedPort[];
  liveServerActive: boolean;
  queuedCommand?: { nonce: number; command: string; cwd?: string } | null;
  newTerminalNonce?: number;
  onChangeTab: (tab: BottomPanelView) => void;
  onResizeHeight: (nextHeight: number) => void;
  onToggleMaximize: () => void;
  onClosePanel: () => void;
  onJumpToDiagnostic: (path: string, line: number, column: number) => void;
  onRunWorkspaceCommand: (
    sessionId: string,
    command: string,
    cwd: string,
    callbacks?: TerminalExecStreamCallbacks
  ) => Promise<WorkspaceTerminalExecResult>;
  onStopWorkspaceCommand?: (sessionId: string) => Promise<void>;
  onTerminalRunningChange?: (runningSessionId: string | null) => void;
  onWorkspaceDeltaSync?: (delta: WorkspaceTerminalDelta) => void;
  onDetectedTerminalPort?: (port: number, label: string) => void;
  onClearOutput: () => void;
  onAddPort: (entry: ForwardedPort) => void;
  onRemovePort: (port: number) => void;
  onOpenPortPreview: (port: number) => void;
  onCopyAddress: (address: string) => void;
}

interface DebugEntry {
  id: number;
  kind: 'input' | 'log' | 'result' | 'error';
  text: string;
}

function readXtermThemeFromCss(): Record<string, string> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return {
      background: '#0d1117',
      foreground: '#e6edf3',
      cursor: '#3b82f6',
      selectionBackground: 'rgba(59, 130, 246, 0.25)',
    };
  }
  const styles = getComputedStyle(document.documentElement);
  const bg = styles.getPropertyValue('--hce-bg').trim() || '#0d1117';
  const fg = styles.getPropertyValue('--hce-text').trim() || '#e6edf3';
  const muted = styles.getPropertyValue('--hce-text-muted').trim() || '#8b949e';
  const accent = styles.getPropertyValue('--hce-accent').trim() || '#3b82f6';
  const danger = styles.getPropertyValue('--hce-danger').trim() || '#ef4444';
  const success = styles.getPropertyValue('--hce-success').trim() || '#22c55e';
  const warning = styles.getPropertyValue('--hce-warning').trim() || '#f59e0b';
  const sel = styles.getPropertyValue('--hce-accent-soft').trim() || 'rgba(59, 130, 246, 0.25)';
  return {
    background: bg,
    foreground: fg,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: sel,
    black: bg,
    brightBlack: muted,
    red: danger,
    brightRed: danger,
    green: success,
    brightGreen: success,
    yellow: warning,
    brightYellow: warning,
    blue: accent,
    brightBlue: accent,
    cyan: '#38bdf8',
    brightCyan: '#67e8f9',
    magenta: '#c084fc',
    brightMagenta: '#d8b4fe',
    white: fg,
    brightWhite: fg,
  };
}

function buildTerminalWsUrl(): string {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/api/terminal/ws`;
}

export const BottomPanel: React.FC<BottomPanelProps> = ({
  workspaceName,
  activeFilePath,
  activeTab,
  height,
  isMaximized,
  files,
  folders,
  diagnostics,
  outputLogs,
  forwardedPorts,
  liveServerActive,
  queuedCommand,
  newTerminalNonce = 0,
  onChangeTab,
  onResizeHeight,
  onToggleMaximize,
  onClosePanel,
  onJumpToDiagnostic,
  onRunWorkspaceCommand,
  onStopWorkspaceCommand,
  onTerminalRunningChange,
  onWorkspaceDeltaSync,
  onDetectedTerminalPort,
  onClearOutput,
  onAddPort,
  onRemovePort,
  onOpenPortPreview,
  onCopyAddress,
}) => {
  const rootLabel = workspaceName || 'workspace';
  const nextCounterRef = useRef(2);
  const [sessions, setSessions] = useState<TerminalTabSession[]>(() => [
    {
      id: 'local-tab-1',
      name: 'shell #1',
      shellId: 'bash',
      shellLabel: 'shell',
      osLabel: 'Connecting...',
      executionMode: 'cloud-sandbox',
      workspaceRoot: '',
      cwd: '',
      relCwd: '',
      alive: false,
      exitCode: null,
      ports: [],
    },
  ]);
  const [activeSessionId, setActiveSessionId] = useState<string>('local-tab-1');
  const [sessionsPaneWidth, setSessionsPaneWidth] = useState(164);
  const [envInfo, setEnvInfo] = useState<TerminalEnvironmentInfo | null>(null);
  const [selectedShellId, setSelectedShellId] = useState<string>('');
  const [wsConnected, setWsConnected] = useState(false);
  const [wsFallbackMode, setWsFallbackMode] = useState(false);
  const [fallbackInput, setFallbackInput] = useState('');
  const [isFallbackRunning, setIsFallbackRunning] = useState(false);
  const [fallbackHistory, setFallbackHistory] = useState<string[]>([]);
  const [fallbackHistoryIdx, setFallbackHistoryIdx] = useState(-1);
  const [showShellPicker, setShowShellPicker] = useState(false);

  // Problems severity filter
  const [problemFilter, setProblemFilter] = useState<'all' | 'error' | 'warning'>('all');

  // Debug Console REPL state
  const [debugEntries, setDebugEntries] = useState<DebugEntry[]>([]);
  const [debugInput, setDebugInput] = useState('');
  const [debugHistory, setDebugHistory] = useState<string[]>([]);
  const [debugHistoryIdx, setDebugHistoryIdx] = useState(-1);
  const debugNextIdRef = useRef(1);

  // Ports state
  const [showAddPortForm, setShowAddPortForm] = useState(false);
  const [newPortInput, setNewPortInput] = useState('');
  const [newPortLabel, setNewPortLabel] = useState('');
  const [portError, setPortError] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const xtermHostRef = useRef<HTMLDivElement>(null);
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const debugInputRef = useRef<HTMLInputElement>(null);
  const portInputRef = useRef<HTMLInputElement>(null);
  const handledNonceRef = useRef<number>(0);
  const handledNewTermNonceRef = useRef<number>(newTerminalNonce);

  // Runtime refs for live WebSocket + per-tab XTerm instances
  const wsRef = useRef<WebSocket | null>(null);
  const wsAuthenticatedRef = useRef(false);
  const termInstancesRef = useRef<
    Map<string, { term: XTerm; fitAddon: FitAddon; containerEl: HTMLDivElement; opened: boolean }>
  >(new Map());
  const backendToTabRef = useRef<Map<string, string>>(new Map());
  const pendingCreatesRef = useRef<Array<{ localTabId: string; shellId?: string }>>([]);
  const pendingRunQueueRef = useRef<Array<{ command: string; cwd?: string }>>([]);
  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const filesRef = useRef(files);
  filesRef.current = files;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const workspaceNameRef = useRef(rootLabel);
  workspaceNameRef.current = rootLabel;
  const envInfoRef = useRef(envInfo);
  envInfoRef.current = envInfo;
  const syncDebounceRef = useRef<number | null>(null);
  const prevWorkspaceSigRef = useRef<string>('');

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];

  const sendWs = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !wsAuthenticatedRef.current) {
      return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const serializeWorkspacePayload = useCallback(() => {
    const fileEntries = Object.values(filesRef.current).map((f) => ({
      path: f.path,
      content: f.content,
    }));
    return {
      files: fileEntries,
      folders: foldersRef.current,
      workspaceName: workspaceNameRef.current || 'workspace',
    };
  }, []);

  const ensureXtermForTab = useCallback(
    (tabId: string) => {
      let rec = termInstancesRef.current.get(tabId);
      if (rec) return rec;

      const term = new XTerm({
        cursorBlink: true,
        cursorStyle: 'block',
        fontFamily:
          "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Segoe UI Mono', Consolas, monospace",
        fontSize: 13,
        lineHeight: 1.35,
        scrollback: 5000,
        convertEol: false,
        allowProposedApi: false,
        theme: readXtermThemeFromCss(),
      });
      const fitAddon = new FitAddon();
      term.loadAddon(fitAddon);

      term.onData((data) => {
        const sess = sessionsRef.current.find((s) => s.id === tabId);
        if (!sess?.backendId) return;
        sendWs({ type: 'input', sessionId: sess.backendId, data });
      });

      term.attachCustomKeyEventHandler((ev) => {
        // Copy with Ctrl+Shift+C when text selected
        if (ev.type === 'keydown' && ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'c') {
          const sel = term.getSelection();
          if (sel) {
            void navigator.clipboard?.writeText(sel);
            return false;
          }
        }
        // Paste with Ctrl+Shift+V
        if (ev.type === 'keydown' && ev.ctrlKey && ev.shiftKey && ev.key.toLowerCase() === 'v') {
          void navigator.clipboard?.readText().then((clip) => {
            if (clip) {
              const sess = sessionsRef.current.find((s) => s.id === tabId);
              if (sess?.backendId) {
                sendWs({ type: 'input', sessionId: sess.backendId, data: clip });
              }
            }
          });
          return false;
        }
        return true;
      });

      const containerEl = document.createElement('div');
      containerEl.className = 'w-full h-full';

      rec = { term, fitAddon, containerEl, opened: false };
      termInstancesRef.current.set(tabId, rec);
      return rec;
    },
    [sendWs]
  );

  // Fetch host environment / shells / diagnostics on mount
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await hceFetch('/api/terminal/environment');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { ok?: boolean } & TerminalEnvironmentInfo;
        if (!cancelled && data.ok) {
          setEnvInfo(data);
          setSelectedShellId((prev) => prev || data.defaultShellId);
        }
      } catch {
        // ignore transient error
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceName]);

  const requestBackendCreateForTab = useCallback(
    (localTabId: string, shellIdOverride?: string) => {
      const payload = serializeWorkspacePayload();
      const rec = termInstancesRef.current.get(localTabId);
      const cols = rec?.term.cols || 105;
      const rows = rec?.term.rows || 26;
      const shellId = shellIdOverride || envInfoRef.current?.defaultShellId || undefined;
      const sent = sendWs({
        type: 'create',
        workspaceSessionKey: localTabId.startsWith('local-tab-1') ? 'main' : localTabId,
        workspaceName: payload.workspaceName,
        shellId,
        cols,
        rows,
        files: payload.files,
        folders: payload.folders,
      });
      if (sent) {
        pendingCreatesRef.current.push({ localTabId, shellId });
      }
      return sent;
    },
    [sendWs, serializeWorkspacePayload]
  );

  // Establish persistent WebSocket connection to /api/terminal/ws
  useEffect(() => {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      setWsFallbackMode(true);
      return;
    }

    let disposed = false;
    let reconnectTimer: number | null = null;

    const connectWs = async () => {
      try {
        const token = await ensureHceSession();
        if (disposed) return;

        const ws = new WebSocket(buildTerminalWsUrl());
        wsRef.current = ws;
        wsAuthenticatedRef.current = false;

        ws.onopen = () => {
          if (disposed) {
            ws.close();
            return;
          }
          ws.send(JSON.stringify({ type: 'auth', token }));
        };

        ws.onmessage = (event) => {
          if (disposed) return;
          let msg: Record<string, unknown>;
          try {
            msg = JSON.parse(String(event.data)) as Record<string, unknown>;
          } catch {
            return;
          }

          const type = typeof msg.type === 'string' ? msg.type : '';

          if (type === 'authenticated') {
            wsAuthenticatedRef.current = true;
            setWsConnected(true);
            setWsFallbackMode(false);

            // Attach or create backend sessions for any existing tabs missing a live backendId
            for (const tab of sessionsRef.current) {
              if (tab.backendId) {
                const rec = termInstancesRef.current.get(tab.id);
                sendWs({
                  type: 'attach',
                  sessionId: tab.backendId,
                  cols: rec?.term.cols || 105,
                  rows: rec?.term.rows || 26,
                });
              } else {
                const alreadyPending = pendingCreatesRef.current.some((p) => p.localTabId === tab.id);
                if (!alreadyPending) {
                  requestBackendCreateForTab(tab.id, tab.shellId);
                }
              }
            }
            return;
          }

          if (type === 'ready') {
            const summary = msg.session as BackendTerminalSummary | undefined;
            const scrollback = typeof msg.scrollback === 'string' ? msg.scrollback : '';
            if (!summary) return;

            let targetTabId = backendToTabRef.current.get(summary.id);
            if (!targetTabId) {
              const matchedPending =
                pendingCreatesRef.current.find((p) => !p.shellId || p.shellId === summary.shellId) ||
                pendingCreatesRef.current[0];
              if (matchedPending) {
                targetTabId = matchedPending.localTabId;
                pendingCreatesRef.current = pendingCreatesRef.current.filter((p) => p !== matchedPending);
              } else {
                targetTabId = activeSessionIdRef.current;
              }
              backendToTabRef.current.set(summary.id, targetTabId);
            }

            setSessions((prev) =>
              prev.map((tab) =>
                tab.id === targetTabId
                  ? {
                      ...tab,
                      backendId: summary.id,
                      name: summary.title,
                      shellId: summary.shellId,
                      shellLabel: summary.shellLabel,
                      osLabel: summary.osLabel,
                      executionMode: summary.executionMode,
                      workspaceRoot: summary.workspaceRoot,
                      cwd: summary.cwd,
                      relCwd: summary.relCwd,
                      venvDir: summary.venvDir,
                      alive: summary.alive,
                      exitCode: summary.exitCode,
                      ports: summary.ports,
                      ptyMode: summary.ptyMode,
                      statusNote: undefined,
                    }
                  : tab
              )
            );

            const rec = ensureXtermForTab(targetTabId);
            if (scrollback && rec.term.buffer.active.length <= 1) {
              rec.term.write(scrollback);
            }

            // Flush any queued Run command waiting for initial shell readiness
            if (pendingRunQueueRef.current.length > 0 && targetTabId === activeSessionIdRef.current) {
              const queued = [...pendingRunQueueRef.current];
              pendingRunQueueRef.current = [];
              for (const item of queued) {
                const fullCmd = item.cwd ? `cd "${item.cwd}" && ${item.command}` : item.command;
                sendWs({ type: 'input', sessionId: summary.id, data: `${fullCmd}\r` });
              }
            }
            return;
          }

          if (type === 'output') {
            const bId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
            const data = typeof msg.data === 'string' ? msg.data : '';
            const tabId = backendToTabRef.current.get(bId);
            if (!tabId || !data) return;
            const rec = ensureXtermForTab(tabId);
            rec.term.write(data);
            return;
          }

          if (type === 'state') {
            const summary = msg.session as BackendTerminalSummary | undefined;
            if (!summary) return;
            const tabId = backendToTabRef.current.get(summary.id);
            if (!tabId) return;
            setSessions((prev) =>
              prev.map((tab) =>
                tab.id === tabId
                  ? {
                      ...tab,
                      shellId: summary.shellId,
                      shellLabel: summary.shellLabel,
                      osLabel: summary.osLabel,
                      executionMode: summary.executionMode,
                      workspaceRoot: summary.workspaceRoot,
                      cwd: summary.cwd,
                      relCwd: summary.relCwd,
                      venvDir: summary.venvDir,
                      alive: summary.alive,
                      exitCode: summary.exitCode,
                      ports: summary.ports,
                    }
                  : tab
              )
            );
            return;
          }

          if (type === 'ports') {
            const bId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
            const ports = Array.isArray(msg.ports) ? (msg.ports as DetectedListeningPort[]) : [];
            const tabId = backendToTabRef.current.get(bId);
            if (!tabId) return;
            setSessions((prev) =>
              prev.map((tab) => (tab.id === tabId ? { ...tab, ports } : tab))
            );
            for (const p of ports) {
              onDetectedTerminalPort?.(p.port, `Terminal (${p.label})`);
            }
            return;
          }

          if (type === 'prompt_done') {
            const bId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
            if (bId) {
              if (syncDebounceRef.current) window.clearTimeout(syncDebounceRef.current);
              syncDebounceRef.current = window.setTimeout(() => {
                sendWs({ type: 'sync', sessionId: bId });
              }, 220);
            }
            return;
          }

          if (type === 'synced') {
            const updatedFiles = Array.isArray(msg.updatedFiles)
              ? (msg.updatedFiles as WorkspaceFile[])
              : [];
            const deletedPaths = Array.isArray(msg.deletedPaths)
              ? (msg.deletedPaths as string[])
              : [];
            const createdFolders = Array.isArray(msg.createdFolders)
              ? (msg.createdFolders as string[])
              : [];
            if (updatedFiles.length > 0 || deletedPaths.length > 0 || createdFolders.length > 0) {
              onWorkspaceDeltaSync?.({ updatedFiles, deletedPaths, createdFolders });
            }
            return;
          }

          if (type === 'exit') {
            const bId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
            const exitCode = typeof msg.exitCode === 'number' ? msg.exitCode : null;
            const tabId = backendToTabRef.current.get(bId);
            if (!tabId) return;
            const rec = termInstancesRef.current.get(tabId);
            rec?.term.writeln(`\r\n[Shell exited with status ${exitCode ?? 0}]`);
            setSessions((prev) =>
              prev.map((tab) => (tab.id === tabId ? { ...tab, alive: false, exitCode } : tab))
            );
            return;
          }

          if (type === 'error') {
            const errText = typeof msg.message === 'string' ? msg.message : 'Terminal error';
            const bId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
            const tabId = (bId && backendToTabRef.current.get(bId)) || activeSessionIdRef.current;
            const rec = termInstancesRef.current.get(tabId);
            rec?.term.writeln(`\r\n[Error] ${errText}`);
          }
        };

        ws.onerror = () => {
          if (!wsAuthenticatedRef.current) {
            setWsFallbackMode(true);
          }
        };

        ws.onclose = () => {
          wsAuthenticatedRef.current = false;
          setWsConnected(false);
          if (!disposed) {
            reconnectTimer = window.setTimeout(() => {
              void connectWs();
            }, 1500);
          }
        };
      } catch {
        if (!disposed) {
          setWsFallbackMode(true);
        }
      }
    };

    void connectWs();

    return () => {
      disposed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (syncDebounceRef.current) window.clearTimeout(syncDebounceRef.current);
      try {
        wsRef.current?.close();
      } catch {
        // ignore close error
      }
      wsRef.current = null;
    };
  }, [ensureXtermForTab, onDetectedTerminalPort, onWorkspaceDeltaSync, requestBackendCreateForTab, sendWs]);

  // Mount & fit active tab's XTerm instance whenever activeSessionId or activeTab changes
  useEffect(() => {
    if (activeTab !== 'terminal' || wsFallbackMode || !activeSession) return;
    const host = xtermHostRef.current;
    if (!host) return;

    const rec = ensureXtermForTab(activeSession.id);

    for (const [id, entry] of termInstancesRef.current.entries()) {
      entry.containerEl.style.display = id === activeSession.id ? 'block' : 'none';
      if (entry.containerEl.parentElement !== host) {
        host.appendChild(entry.containerEl);
      }
    }

    if (!rec.opened) {
      rec.term.open(rec.containerEl);
      rec.opened = true;
    }

    const doFit = () => {
      try {
        rec.fitAddon.fit();
        if (activeSession.backendId) {
          sendWs({
            type: 'resize',
            sessionId: activeSession.backendId,
            cols: rec.term.cols,
            rows: rec.term.rows,
          });
        }
      } catch {
        // ignore fit when panel hidden
      }
    };

    requestAnimationFrame(() => {
      doFit();
      rec.term.focus();
    });

    const ro = new ResizeObserver(() => {
      doFit();
    });
    ro.observe(host);

    return () => {
      ro.disconnect();
    };
  }, [activeTab, activeSession?.id, activeSession?.backendId, wsFallbackMode, ensureXtermForTab, sendWs]);

  // Sync xterm theme when IDE [data-theme] attribute changes
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      const nextTheme = readXtermThemeFromCss();
      for (const rec of termInstancesRef.current.values()) {
        rec.term.options.theme = nextTheme;
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  // Push IDE file changes into active interactive terminal sandbox so edits are immediately available
  useEffect(() => {
    const fileKeys = Object.keys(files).sort();
    const sig = `${rootLabel}::${fileKeys.map((k) => `${k}:${files[k].lastModified}`).join('|')}`;
    if (sig === prevWorkspaceSigRef.current) return;
    prevWorkspaceSigRef.current = sig;

    if (!activeSession?.backendId || !wsAuthenticatedRef.current) return;
    const timer = window.setTimeout(() => {
      const payload = serializeWorkspacePayload();
      sendWs({
        type: 'sync',
        sessionId: activeSession.backendId,
        files: payload.files,
        folders: payload.folders,
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [files, folders, rootLabel, activeSession?.backendId, sendWs, serializeWorkspacePayload]);

  // Focus non-xterm tabs cleanly
  useEffect(() => {
    if (activeTab === 'terminal' && wsFallbackMode) {
      requestAnimationFrame(() => fallbackInputRef.current?.focus());
    } else if (activeTab === 'debug') {
      requestAnimationFrame(() => debugInputRef.current?.focus());
    } else if (activeTab === 'ports' && showAddPortForm) {
      requestAnimationFrame(() => portInputRef.current?.focus());
    }
  }, [activeTab, wsFallbackMode, showAddPortForm]);

  const handleInterruptActive = useCallback(async () => {
    if (!activeSession) return;
    if (wsFallbackMode) {
      if (onStopWorkspaceCommand) {
        await onStopWorkspaceCommand(activeSession.id);
      }
      return;
    }
    if (activeSession.backendId) {
      sendWs({ type: 'signal', sessionId: activeSession.backendId, signal: 'SIGINT' });
      const rec = termInstancesRef.current.get(activeSession.id);
      rec?.term.focus();
    }
  }, [activeSession, wsFallbackMode, onStopWorkspaceCommand, sendWs]);

  const handleCreateTerminal = useCallback(
    (explicitShellId?: string) => {
      const idx = nextCounterRef.current++;
      const shellChoice = explicitShellId || selectedShellId || envInfo?.defaultShellId || 'bash';
      const shellMeta = envInfo?.shells.find((s) => s.id === shellChoice);
      const localTabId = `local-tab-${Date.now()}-${idx}`;
      const fresh: TerminalTabSession = {
        id: localTabId,
        name: `${shellMeta?.label || shellChoice} #${idx}`,
        shellId: shellChoice,
        shellLabel: shellMeta?.label || shellChoice,
        osLabel: envInfo?.osLabel || 'Host',
        executionMode: envInfo?.executionMode || 'cloud-sandbox',
        workspaceRoot: envInfo?.localWorkspaceRoot || '',
        cwd: '',
        relCwd: '',
        alive: false,
        exitCode: null,
        ports: [],
      };
      setSessions((prev) => [...prev, fresh]);
      setActiveSessionId(localTabId);
      setShowShellPicker(false);
      onChangeTab('terminal');
      ensureXtermForTab(localTabId);
      requestBackendCreateForTab(localTabId, shellChoice);
    },
    [selectedShellId, envInfo, onChangeTab, ensureXtermForTab, requestBackendCreateForTab]
  );

  const handleCloseTerminal = useCallback(
    (tabId: string) => {
      const target = sessionsRef.current.find((s) => s.id === tabId);
      if (target?.backendId) {
        sendWs({ type: 'close', sessionId: target.backendId });
        backendToTabRef.current.delete(target.backendId);
      }
      const rec = termInstancesRef.current.get(tabId);
      if (rec) {
        rec.term.dispose();
        termInstancesRef.current.delete(tabId);
      }

      const outcome = removeTerminalSession(sessions, tabId, activeSessionId);
      if (outcome.shouldClosePanel) {
        // Keep one clean tab state ready when reopened
        const freshId = `local-tab-${Date.now()}`;
        nextCounterRef.current = 2;
        setSessions([
          {
            id: freshId,
            name: 'shell #1',
            shellId: envInfo?.defaultShellId || 'bash',
            shellLabel: 'shell',
            osLabel: envInfo?.osLabel || 'Host',
            executionMode: envInfo?.executionMode || 'cloud-sandbox',
            workspaceRoot: envInfo?.localWorkspaceRoot || '',
            cwd: '',
            relCwd: '',
            alive: false,
            exitCode: null,
            ports: [],
          },
        ]);
        setActiveSessionId(freshId);
        onClosePanel();
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== tabId));
      if (outcome.nextActiveId) {
        setActiveSessionId(outcome.nextActiveId);
      }
    },
    [sessions, activeSessionId, envInfo, sendWs, onClosePanel]
  );

  const handleClearActiveTerminal = useCallback(() => {
    if (!activeSession) return;
    const rec = termInstancesRef.current.get(activeSession.id);
    if (rec) {
      rec.term.clear();
      rec.term.focus();
    }
  }, [activeSession]);

  // Execute Run File queued commands in the active interactive terminal
  useEffect(() => {
    if (!queuedCommand || queuedCommand.nonce === handledNonceRef.current || !activeSession) {
      return;
    }
    handledNonceRef.current = queuedCommand.nonce;

    if (wsFallbackMode) {
      void (async () => {
        setIsFallbackRunning(true);
        onTerminalRunningChange?.(activeSession.id);
        try {
          await onRunWorkspaceCommand(activeSession.id, queuedCommand.command, queuedCommand.cwd ?? '');
        } finally {
          setIsFallbackRunning(false);
          onTerminalRunningChange?.(null);
        }
      })();
      return;
    }

    if (activeSession.backendId && activeSession.alive && wsAuthenticatedRef.current) {
      const payload = serializeWorkspacePayload();
      sendWs({
        type: 'sync',
        sessionId: activeSession.backendId,
        files: payload.files,
        folders: payload.folders,
      });
      const fullCmd = queuedCommand.cwd
        ? `cd "${queuedCommand.cwd}" && ${queuedCommand.command}`
        : queuedCommand.command;
      sendWs({ type: 'input', sessionId: activeSession.backendId, data: `${fullCmd}\r` });
      const rec = termInstancesRef.current.get(activeSession.id);
      rec?.term.focus();
    } else {
      pendingRunQueueRef.current.push({
        command: queuedCommand.command,
        cwd: queuedCommand.cwd,
      });
    }
  }, [
    queuedCommand,
    activeSession,
    wsFallbackMode,
    onRunWorkspaceCommand,
    onTerminalRunningChange,
    sendWs,
    serializeWorkspacePayload,
  ]);

  // Handle Ctrl+Shift+` new terminal requests from App
  useEffect(() => {
    if (!newTerminalNonce || newTerminalNonce === handledNewTermNonceRef.current) return;
    handledNewTermNonceRef.current = newTerminalNonce;
    handleCreateTerminal();
  }, [newTerminalNonce, handleCreateTerminal]);

  const handleFallbackSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || isFallbackRunning) return;
    const raw = fallbackInput.trim();
    if (!raw) return;
    setFallbackInput('');
    setFallbackHistory((prev) => [raw, ...prev.slice(0, 49)]);
    setFallbackHistoryIdx(-1);
    setIsFallbackRunning(true);
    onTerminalRunningChange?.(activeSession.id);
    const rec = ensureXtermForTab(activeSession.id);
    rec.term.writeln(`$ ${raw}`);
    try {
      const result = await onRunWorkspaceCommand(activeSession.id, raw, activeSession.relCwd || '', {
        onStdoutChunk: (chunk) => rec.term.write(chunk.replace(/\n/g, '\r\n')),
        onStderrChunk: (chunk) => rec.term.write(chunk.replace(/\n/g, '\r\n')),
      });
      if (result.newCwd !== undefined) {
        setSessions((prev) =>
          prev.map((s) => (s.id === activeSession.id ? { ...s, relCwd: result.newCwd || '' } : s))
        );
      }
      if (result.exitCode !== 0) {
        rec.term.writeln(`[Process exited with code ${result.exitCode}]`);
      }
    } catch (err) {
      rec.term.writeln(err instanceof Error ? err.message : 'Command execution failed.');
    } finally {
      setIsFallbackRunning(false);
      onTerminalRunningChange?.(null);
    }
  };

  const handleFallbackKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = Math.min(fallbackHistory.length - 1, fallbackHistoryIdx + 1);
      if (fallbackHistory[nextIdx] !== undefined) {
        setFallbackHistoryIdx(nextIdx);
        setFallbackInput(fallbackHistory[nextIdx]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = fallbackHistoryIdx - 1;
      if (nextIdx < 0) {
        setFallbackHistoryIdx(-1);
        setFallbackInput('');
      } else if (fallbackHistory[nextIdx] !== undefined) {
        setFallbackHistoryIdx(nextIdx);
        setFallbackInput(fallbackHistory[nextIdx]);
      }
    } else if (e.ctrlKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      if (activeSession) {
        const rec = ensureXtermForTab(activeSession.id);
        rec.term.writeln('^C');
      }
      if (isFallbackRunning) {
        setIsFallbackRunning(false);
        onTerminalRunningChange?.(null);
      }
    }
  };

  const handleDebugSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const raw = debugInput.trim();
    if (!raw) return;

    setDebugInput('');
    setDebugHistory((prev) => [raw, ...prev.slice(0, 49)]);
    setDebugHistoryIdx(-1);

    if (raw === 'clear' || raw === 'console.clear()') {
      setDebugEntries([]);
      return;
    }

    const filePaths = Object.keys(files).sort();
    const res = evaluateDebugExpression(raw, {
      workspaceName: rootLabel,
      activeFilePath,
      filesCount: filePaths.length,
      filePaths,
    });

    const added: DebugEntry[] = [{ id: debugNextIdRef.current++, kind: 'input', text: raw }];
    for (const logLine of res.logs) {
      added.push({ id: debugNextIdRef.current++, kind: 'log', text: logLine });
    }
    for (const errLine of res.errors) {
      added.push({ id: debugNextIdRef.current++, kind: 'error', text: errLine });
    }
    if (res.ok) {
      if (res.output !== 'undefined' || (res.logs.length === 0 && res.errors.length === 0)) {
        added.push({ id: debugNextIdRef.current++, kind: 'result', text: res.output });
      }
    } else {
      added.push({ id: debugNextIdRef.current++, kind: 'error', text: res.output });
    }

    setDebugEntries((prev) => [...prev, ...added]);
    requestAnimationFrame(() => debugInputRef.current?.focus());
  };

  const handleDebugKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = Math.min(debugHistory.length - 1, debugHistoryIdx + 1);
      if (debugHistory[nextIdx] !== undefined) {
        setDebugHistoryIdx(nextIdx);
        setDebugInput(debugHistory[nextIdx]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = debugHistoryIdx - 1;
      if (nextIdx < 0) {
        setDebugHistoryIdx(-1);
        setDebugInput('');
      } else if (debugHistory[nextIdx] !== undefined) {
        setDebugHistoryIdx(nextIdx);
        setDebugInput(debugHistory[nextIdx]);
      }
    }
  };

  const handleAddPortSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const validated = validatePortNumber(newPortInput);
    if (!validated.ok) {
      setPortError(validated.error);
      return;
    }
    if (forwardedPorts.some((p) => p.port === validated.port)) {
      setPortError(`Port ${validated.port} is already listed.`);
      return;
    }
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const entry = createForwardedPortEntry(validated.port, origin, newPortLabel);
    onAddPort(entry);
    setNewPortInput('');
    setNewPortLabel('');
    setPortError(null);
    setShowAddPortForm(false);
  };

  const startVerticalResize = (startY: number, startHeight: number) => {
    const onMove = (ev: MouseEvent) => {
      const delta = startY - ev.clientY;
      const maxH = Math.max(260, Math.floor(window.innerHeight * 0.8));
      onResizeHeight(Math.max(130, Math.min(maxH, startHeight + delta)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startSessionsHorizontalResize = (startX: number, startWidth: number) => {
    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      setSessionsPaneWidth(Math.max(108, Math.min(320, startWidth + delta)));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const filteredDiagnostics =
    problemFilter === 'all'
      ? diagnostics
      : diagnostics.filter((d) => d.severity === problemFilter);

  const errorDiagnosticsCount = diagnostics.filter((d) => d.severity === 'error').length;
  const warningDiagnosticsCount = diagnostics.filter((d) => d.severity === 'warning').length;

  const displayEnvMode =
    activeSession?.executionMode === 'local' || envInfo?.executionMode === 'local'
      ? 'Local Disk'
      : 'Cloud Sandbox';
  const displayOs = activeSession?.osLabel || envInfo?.osLabel || '';
  const displayCwd = activeSession?.cwd || activeSession?.workspaceRoot || envInfo?.localWorkspaceRoot || '';

  return (
    <section
      aria-label="Bottom Workspace Panel"
      className={
        isMaximized
          ? 'flex-1 min-h-0 min-w-0 border-t flex flex-col overflow-hidden'
          : 'border-t flex flex-col shrink-0 min-w-0 overflow-hidden'
      }
      style={{
        height: isMaximized ? undefined : `${height}px`,
        backgroundColor: 'var(--hce-chrome)',
        borderColor: 'var(--hce-border)',
        color: 'var(--hce-text)',
      }}
    >
      {/* Top Vertical Resize Handle */}
      {!isMaximized && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize bottom panel height"
          onMouseDown={(e) => startVerticalResize(e.clientY, height)}
          className="h-1.5 -mt-0.5 w-full cursor-row-resize hover:bg-[var(--hce-accent)] transition-colors shrink-0"
          title="Drag up or down to resize panel"
        />
      )}

      {/* Bottom Panel Header */}
      <div
        className="h-8 px-3 flex items-center justify-between gap-2 border-b shrink-0 select-none overflow-hidden"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <div className="flex items-center gap-4 min-w-0 overflow-x-auto" role="tablist" aria-label="Bottom Panel Tabs">
          {(
            [
              {
                id: 'problems' as const,
                label: 'Problems',
                badge: diagnostics.length > 0 ? diagnostics.length : null,
              },
              {
                id: 'output' as const,
                label: 'Output',
                badge: null,
              },
              {
                id: 'debug' as const,
                label: 'Debug Console',
                badge: null,
              },
              {
                id: 'terminal' as const,
                label: 'Terminal',
                badge: sessions.length > 1 ? sessions.length : null,
              },
              {
                id: 'ports' as const,
                label: 'Ports',
                badge: forwardedPorts.length > 0 ? forwardedPorts.length : null,
              },
            ]
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onChangeTab(tab.id)}
                className="h-8 text-[11px] font-medium uppercase tracking-wider border-b-2 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5"
                style={{
                  borderColor: active ? 'var(--hce-accent)' : 'transparent',
                  color: active ? 'var(--hce-text)' : 'var(--hce-text-muted)',
                }}
              >
                <span>{tab.label}</span>
                {tab.badge !== null && (
                  <span
                    className="px-1.5 py-0.2 rounded-sm text-[10px] font-mono-code leading-tight"
                    style={{
                      backgroundColor: active ? 'var(--hce-accent-soft)' : 'var(--hce-surface)',
                      color: active ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                    }}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1 shrink-0 relative">
          {activeTab === 'terminal' && (
            <>
              {(activeSession?.alive || isFallbackRunning) && (
                <button
                  type="button"
                  onClick={() => void handleInterruptActive()}
                  aria-label="Send Ctrl+C Interrupt"
                  title="Send Ctrl+C (SIGINT) to active process"
                  className="px-1.5 py-0.5 rounded hover:bg-[var(--hce-surface)] flex items-center gap-1 text-[11px] whitespace-nowrap shrink-0"
                  style={{ color: 'var(--hce-warning)' }}
                >
                  <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                  <span className="hidden sm:inline">Ctrl+C</span>
                </button>
              )}

              <div className="relative flex items-center">
                <button
                  type="button"
                  onClick={() => handleCreateTerminal()}
                  aria-label="New Terminal"
                  title="New Terminal (Ctrl+Shift+`)"
                  className="px-1.5 py-0.5 rounded-l hover:bg-[var(--hce-surface)] flex items-center gap-1 text-[11px] whitespace-nowrap shrink-0"
                  style={{ color: 'var(--hce-text)' }}
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline whitespace-nowrap">New</span>
                </button>
                {envInfo && envInfo.shells.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowShellPicker((v) => !v)}
                    aria-label="Select Shell Profile"
                    title="Launch Terminal Profile"
                    className="px-1 py-0.5 rounded-r hover:bg-[var(--hce-surface)] flex items-center text-[11px]"
                    style={{ color: 'var(--hce-text-muted)' }}
                  >
                    <ChevronDown className="w-3 h-3" />
                  </button>
                )}

                {showShellPicker && envInfo && (
                  <div
                    className="absolute right-0 top-7 z-40 min-w-[168px] py-1 rounded border shadow-lg text-xs"
                    style={{
                      backgroundColor: 'var(--hce-surface)',
                      borderColor: 'var(--hce-border)',
                      color: 'var(--hce-text)',
                    }}
                  >
                    <div
                      className="px-2.5 py-1 text-[10px] uppercase tracking-wider border-b"
                      style={{ color: 'var(--hce-text-muted)', borderColor: 'var(--hce-border)' }}
                    >
                      Launch Shell ({envInfo.osLabel})
                    </div>
                    {envInfo.shells.map((sh) => (
                      <button
                        key={sh.id}
                        type="button"
                        onClick={() => {
                          setSelectedShellId(sh.id);
                          handleCreateTerminal(sh.id);
                        }}
                        className="w-full px-2.5 py-1.5 text-left flex items-center justify-between gap-2 hover:bg-[var(--hce-surface-hover)]"
                      >
                        <span className="font-mono-code">{sh.label}</span>
                        {sh.isDefault && (
                          <span className="text-[10px]" style={{ color: 'var(--hce-accent)' }}>
                            default
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleClearActiveTerminal}
                aria-label="Clear Terminal"
                title="Clear Terminal"
                className="p-1 rounded hover:bg-[var(--hce-surface)]"
                style={{ color: 'var(--hce-text-muted)' }}
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {activeTab === 'output' && (
            <button
              type="button"
              onClick={onClearOutput}
              aria-label="Clear Output"
              title="Clear Output"
              className="p-1 rounded hover:bg-[var(--hce-surface)]"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {activeTab === 'debug' && (
            <button
              type="button"
              onClick={() => setDebugEntries([])}
              aria-label="Clear Debug Console"
              title="Clear Debug Console"
              className="p-1 rounded hover:bg-[var(--hce-surface)]"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          {activeTab === 'ports' && (
            <button
              type="button"
              onClick={() => {
                setPortError(null);
                setShowAddPortForm((v) => !v);
              }}
              aria-label="Forward a Port"
              title="Forward a Port"
              className="px-1.5 py-0.5 rounded hover:bg-[var(--hce-surface)] flex items-center gap-1 text-[11px] whitespace-nowrap shrink-0"
              style={{ color: 'var(--hce-text)' }}
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline whitespace-nowrap">Forward a Port</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleMaximize}
            aria-label={isMaximized ? 'Restore Panel Size' : 'Maximize Panel Size'}
            aria-pressed={isMaximized}
            title={isMaximized ? 'Restore Panel Size' : 'Maximize Panel Size (Full Screen)'}
            className="p-1 rounded hover:bg-[var(--hce-surface)]"
            style={{ color: isMaximized ? 'var(--hce-accent)' : 'var(--hce-text-muted)' }}
          >
            {isMaximized ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>

          {!isMaximized && (
            <>
              <button
                type="button"
                onClick={() => onResizeHeight(Math.min(520, height + 70))}
                aria-label="Increase Panel Height"
                title="Move Panel Up"
                className="p-1 rounded hover:bg-[var(--hce-surface)] hidden md:inline-flex"
                style={{ color: 'var(--hce-text-muted)' }}
              >
                <ChevronUp className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onResizeHeight(Math.max(140, height - 70))}
                aria-label="Decrease Panel Height"
                title="Move Panel Down"
                className="p-1 rounded hover:bg-[var(--hce-surface)] hidden md:inline-flex"
                style={{ color: 'var(--hce-text-muted)' }}
              >
                <ChevronDown className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          <button
            type="button"
            onClick={onClosePanel}
            aria-label="Close Bottom Panel"
            title="Close Panel"
            className="p-1 rounded hover:bg-[var(--hce-surface)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 min-h-0 min-w-0 flex overflow-hidden">
        {activeTab === 'terminal' ? (
          <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden" style={{ backgroundColor: 'var(--hce-bg)' }}>
            {/* Genuine Host & Working Directory Info Strip */}
            <div
              className="px-3 py-1 border-b flex items-center justify-between gap-2 text-[11px] shrink-0 overflow-x-auto"
              style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)', color: 'var(--hce-text-muted)' }}
            >
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium shrink-0" style={{ color: 'var(--hce-text)' }}>
                  {displayOs ? `${displayOs} · ${displayEnvMode}` : displayEnvMode}
                </span>
                {activeSession?.shellLabel && (
                  <span className="font-mono-code shrink-0 opacity-85">
                    [{activeSession.shellLabel}{activeSession.ptyMode ? ` · ${activeSession.ptyMode}` : ''}]
                  </span>
                )}
                {displayCwd && (
                  <span className="inline-flex items-center gap-1 min-w-0 font-mono-code truncate" title={displayCwd}>
                    <FolderOpen className="w-3 h-3 shrink-0" />
                    <span className="truncate">{displayCwd}</span>
                  </span>
                )}
                {activeSession?.venvDir && (
                  <span
                    className="px-1.5 py-0.2 rounded-sm font-mono-code text-[10px] shrink-0"
                    style={{ backgroundColor: 'var(--hce-accent-soft)', color: 'var(--hce-accent)' }}
                    title={activeSession.venvDir}
                  >
                    .venv active
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {activeSession?.ports.map((p) => (
                  <button
                    key={p.port}
                    type="button"
                    onClick={() => onOpenPortPreview(p.port)}
                    className="px-1.5 py-0.2 rounded-sm font-mono-code text-[10px] hover:underline flex items-center gap-1"
                    style={{ backgroundColor: 'var(--hce-accent-soft)', color: 'var(--hce-accent)' }}
                    title={`Open ${p.url}`}
                  >
                    <Globe className="w-2.5 h-2.5" />
                    <span>:{p.port}</span>
                  </button>
                ))}
                {envInfo?.pythonDiagnostics && !envInfo.pythonDiagnostics.pipAvailable && (
                  <span
                    className="text-[10px] truncate max-w-[240px] hidden lg:inline"
                    style={{ color: 'var(--hce-warning)' }}
                    title={envInfo.pythonDiagnostics.diagnosticNote}
                  >
                    Host Python: pip absent
                  </span>
                )}
                <span className="text-[10px]" style={{ color: wsConnected ? 'var(--hce-success)' : 'var(--hce-text-muted)' }}>
                  {wsConnected ? 'Live PTY' : wsFallbackMode ? 'HTTP Stream' : 'Connecting...'}
                </span>
              </div>
            </div>

            {/* Live xterm.js Viewport */}
            <div
              ref={xtermHostRef}
              onClick={() => {
                if (activeSession) {
                  termInstancesRef.current.get(activeSession.id)?.term.focus();
                }
              }}
              className="flex-1 min-h-0 min-w-0 p-2 overflow-hidden"
              style={{ backgroundColor: 'var(--hce-bg)' }}
              aria-label="Interactive Terminal Viewport"
            />

            {wsFallbackMode && (
              <form
                onSubmit={handleFallbackSubmit}
                className="px-3 py-1.5 border-t flex items-center gap-2 text-xs font-mono-code shrink-0"
                style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)' }}
              >
                <span className="shrink-0" style={{ color: 'var(--hce-accent)' }}>
                  {activeSession?.relCwd ? `${rootLabel}/${activeSession.relCwd}` : rootLabel} $
                </span>
                <input
                  ref={fallbackInputRef}
                  type="text"
                  value={fallbackInput}
                  onChange={(e) => setFallbackInput(e.target.value)}
                  onKeyDown={handleFallbackKeyDown}
                  disabled={isFallbackRunning}
                  placeholder="Enter command..."
                  aria-label="Terminal command input"
                  className="flex-1 min-w-0 bg-transparent outline-none"
                  style={{ color: 'var(--hce-text)' }}
                />
              </form>
            )}
          </div>
        ) : (
          <div
            ref={scrollRef}
            onClick={() => {
              if (activeTab === 'debug') debugInputRef.current?.focus();
            }}
            className="flex-1 min-w-0 h-full overflow-y-auto overflow-x-hidden p-3 font-mono-code text-xs"
          >
            {activeTab === 'problems' && (
              <div className="space-y-2 font-sans">
                {diagnostics.length > 0 && (
                  <div className="flex items-center gap-2 pb-1.5 border-b" style={{ borderColor: 'var(--hce-border)' }}>
                    <button
                      type="button"
                      onClick={() => setProblemFilter('all')}
                      className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors"
                      style={{
                        backgroundColor: problemFilter === 'all' ? 'var(--hce-accent-soft)' : 'transparent',
                        color: problemFilter === 'all' ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                      }}
                    >
                      All ({diagnostics.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProblemFilter('error')}
                      className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors flex items-center gap-1"
                      style={{
                        backgroundColor: problemFilter === 'error' ? 'var(--hce-accent-soft)' : 'transparent',
                        color: problemFilter === 'error' ? 'var(--hce-danger)' : 'var(--hce-text-muted)',
                      }}
                    >
                      <AlertCircle className="w-3 h-3" />
                      Errors ({errorDiagnosticsCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => setProblemFilter('warning')}
                      className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors flex items-center gap-1"
                      style={{
                        backgroundColor: problemFilter === 'warning' ? 'var(--hce-accent-soft)' : 'transparent',
                        color: problemFilter === 'warning' ? 'var(--hce-warning)' : 'var(--hce-text-muted)',
                      }}
                    >
                      <AlertTriangle className="w-3 h-3" />
                      Warnings ({warningDiagnosticsCount})
                    </button>
                  </div>
                )}

                {filteredDiagnostics.length === 0 ? (
                  <div className="text-xs" style={{ color: 'var(--hce-text-muted)' }}>
                    No problems have been detected in the workspace.
                  </div>
                ) : (
                  <div className="space-y-1">
                    {filteredDiagnostics.map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => onJumpToDiagnostic(d.path, d.line, d.column)}
                        className="w-full px-2 py-1.5 rounded text-left text-xs flex items-center gap-2 hover:bg-[var(--hce-surface)]"
                      >
                        {d.severity === 'error' ? (
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-danger)' }} />
                        ) : d.severity === 'warning' ? (
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-warning)' }} />
                        ) : (
                          <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                        )}
                        <span className="truncate flex-1">{d.message}</span>
                        <span className="text-[11px] shrink-0 opacity-70">{d.source}</span>
                        <span className="font-mono-code text-[11px] shrink-0" style={{ color: 'var(--hce-text-muted)' }}>
                          {d.path}:{d.line}:{d.column}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'output' && (
              <div className="space-y-1">
                {outputLogs.length === 0 ? (
                  <div style={{ color: 'var(--hce-text-muted)' }}>No output events recorded yet.</div>
                ) : (
                  outputLogs.map((entry, idx) => (
                    <div key={idx} className="whitespace-pre-wrap break-words" style={{ color: 'var(--hce-text-muted)' }}>
                      {entry}
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'debug' && (
              <div className="space-y-1.5 min-w-0">
                {debugEntries.length === 0 && (
                  <div className="text-xs pb-1" style={{ color: 'var(--hce-text-muted)' }}>
                    Debug Console ready. Evaluate JavaScript expressions or inspect{' '}
                    <code className="px-1 rounded bg-[var(--hce-surface)]">workspace</code>.
                  </div>
                )}
                {debugEntries.map((entry) => (
                  <div
                    key={entry.id}
                    className="whitespace-pre-wrap break-words leading-relaxed flex items-start gap-1.5"
                    style={{
                      color:
                        entry.kind === 'error'
                          ? 'var(--hce-danger)'
                          : entry.kind === 'input'
                            ? 'var(--hce-accent)'
                            : entry.kind === 'log'
                              ? 'var(--hce-text)'
                              : 'var(--hce-text-muted)',
                    }}
                  >
                    <span className="shrink-0 select-none opacity-80">
                      {entry.kind === 'input' ? '>' : entry.kind === 'result' ? '<' : '•'}
                    </span>
                    <span className="min-w-0 flex-1">{entry.text}</span>
                  </div>
                ))}
                <form onSubmit={handleDebugSubmit} className="flex items-center gap-1.5 pt-1 min-w-0">
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  <input
                    ref={debugInputRef}
                    type="text"
                    value={debugInput}
                    onChange={(e) => setDebugInput(e.target.value)}
                    onKeyDown={handleDebugKeyDown}
                    placeholder="Evaluate expression (e.g. workspace.filesCount, 2 + 2, clear)..."
                    aria-label="Debug Console expression input"
                    className="flex-1 min-w-0 bg-transparent outline-none"
                    style={{ color: 'var(--hce-text)' }}
                  />
                </form>
              </div>
            )}

            {activeTab === 'ports' && (
              <div className="space-y-3 font-sans">
                {showAddPortForm && (
                  <form
                    onSubmit={handleAddPortSubmit}
                    className="p-2.5 rounded border flex flex-wrap items-center gap-2"
                    style={{
                      backgroundColor: 'var(--hce-bg)',
                      borderColor: 'var(--hce-border)',
                    }}
                  >
                    <input
                      ref={portInputRef}
                      type="text"
                      inputMode="numeric"
                      value={newPortInput}
                      onChange={(e) => {
                        setNewPortInput(e.target.value);
                        if (portError) setPortError(null);
                      }}
                      placeholder="Port number (e.g. 8080)"
                      aria-label="Port number"
                      className="w-40 px-2 py-1 rounded border text-xs font-mono-code outline-none"
                      style={{
                        backgroundColor: 'var(--hce-surface)',
                        borderColor: 'var(--hce-border)',
                        color: 'var(--hce-text)',
                      }}
                    />
                    <input
                      type="text"
                      value={newPortLabel}
                      onChange={(e) => setNewPortLabel(e.target.value)}
                      placeholder="Label (optional)"
                      aria-label="Port label"
                      className="w-44 px-2 py-1 rounded border text-xs outline-none"
                      style={{
                        backgroundColor: 'var(--hce-surface)',
                        borderColor: 'var(--hce-border)',
                        color: 'var(--hce-text)',
                      }}
                    />
                    <button
                      type="submit"
                      className="px-2.5 py-1 rounded text-xs font-medium text-white"
                      style={{ backgroundColor: 'var(--hce-accent)' }}
                    >
                      Forward
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowAddPortForm(false);
                        setPortError(null);
                      }}
                      className="px-2 py-1 rounded text-xs hover:bg-[var(--hce-surface)]"
                      style={{ color: 'var(--hce-text-muted)' }}
                    >
                      Cancel
                    </button>
                    {portError && (
                      <span className="text-xs w-full" style={{ color: 'var(--hce-danger)' }}>
                        {portError}
                      </span>
                    )}
                  </form>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr
                        className="border-b text-[11px] uppercase tracking-wider"
                        style={{
                          borderColor: 'var(--hce-border)',
                          color: 'var(--hce-text-muted)',
                        }}
                      >
                        <th className="py-1.5 pr-2 font-medium whitespace-nowrap">Port</th>
                        <th className="py-1.5 pr-2 font-medium whitespace-nowrap">Address</th>
                        <th className="py-1.5 pr-2 font-medium whitespace-nowrap hidden xl:table-cell">Process</th>
                        <th className="py-1.5 pr-2 font-medium whitespace-nowrap">Status</th>
                        <th className="py-1.5 font-medium text-right whitespace-nowrap">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {forwardedPorts.map((entry) => {
                        const isLive =
                          entry.port === 3000 || (entry.port === 5500 && liveServerActive);
                        return (
                          <tr
                            key={entry.port}
                            className="border-b hover:bg-[var(--hce-surface)] transition-colors"
                            style={{ borderColor: 'var(--hce-border)' }}
                          >
                            <td className="py-1.5 pr-2 font-mono-code font-medium whitespace-nowrap">
                              <span className="inline-flex items-center gap-1.5">
                                <Globe
                                  className="w-3 h-3 shrink-0"
                                  style={{
                                    color: isLive ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                                  }}
                                />
                                <span>{entry.port}</span>
                                {entry.label && (
                                  <span
                                    className="font-sans text-[11px] opacity-75 truncate max-w-[110px]"
                                    title={entry.label}
                                  >
                                    ({entry.label})
                                  </span>
                                )}
                              </span>
                            </td>
                            <td className="py-1.5 pr-2 font-mono-code max-w-[180px]">
                              <button
                                type="button"
                                onClick={() => onOpenPortPreview(entry.port)}
                                className="hover:underline text-left truncate block w-full"
                                style={{ color: 'var(--hce-accent)' }}
                                title={`Open ${entry.forwardedAddress}`}
                              >
                                {entry.forwardedAddress}
                              </button>
                            </td>
                            <td
                              className="py-1.5 pr-2 whitespace-nowrap truncate max-w-[130px] hidden xl:table-cell"
                              style={{ color: 'var(--hce-text-muted)' }}
                              title={entry.runningProcess}
                            >
                              {entry.runningProcess}
                            </td>
                            <td className="py-1.5 pr-2 whitespace-nowrap">
                              <span
                                className="text-[11px] font-medium"
                                style={{
                                  color: isLive ? '#34d399' : 'var(--hce-text-muted)',
                                }}
                              >
                                {entry.port === 5500
                                  ? liveServerActive
                                    ? 'Listening'
                                    : 'Ready'
                                  : entry.isSystem
                                    ? 'Listening'
                                    : 'Forwarded'}
                              </span>
                            </td>
                            <td className="py-1.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => onOpenPortPreview(entry.port)}
                                  title="Open in Browser Preview"
                                  aria-label={`Open port ${entry.port} in preview`}
                                  className="p-1 rounded hover:bg-[var(--hce-bg)]"
                                  style={{ color: 'var(--hce-text-muted)' }}
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onCopyAddress(entry.forwardedAddress)}
                                  title="Copy Forwarded Address"
                                  aria-label={`Copy address for port ${entry.port}`}
                                  className="p-1 rounded hover:bg-[var(--hce-bg)]"
                                  style={{ color: 'var(--hce-text-muted)' }}
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                                {!entry.isSystem && (
                                  <button
                                    type="button"
                                    onClick={() => onRemovePort(entry.port)}
                                    title="Stop Forwarding Port"
                                    aria-label={`Stop forwarding port ${entry.port}`}
                                    className="p-1 rounded hover:bg-[var(--hce-bg)]"
                                    style={{ color: 'var(--hce-danger)' }}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Resizable Terminal Sessions Switcher */}
        {activeTab === 'terminal' && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize terminal sessions list"
              onMouseDown={(e) => startSessionsHorizontalResize(e.clientX, sessionsPaneWidth)}
              className="w-1 h-full cursor-col-resize hover:bg-[var(--hce-accent)] transition-colors shrink-0"
              title="Drag left or right to resize sessions list"
            />
            <div
              className="h-full min-h-0 flex flex-col border-l overflow-y-auto p-1.5 space-y-1 shrink-0 select-none"
              style={{
                width: `${sessionsPaneWidth}px`,
                borderColor: 'var(--hce-border)',
                backgroundColor: 'var(--hce-bg)',
              }}
              aria-label="Terminal sessions list"
            >
              {sessions.map((sess) => {
                const selected = sess.id === activeSession?.id;
                return (
                  <div
                    key={sess.id}
                    className="group flex items-center justify-between gap-1 px-2 py-1 rounded text-[11px] cursor-pointer shrink-0"
                    style={{
                      backgroundColor: selected ? 'var(--hce-accent-soft)' : 'transparent',
                      color: selected ? 'var(--hce-text)' : 'var(--hce-text-muted)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setActiveSessionId(sess.id);
                        requestAnimationFrame(() =>
                          termInstancesRef.current.get(sess.id)?.term.focus()
                        );
                      }}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                    >
                      <TerminalIcon
                        className="w-3 h-3 shrink-0"
                        style={{ color: selected ? 'var(--hce-accent)' : undefined }}
                      />
                      <span className="truncate font-mono-code">{sess.name}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleCloseTerminal(sess.id)}
                      aria-label={`Kill ${sess.name}`}
                      title="Kill Terminal"
                      className="p-0.5 rounded opacity-60 hover:opacity-100 hover:bg-[var(--hce-surface)] shrink-0"
                    >
                      <Trash2 className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </section>
  );
};
