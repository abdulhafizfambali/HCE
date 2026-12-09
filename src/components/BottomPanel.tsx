import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  ExternalLink,
  Globe,
  Info,
  Maximize2,
  Minimize2,
  Plus,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BottomPanelView,
  DiagnosticItem,
  ForwardedPort,
  WorkspaceFile,
} from '../types/ide';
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
  onClearOutput: () => void;
  onAddPort: (entry: ForwardedPort) => void;
  onRemovePort: (port: number) => void;
  onOpenPortPreview: (port: number) => void;
  onCopyAddress: (address: string) => void;
}

interface TerminalLine {
  id: number;
  kind: 'prompt' | 'out' | 'err';
  text: string;
}

interface TerminalSession {
  id: string;
  name: string;
  cwd: string;
  lines: TerminalLine[];
  history: string[];
}

interface DebugEntry {
  id: number;
  kind: 'input' | 'log' | 'result' | 'error';
  text: string;
}

function formatProjectPromptPath(rootLabel: string, cwd: string): string {
  const cleanRoot = rootLabel || 'workspace';
  const cleanCwd = cwd.replace(/^\/+|\/+$/g, '').replace(/\//g, '\\');
  return cleanCwd
    ? `PS C:\\HCE\\Projects\\${cleanRoot}\\${cleanCwd}>`
    : `PS C:\\HCE\\Projects\\${cleanRoot}>`;
}

function createTerminalSession(index: number, rootLabel: string): TerminalSession {
  return {
    id: `term-${Date.now()}-${index}`,
    name: `bash ${index}`,
    cwd: '',
    history: [],
    lines: [
      {
        id: 1,
        kind: 'out',
        text: `HCE Terminal #${index} — Project directory: ${formatProjectPromptPath(rootLabel, '')}`,
      },
    ],
  };
}

export const BottomPanel: React.FC<BottomPanelProps> = ({
  workspaceName,
  activeFilePath,
  activeTab,
  height,
  isMaximized,
  files,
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
  onClearOutput,
  onAddPort,
  onRemovePort,
  onOpenPortPreview,
  onCopyAddress,
}) => {
  const rootLabel = workspaceName || 'workspace';
  const nextCounterRef = useRef(2);
  const [sessions, setSessions] = useState<TerminalSession[]>(() => [
    createTerminalSession(1, rootLabel),
  ]);
  const [activeSessionId, setActiveSessionId] = useState<string>(() => sessions[0]?.id ?? '');
  const [sessionsPaneWidth, setSessionsPaneWidth] = useState(148);
  const [input, setInput] = useState('');
  const [historyIdx, setHistoryIdx] = useState(-1);
  const [isRunning, setIsRunning] = useState(false);
  const [runningSessionId, setRunningSessionId] = useState<string | null>(null);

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
  const terminalInputRef = useRef<HTMLInputElement>(null);
  const debugInputRef = useRef<HTMLInputElement>(null);
  const portInputRef = useRef<HTMLInputElement>(null);
  const handledNonceRef = useRef<number>(0);
  const handledNewTermNonceRef = useRef<number>(newTerminalNonce);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0];

  useEffect(() => {
    if (activeTab === 'terminal') {
      requestAnimationFrame(() => terminalInputRef.current?.focus());
    } else if (activeTab === 'debug') {
      requestAnimationFrame(() => debugInputRef.current?.focus());
    } else if (activeTab === 'ports' && showAddPortForm) {
      requestAnimationFrame(() => portInputRef.current?.focus());
    }
  }, [activeTab, showAddPortForm]);

  useEffect(() => {
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.history.length === 0 && sess.lines.length <= 1 && sess.cwd === '') {
          return {
            ...sess,
            lines: [
              {
                id: 1,
                kind: 'out',
                text: `HCE Terminal #${sess.name.replace(/\D+/g, '') || '1'} — Project directory: ${formatProjectPromptPath(rootLabel, '')}`,
              },
            ],
          };
        }
        return sess;
      })
    );
  }, [rootLabel]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [activeSession?.lines, outputLogs, debugEntries, activeTab, isMaximized]);

  const appendChunkToSession = (
    targetSessionId: string,
    kind: 'out' | 'err',
    rawChunk: string
  ) => {
    const normalized = rawChunk.replace(/\r\n/g, '\n');
    if (!normalized) return;
    const parts = normalized.split('\n');
    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== targetSessionId) return sess;
        const linesCopy = [...sess.lines];
        let nextId = linesCopy.length > 0 ? linesCopy[linesCopy.length - 1].id + 1 : 1;

        for (let i = 0; i < parts.length; i++) {
          const seg = parts[i];
          if (i === 0) {
            const last = linesCopy[linesCopy.length - 1];
            if (last && last.kind === kind && !last.text.endsWith('\n')) {
              linesCopy[linesCopy.length - 1] = {
                ...last,
                text: last.text + seg,
              };
            } else if (seg.length > 0) {
              linesCopy.push({ id: nextId++, kind, text: seg });
            }
          } else {
            if (seg.length > 0 || i < parts.length - 1) {
              linesCopy.push({ id: nextId++, kind, text: seg });
            }
          }
        }

        // Cap terminal scrollback cleanly
        const capped = linesCopy.length > 1500 ? linesCopy.slice(-1500) : linesCopy;
        return {
          ...sess,
          lines: capped,
        };
      })
    );
  };

  const handleStopRunning = async () => {
    const targetId = runningSessionId || activeSession?.id;
    if (!targetId || !onStopWorkspaceCommand) return;
    await onStopWorkspaceCommand(targetId);
  };

  const executeInSession = async (
    targetSession: TerminalSession,
    rawCommand: string,
    overrideCwd?: string
  ) => {
    const trimmed = rawCommand.trim();
    if (!trimmed) return;
    const effectiveCwd = overrideCwd !== undefined ? overrideCwd : targetSession.cwd;
    const promptPrefix = formatProjectPromptPath(rootLabel, effectiveCwd);
    const promptText = `${promptPrefix} ${trimmed}`;

    let streamedAnything = false;

    setSessions((prev) =>
      prev.map((sess) => {
        if (sess.id !== targetSession.id) return sess;
        const nextHistory = [trimmed, ...sess.history.slice(0, 49)];
        let nextId = sess.lines.length > 0 ? sess.lines[sess.lines.length - 1].id + 1 : 1;
        return {
          ...sess,
          history: nextHistory,
          lines: [...sess.lines, { id: nextId++, kind: 'prompt', text: promptText }],
        };
      })
    );

    setIsRunning(true);
    setRunningSessionId(targetSession.id);
    onTerminalRunningChange?.(targetSession.id);

    try {
      const result = await onRunWorkspaceCommand(targetSession.id, trimmed, effectiveCwd, {
        onStdoutChunk: (chunk) => {
          streamedAnything = true;
          appendChunkToSession(targetSession.id, 'out', chunk);
        },
        onStderrChunk: (chunk) => {
          streamedAnything = true;
          appendChunkToSession(targetSession.id, 'err', chunk);
        },
      });

      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== targetSession.id) return sess;
          if (result.clear) {
            return {
              ...sess,
              cwd: result.newCwd !== undefined ? result.newCwd : sess.cwd,
              lines: [],
            };
          }
          let nextId = sess.lines.length > 0 ? sess.lines[sess.lines.length - 1].id + 1 : 1;
          const appended: TerminalLine[] = [];
          if (!streamedAnything) {
            const stdoutText = result.stdout.replace(/\r\n/g, '\n').replace(/\n+$/, '');
            const stderrText = result.stderr.replace(/\r\n/g, '\n').replace(/\n+$/, '');
            if (stdoutText) {
              for (const line of stdoutText.split('\n')) {
                appended.push({ id: nextId++, kind: 'out', text: line });
              }
            }
            if (stderrText) {
              for (const line of stderrText.split('\n')) {
                appended.push({ id: nextId++, kind: 'err', text: line });
              }
            }
          }
          if (result.exitCode !== 0 && !result.killed) {
            appended.push({
              id: nextId++,
              kind: 'err',
              text: `[Process exited with code ${result.exitCode}]`,
            });
          }
          return {
            ...sess,
            cwd: result.newCwd !== undefined ? result.newCwd : sess.cwd,
            lines: appended.length > 0 ? [...sess.lines, ...appended] : sess.lines,
          };
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Command execution failed.';
      setSessions((prev) =>
        prev.map((sess) => {
          if (sess.id !== targetSession.id) return sess;
          let nextId = sess.lines.length > 0 ? sess.lines[sess.lines.length - 1].id + 1 : 1;
          return {
            ...sess,
            lines: [...sess.lines, { id: nextId++, kind: 'err', text: msg }],
          };
        })
      );
    } finally {
      setIsRunning(false);
      setRunningSessionId(null);
      onTerminalRunningChange?.(null);
    }
  };

  useEffect(() => {
    if (!queuedCommand || queuedCommand.nonce === handledNonceRef.current || !activeSession) {
      return;
    }
    handledNonceRef.current = queuedCommand.nonce;
    void executeInSession(activeSession, queuedCommand.command, queuedCommand.cwd ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queuedCommand]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSession || isRunning) return;
    const raw = input.trim();
    if (!raw) return;
    setInput('');
    setHistoryIdx(-1);
    await executeInSession(activeSession, raw);
    requestAnimationFrame(() => terminalInputRef.current?.focus());
  };

  const handleCreateTerminal = () => {
    const idx = nextCounterRef.current++;
    const fresh = createTerminalSession(idx, rootLabel);
    setSessions((prev) => [...prev, fresh]);
    setActiveSessionId(fresh.id);
    onChangeTab('terminal');
    setHistoryIdx(-1);
    setInput('');
    requestAnimationFrame(() => terminalInputRef.current?.focus());
  };

  useEffect(() => {
    if (!newTerminalNonce || newTerminalNonce === handledNewTermNonceRef.current) return;
    handledNewTermNonceRef.current = newTerminalNonce;
    handleCreateTerminal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newTerminalNonce]);

  const handleCloseTerminal = (id: string) => {
    const outcome = removeTerminalSession(sessions, id, activeSessionId);
    if (outcome.shouldClosePanel) {
      nextCounterRef.current = 1;
      onClosePanel();
      return;
    }
    setSessions((prev) => prev.filter((s) => s.id !== id));
    if (outcome.nextActiveId) {
      setActiveSessionId(outcome.nextActiveId);
    }
  };

  const handleClearActiveTerminal = () => {
    if (!activeSession) return;
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, lines: [] } : s))
    );
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!activeSession) return;
    const hist = activeSession.history;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const nextIdx = Math.min(hist.length - 1, historyIdx + 1);
      if (hist[nextIdx] !== undefined) {
        setHistoryIdx(nextIdx);
        setInput(hist[nextIdx]);
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = historyIdx - 1;
      if (nextIdx < 0) {
        setHistoryIdx(-1);
        setInput('');
      } else if (hist[nextIdx] !== undefined) {
        setHistoryIdx(nextIdx);
        setInput(hist[nextIdx]);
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

    const added: DebugEntry[] = [
      { id: debugNextIdRef.current++, kind: 'input', text: raw },
    ];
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
      setSessionsPaneWidth(Math.max(96, Math.min(320, startWidth + delta)));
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
                badge: null,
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

        <div className="flex items-center gap-1 shrink-0">
          {activeTab === 'terminal' && (
            <>
              {isRunning && onStopWorkspaceCommand && (
                <button
                  type="button"
                  onClick={() => void handleStopRunning()}
                  aria-label="Stop Running Command"
                  title="Stop running process (Ctrl+C)"
                  className="px-2 py-0.5 rounded flex items-center gap-1 text-[11px] font-medium text-white whitespace-nowrap shrink-0"
                  style={{ backgroundColor: 'var(--hce-danger)' }}
                >
                  <Square className="w-2.5 h-2.5 fill-current shrink-0" />
                  <span>Stop</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleCreateTerminal}
                aria-label="New Terminal"
                title="New Terminal in Project Root (Ctrl+Shift+`)"
                className="px-1.5 py-0.5 rounded hover:bg-[var(--hce-surface)] flex items-center gap-1 text-[11px] whitespace-nowrap shrink-0"
                style={{ color: 'var(--hce-text)' }}
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline whitespace-nowrap">New Terminal</span>
              </button>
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
        <div
          ref={scrollRef}
          onClick={() => {
            if (activeTab === 'terminal') terminalInputRef.current?.focus();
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
                  Debug Console ready. Evaluate JavaScript expressions or inspect <code className="px-1 rounded bg-[var(--hce-surface)]">workspace</code>.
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

          {activeTab === 'terminal' && activeSession && (
            <div className="space-y-1 min-w-0">
              {activeSession.lines.map((line) => (
                <div
                  key={line.id}
                  className="whitespace-pre-wrap break-words leading-relaxed"
                  style={{
                    color:
                      line.kind === 'err'
                        ? 'var(--hce-danger)'
                        : line.kind === 'prompt'
                          ? 'var(--hce-accent)'
                          : 'var(--hce-text)',
                  }}
                >
                  {line.text}
                </div>
              ))}
              <form onSubmit={handleSubmit} className="flex items-center gap-2 pt-1 min-w-0">
                <span
                  className="shrink-0 max-w-[60%] truncate flex items-center gap-1"
                  style={{ color: 'var(--hce-accent)' }}
                  title={formatProjectPromptPath(rootLabel, activeSession.cwd)}
                >
                  <Terminal className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {formatProjectPromptPath(rootLabel, activeSession.cwd)}
                  </span>
                </span>
                <input
                  ref={terminalInputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (isRunning && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
                      e.preventDefault();
                      void handleStopRunning();
                      return;
                    }
                    handleKeyDown(e);
                  }}
                  readOnly={isRunning}
                  placeholder={
                    isRunning
                      ? 'Process running... Press Ctrl+C or click Stop to cancel'
                      : 'Type command (python, pip, node, npm, git, g++, javac, help)...'
                  }
                  aria-label="Terminal command input"
                  dir="auto"
                  className="flex-1 min-w-0 bg-transparent outline-none"
                  style={{ color: isRunning ? 'var(--hce-text-muted)' : 'var(--hce-text)' }}
                />
                {isRunning && onStopWorkspaceCommand && (
                  <button
                    type="button"
                    onClick={() => void handleStopRunning()}
                    className="px-2 py-0.5 rounded text-[11px] font-medium text-white shrink-0"
                    style={{ backgroundColor: 'var(--hce-danger)' }}
                  >
                    Stop
                  </button>
                )}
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
                        requestAnimationFrame(() => terminalInputRef.current?.focus());
                      }}
                      className="flex-1 min-w-0 flex items-center gap-1.5 text-left"
                    >
                      <Terminal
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
