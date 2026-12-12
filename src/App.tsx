import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AgentAttachment,
  AgentChangedFileSummary,
  AgentChecklistItem,
  AgentExecutionEvent,
  AgentExecutionReport,
  AgentMessage,
  AgentProgressUpdate,
  AgentProposal,
  AgentScreenshotArtifact,
  AppUpdateState,
  BottomPanelView,
  BuildDeliverable,
  DeliverableTarget,
  CommitSnapshot,
  DiagnosticItem,
  EditorSettings,
  EditorTab,
  ExtensionItem,
  ForwardedPort,
  GitAccount,
  LanguageId,
  QueuedAgentPrompt,
  SidebarView,
  WorkspaceFile,
} from './types/ide';
import { INITIAL_EXTENSIONS } from './data/extensionsCatalog';
import { detectLanguageFromPath, formatCodeContent } from './utils/languageRegistry';
import { applyWorkspaceProposalsBatch, type WorkspaceBatchApplyResult } from './utils/buildModeApply';
import { resolveRunCommand } from './utils/runFileHelper';
import { isDarkTheme } from './utils/codemirrorSupport';
import { dequeuePrompt, enqueuePrompt } from './utils/agentAndTerminalHelpers';
import { createForwardedPortEntry } from './utils/bottomPanelHelpers';
import {
  ensureHceSession,
  hceFetch,
  setAccessCodeRequiredHandler,
  submitWorkspaceAccessCode,
} from './utils/apiClient';
import { analyzeFileDiagnostics } from './utils/diagnostics';
import {
  deleteLocalFile,
  exportWorkspaceAsZip,
  materializeClonedRepoInDirectory,
  openLocalDirectory,
  pickParentDirectoryHandle,
  supportsFileSystemAccess,
  writeLocalFile,
} from './utils/localFsSync';
import type { LocalFolderHandle } from './utils/localFsSync';
import { TitleBar } from './components/TitleBar';
import { ActivityBar } from './components/ActivityBar';
import { ExplorerSidebar } from './components/ExplorerSidebar';
import { SearchSidebar } from './components/SearchSidebar';
import { SourceControlSidebar } from './components/SourceControlSidebar';
import type { GitRemoteMeta } from './components/SourceControlSidebar';
import { ExtensionsSidebar } from './components/ExtensionsSidebar';
import { EditorPaneView } from './components/EditorPaneView';
import type { PreviewSessionInfo } from './components/IntegratedBrowser';
import { BottomPanel } from './components/BottomPanel';
import type {
  TerminalExecStreamCallbacks,
  WorkspaceTerminalDelta,
  WorkspaceTerminalExecResult,
} from './components/BottomPanel';
import { AIAgentPanel } from './components/AIAgentPanel';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import type { PaletteCommand } from './components/CommandPaletteModal';
import { CloneRepoModal } from './components/CloneRepoModal';
import type { CloneDestination } from './components/CloneRepoModal';
import { GitAccountModal } from './components/GitAccountModal';
import { BuildAppModal } from './components/BuildAppModal';
import { StatusBar } from './components/StatusBar';

const SETTINGS_STORAGE_KEY = 'hce.settings.v1';
const EXTENSIONS_STORAGE_KEY = 'hce.extensions.v1';
const WORKSPACE_STORAGE_KEY = 'hce.workspace.v2';
const BUILD_MODE_STORAGE_KEY = 'hce.agent.buildMode.v1';

const WELCOME_TAB: EditorTab = {
  id: 'welcome:home',
  kind: 'welcome',
  path: 'welcome',
  title: 'Welcome',
};

const DEFAULT_SETTINGS: EditorSettings = {
  theme: 'obsidian',
  fontSize: 13,
  tabSize: 2,
  wordWrap: false,
  minimap: true,
  lineNumbers: true,
  bracketGuides: true,
  autoCloseBrackets: true,
  inlineAiCompletion: true,
  largeFileThresholdLines: 10000,
  autoSave: 'off',
};

function loadInitialSettings(): EditorSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    // ignore storage errors
  }
  return DEFAULT_SETTINGS;
}

function loadInitialExtensions(): ExtensionItem[] {
  try {
    const raw = localStorage.getItem(EXTENSIONS_STORAGE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as ExtensionItem[];
      if (Array.isArray(saved) && saved.length > 0) {
        const byId = new Map(saved.map((item) => [item.id, item]));
        const merged = [...saved];
        for (const catalogItem of INITIAL_EXTENSIONS) {
          if (!byId.has(catalogItem.id)) {
            merged.push(catalogItem);
          }
        }
        return merged;
      }
    }
  } catch {
    // ignore storage errors
  }
  return INITIAL_EXTENSIONS;
}

interface LoadedWorkspace {
  name: string;
  files: Record<string, WorkspaceFile>;
  folders: string[];
  gitRemote?: GitRemoteMeta | null;
}

function loadInitialWorkspace(): LoadedWorkspace {
  return {
    name: '',
    files: {},
    folders: [],
    gitRemote: null,
  };
}

export default function App() {
  const initialWs = useMemo(() => loadInitialWorkspace(), []);

  const [workspaceName, setWorkspaceName] = useState<string>(initialWs.name);
  const [files, setFiles] = useState<Record<string, WorkspaceFile>>(initialWs.files);
  const [folders, setFolders] = useState<string[]>(initialWs.folders ?? []);
  const [gitRemote, setGitRemote] = useState<GitRemoteMeta | null>(initialWs.gitRemote ?? null);
  const [gitAccount, setGitAccount] = useState<GitAccount | null>(null);
  const [gitSessionToken, setGitSessionToken] = useState<string>('');
  const [stagedPaths, setStagedPaths] = useState<string[]>([]);
  const [localFolderHandle, setLocalFolderHandle] = useState<LocalFolderHandle | null>(null);

  const [settings, setSettings] = useState<EditorSettings>(loadInitialSettings);
  const [extensions, setExtensions] = useState<ExtensionItem[]>(loadInitialExtensions);

  const [leftSidebarView, setLeftSidebarView] = useState<SidebarView>('explorer');
  const [showLeftSidebar, setShowLeftSidebar] = useState(true);
  const [showBottomPanel, setShowBottomPanel] = useState(false);
  const [bottomPanelTab, setBottomPanelTab] = useState<BottomPanelView>('terminal');
  const [showAgentPanel, setShowAgentPanel] = useState(true);

  const [leftWidth, setLeftWidth] = useState(260);
  const [rightWidth, setRightWidth] = useState(380);
  const [bottomPanelHeight, setBottomPanelHeight] = useState(224);
  const [isBottomPanelMaximized, setIsBottomPanelMaximized] = useState(false);

  const [primaryTabs, setPrimaryTabs] = useState<EditorTab[]>(() => {
    const fileKeys = Object.keys(initialWs.files);
    if (fileKeys.length === 0) {
      return [WELCOME_TAB];
    }
    const firstPath = initialWs.files['src/app/EditorCore.ts']
      ? 'src/app/EditorCore.ts'
      : fileKeys[0];
    return [
      {
        id: `file:${firstPath}`,
        kind: 'file',
        path: firstPath,
        title: firstPath.split('/').pop() ?? firstPath,
      },
    ];
  });
  const [primaryActiveTabId, setPrimaryActiveTabId] = useState<string | null>(() => {
    const fileKeys = Object.keys(initialWs.files);
    if (fileKeys.length === 0) {
      return WELCOME_TAB.id;
    }
    return initialWs.files['src/app/EditorCore.ts']
      ? 'file:src/app/EditorCore.ts'
      : `file:${fileKeys[0]}`;
  });

  const [isSplitEditor, setIsSplitEditor] = useState(false);
  const [secondaryTabs, setSecondaryTabs] = useState<EditorTab[]>([]);
  const [secondaryActiveTabId, setSecondaryActiveTabId] = useState<string | null>(null);
  const [focusedPane, setFocusedPane] = useState<'primary' | 'secondary'>('primary');

  const [cursorPos, setCursorPos] = useState({ line: 1, column: 1 });
  const [jumpTarget, setJumpTarget] = useState<{
    path: string;
    line: number;
    column: number;
    nonce: number;
  } | null>(null);

  const [editorSearchTriggerNonce, setEditorSearchTriggerNonce] = useState(0);
  const [sidebarSearchFocusNonce, setSidebarSearchFocusNonce] = useState(0);
  const [sidebarShowReplace, setSidebarShowReplace] = useState(false);
  const [queuedTerminalCmd, setQueuedTerminalCmd] = useState<{
    nonce: number;
    command: string;
    cwd?: string;
  } | null>(null);
  const [newTerminalNonce, setNewTerminalNonce] = useState(0);
  const [runningTerminalSessionId, setRunningTerminalSessionId] = useState<string | null>(null);
  const [customRunCommands, setCustomRunCommands] = useState<Record<string, string>>({});

  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState(false);
  const [isCloneModalOpen, setIsCloneModalOpen] = useState(false);
  const [isAccountsModalOpen, setIsAccountsModalOpen] = useState(false);
  const [isBuildModalOpen, setIsBuildModalOpen] = useState(false);
  const [isCloningRepo, setIsCloningRepo] = useState(false);
  const [isPullingRepo, setIsPullingRepo] = useState(false);
  const [isPushingRepo, setIsPushingRepo] = useState(false);
  const [cloneRepoError, setCloneRepoError] = useState<string | null>(null);
  const [commits, setCommits] = useState<CommitSnapshot[]>([]);
  const [outputLogs, setOutputLogs] = useState<string[]>([]);
  const [liveServerActive, setLiveServerActive] = useState(false);
  const [previewSession, setPreviewSession] = useState<PreviewSessionInfo | null>(null);
  const [isAccessCodeModalOpen, setIsAccessCodeModalOpen] = useState(false);
  const [accessCodeInput, setAccessCodeInput] = useState('');
  const [accessCodeError, setAccessCodeError] = useState<string | null>(null);
  const [isSubmittingAccessCode, setIsSubmittingAccessCode] = useState(false);
  const [customForwardedPorts, setCustomForwardedPorts] = useState<ForwardedPort[]>([]);
  const [updateState, setUpdateState] = useState<AppUpdateState | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // AI Agent state (deep reasoning always active; Build Mode runs autonomously in sandbox)
  const [buildMode, setBuildMode] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(BUILD_MODE_STORAGE_KEY);
      if (saved === 'false') return false;
      if (saved === 'true') return true;
    } catch {
      // ignore storage errors
    }
    return true;
  });
  const [agentMessages, setAgentMessages] = useState<AgentMessage[]>([]);
  const [isAgentLoading, setIsAgentLoading] = useState(false);
  const [agentLiveStatus, setAgentLiveStatus] = useState<string>('');
  const [agentLiveSteps, setAgentLiveSteps] = useState<string[]>([]);
  const [agentLiveChecklist, setAgentLiveChecklist] = useState<AgentChecklistItem[]>([]);
  const [agentLiveDeliverables, setAgentLiveDeliverables] = useState<BuildDeliverable[]>([]);
  const [agentLiveScreenshots, setAgentLiveScreenshots] = useState<AgentScreenshotArtifact[]>([]);
  const [agentLiveReport, setAgentLiveReport] = useState<AgentExecutionReport | null>(null);
  const [agentLiveProgressUpdates, setAgentLiveProgressUpdates] = useState<AgentProgressUpdate[]>([]);
  const [agentLiveExecutionEvents, setAgentLiveExecutionEvents] = useState<AgentExecutionEvent[]>([]);
  const [agentStartedAt, setAgentStartedAt] = useState<number | null>(null);
  const [lastAgentDurationMs, setLastAgentDurationMs] = useState<number | null>(null);
  const [agentPromptQueue, setAgentPromptQueue] = useState<QueuedAgentPrompt[]>([]);
  const [isAgentCancelling, setIsAgentCancelling] = useState(false);
  const activeAgentAbortRef = useRef<{ requestId: string; controller: AbortController } | null>(null);

  const handleCancelAgentTurn = useCallback(async () => {
    const active = activeAgentAbortRef.current;
    if (!active || isAgentCancelling) return;
    setIsAgentCancelling(true);
    setAgentPromptQueue([]);
    setAgentLiveStatus('Stopping agent and preserving completed work...');

    try {
      await hceFetch('/api/agent/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: active.requestId }),
      });
    } catch {
      // ignore
    }

    setTimeout(() => {
      active.controller.abort();
    }, 600);
  }, [isAgentCancelling]);

  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<{
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
  } | null>(null);

  const folderFallbackInputRef = useRef<HTMLInputElement>(null);
  const agentRunningRef = useRef(false);
  const buildRevertSnapshotsRef = useRef<
    Map<
      string,
      {
        files: Record<string, WorkspaceFile>;
        folders: string[];
        workspaceName: string;
      }
    >
  >(new Map());

  useEffect(() => {
    try {
      localStorage.setItem(BUILD_MODE_STORAGE_KEY, String(buildMode));
    } catch {
      // ignore storage errors
    }
  }, [buildMode]);

  const appendLog = useCallback((msg: string) => {
    const stamp = new Date().toLocaleTimeString();
    setOutputLogs((prev) => [...prev.slice(-120), `[${stamp}] ${msg}`]);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(id);
  }, [toast]);

  const previewSessionRef = useRef<PreviewSessionInfo | null>(null);
  previewSessionRef.current = previewSession;

  useEffect(() => {
    setAccessCodeRequiredHandler(() => {
      setIsAccessCodeModalOpen(true);
    });
    void ensureHceSession().catch(() => {
      // handled via access code prompt if server requires HCE_ACCESS_CODE
    });
    return () => {
      setAccessCodeRequiredHandler(null);
    };
  }, []);

  const forwardedPorts = useMemo<ForwardedPort[]>(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
    const previewUrl = previewSession
      ? `${origin}/api/preview/s/${encodeURIComponent(previewSession.previewId)}/index.html?pt=${encodeURIComponent(previewSession.previewToken)}`
      : undefined;
    const systemPorts: ForwardedPort[] = [
      {
        ...createForwardedPortEntry(3000, origin, 'HCE App Server', 'Node / Express + Vite'),
        isSystem: true,
      },
      {
        ...createForwardedPortEntry(5500, origin, 'Live Server Preview', 'HCE Live Server', previewUrl),
        isSystem: true,
      },
    ];
    return [...systemPorts, ...customForwardedPorts];
  }, [customForwardedPorts, previewSession]);

  const checkForUpdates = useCallback(
    async (silent = true) => {
      try {
        const hceDesktop = (
          window as unknown as {
            hceDesktop?: {
              checkForUpdates?: () => Promise<AppUpdateState | null>;
            };
          }
        ).hceDesktop;

        if (hceDesktop?.checkForUpdates) {
          const desktopRes = await hceDesktop.checkForUpdates();
          if (desktopRes) {
            setUpdateState(desktopRes);
            if (!silent) {
              showToast(
                desktopRes.updateAvailable
                  ? `Update available: v${desktopRes.latestVersion}`
                  : `Hafiz Code Editor is up to date (v${desktopRes.currentVersion})`
              );
            }
            return;
          }
        }

        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration();
          if (reg) {
            await reg.update().catch(() => {});
            if (reg.waiting) {
              setUpdateState({
                currentVersion: '1.0.0',
                latestVersion: 'New Build',
                updateAvailable: true,
                source: 'pwa',
              });
              if (!silent) showToast('A newer app update is ready to install');
              return;
            }
          }
        }

        const res = await fetch('/api/updates/check');
        if (res.ok) {
          const data = (await res.json()) as AppUpdateState;
          setUpdateState(data);
          if (!silent) {
            showToast(
              data.updateAvailable
                ? `Update available: v${data.latestVersion}`
                : `Hafiz Code Editor is up to date (v${data.currentVersion})`
            );
          }
          return;
        }
      } catch {
        if (!silent) showToast('Unable to check for updates right now');
      }
    },
    [showToast]
  );

  const handleApplyUpdate = useCallback(() => {
    const hceDesktop = (
      window as unknown as {
        hceDesktop?: {
          installUpdate?: () => void;
        };
      }
    ).hceDesktop;

    if (updateState?.source === 'desktop' && hceDesktop?.installUpdate) {
      hceDesktop.installUpdate();
      return;
    }

    if (updateState?.source === 'pwa' && 'serviceWorker' in navigator) {
      void navigator.serviceWorker.getRegistration().then((reg) => {
        if (reg?.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        window.location.reload();
      });
      return;
    }

    if (updateState?.releaseUrl) {
      window.open(updateState.releaseUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    void checkForUpdates(false);
  }, [updateState, checkForUpdates]);

  const handleDownloadPythonDesktopKit = useCallback(async () => {
    try {
      const res = await hceFetch('/api/desktop/installer-kit');
      const data = (await res.json()) as {
        ok?: boolean;
        deliverable?: BuildDeliverable;
        error?: string;
      };
      if (!res.ok || !data.deliverable) {
        throw new Error(data.error || 'Could not generate Python Desktop Installer Kit.');
      }
      const deliverable = data.deliverable;
      const link = document.createElement('a');
      link.href = deliverable.url;
      link.download = deliverable.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setAgentMessages((prev) => [
        ...prev,
        {
          id: `msg-${Date.now()}-desktop-kit`,
          role: 'assistant',
          content:
            'Your Hafiz Code Editor (HCE) Python Desktop Installer Kit is ready. Extract the ZIP and run `python install_desktop_shortcut.py` to install HCE onto your Desktop, or run `build_windows_exe.bat` to compile `HafizCodeEditor.exe` with PyInstaller.',
          timestamp: Date.now(),
          deliverables: [deliverable],
        },
      ]);
      setShowAgentPanel(true);
      showToast('Downloading Hafiz Code Editor Python Desktop Installer Kit');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Desktop kit generation failed.');
    }
  }, [showToast]);

  const handleInstallDesktopApp = useCallback(async () => {
    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === 'accepted') {
          setDeferredInstallPrompt(null);
          showToast('Hafiz Code Editor installed as Desktop App');
          return;
        }
      } catch {
        // fallback to Python Desktop Installer Kit below
      }
    }
    await handleDownloadPythonDesktopKit();
  }, [deferredInstallPrompt, handleDownloadPythonDesktopKit, showToast]);

  const handlePackageWorkspace = useCallback(
    async (params: { target: DeliverableTarget; appName?: string; packageId?: string }) => {
      const fileEntries = Object.values(filesRef.current).map((f) => ({
        path: f.path,
        content: f.content,
      }));
      if (fileEntries.length === 0) {
        showToast('Open or create project files first before packaging.');
        return undefined;
      }
      try {
        const res = await hceFetch('/api/builds/package', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            target: params.target,
            appName: params.appName || workspaceName || 'HCE-App',
            packageId: params.packageId || 'com.hce.app',
            files: fileEntries,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          deliverable?: BuildDeliverable;
          errors?: string[];
          error?: string;
        };
        if (!res.ok || !data.deliverable) {
          throw new Error(data.errors?.[0] || data.error || 'Packaging failed.');
        }
        setAgentMessages((prev) => [
          ...prev,
          {
            id: `msg-${Date.now()}-pkg`,
            role: 'assistant',
            content: `Packaged **${data.deliverable!.filename}** (${params.target}).`,
            timestamp: Date.now(),
            deliverables: [data.deliverable!],
          },
        ]);
        setShowAgentPanel(true);
        showToast(`Packaged ${data.deliverable.filename}`);
        return data.deliverable;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Build packaging failed.');
        throw err;
      }
    },
    [workspaceName, showToast]
  );

  useEffect(() => {
    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(
        e as unknown as {
          prompt: () => Promise<void>;
          userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
        }
      );
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
  }, []);

  useEffect(() => {
    const hceDesktop = (
      window as unknown as {
        hceDesktop?: {
          onUpdateAvailable?: (cb: (info: AppUpdateState) => void) => () => void;
        };
      }
    ).hceDesktop;
    const unsubDesktop = hceDesktop?.onUpdateAvailable?.((info) => {
      setUpdateState(info);
    });
    void checkForUpdates(true);
    return () => {
      if (typeof unsubDesktop === 'function') unsubDesktop();
    };
  }, [checkForUpdates]);

  // Sync theme attributes to documentElement
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', settings.theme);
    const isDark = isDarkTheme(settings.theme);
    if (isDark) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings]);

  useEffect(() => {
    try {
      localStorage.setItem(EXTENSIONS_STORAGE_KEY, JSON.stringify(extensions));
    } catch {
      // ignore
    }
  }, [extensions]);

  // Persist virtual workspace (skip giant >300KB generated benchmark files so localStorage stays fast)
  useEffect(() => {
    if (localFolderHandle) return;
    const timer = setTimeout(() => {
      try {
        if (!workspaceName && Object.keys(files).length === 0) {
          localStorage.removeItem(WORKSPACE_STORAGE_KEY);
          return;
        }
        const compactFiles: Record<string, (typeof files)[string]> = {};
        for (const [k, v] of Object.entries(files)) {
          if (v.content.length < 300_000) {
            compactFiles[k] = v;
          }
        }
        localStorage.setItem(
          WORKSPACE_STORAGE_KEY,
          JSON.stringify({ name: workspaceName, files: compactFiles, folders, gitRemote })
        );
      } catch {
        // ignore quota errors
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [files, folders, workspaceName, gitRemote, localFolderHandle]);

  const diagnosticsEnabled = useMemo(() => {
    const ext = extensions.find((e) => e.id === 'hce.diagnostics-live');
    return ext ? ext.installed && ext.enabled : true;
  }, [extensions]);

  const pythonExtensionEnabled = useMemo(() => {
    return extensions.some(
      (e) => (e.id === 'hce.lang-python' || e.id === 'ms-python.python') && e.installed && e.enabled
    );
  }, [extensions]);

  const diagnostics: DiagnosticItem[] = useMemo(() => {
    if (!diagnosticsEnabled) return [];
    const list: DiagnosticItem[] = [];
    for (const file of Object.values(files)) {
      const items = analyzeFileDiagnostics(file.path, file.content, file.language, {
        pythonLinting: pythonExtensionEnabled,
      });
      list.push(...items);
    }
    return list;
  }, [files, diagnosticsEnabled, pythonExtensionEnabled]);

  const errorCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'error').length,
    [diagnostics]
  );
  const warningCount = useMemo(
    () => diagnostics.filter((d) => d.severity === 'warning').length,
    [diagnostics]
  );

  const modifiedCount = useMemo(
    () => Object.values(files).filter((f) => f.content !== f.originalContent).length,
    [files]
  );

  const pendingProposalsCount = useMemo(() => {
    let count = 0;
    for (const m of agentMessages) {
      for (const p of m.proposals ?? []) {
        if (p.status === 'pending') count++;
      }
    }
    return count;
  }, [agentMessages]);

  const activePaneTabs = focusedPane === 'secondary' && isSplitEditor ? secondaryTabs : primaryTabs;
  const activePaneTabId =
    focusedPane === 'secondary' && isSplitEditor ? secondaryActiveTabId : primaryActiveTabId;
  const activeTab = activePaneTabs.find((t) => t.id === activePaneTabId) ?? null;
  const activeFilePath = activeTab?.kind === 'file' ? activeTab.path : null;
  const activeFile = activeFilePath ? files[activeFilePath] : undefined;

  const openTabInPane = useCallback(
    (tab: EditorTab, targetPane: 'primary' | 'secondary' = focusedPane) => {
      if (targetPane === 'secondary' && isSplitEditor) {
        setSecondaryTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
        setSecondaryActiveTabId(tab.id);
      } else {
        setPrimaryTabs((prev) => (prev.some((t) => t.id === tab.id) ? prev : [...prev, tab]));
        setPrimaryActiveTabId(tab.id);
      }
    },
    [focusedPane, isSplitEditor]
  );

  const openFile = useCallback(
    (filePath: string) => {
      if (!files[filePath]) return;
      openTabInPane({
        id: `file:${filePath}`,
        kind: 'file',
        path: filePath,
        title: filePath.split('/').pop() ?? filePath,
      });
    },
    [files, openTabInPane]
  );

  const closeTab = useCallback(
    (pane: 'primary' | 'secondary', tabId: string) => {
      if (pane === 'primary') {
        setPrimaryTabs((prev) => {
          const next = prev.filter((t) => t.id !== tabId);
          if (primaryActiveTabId === tabId) {
            setPrimaryActiveTabId(next.length > 0 ? next[next.length - 1].id : null);
          }
          return next;
        });
      } else {
        setSecondaryTabs((prev) => {
          const next = prev.filter((t) => t.id !== tabId);
          if (secondaryActiveTabId === tabId) {
            setSecondaryActiveTabId(next.length > 0 ? next[next.length - 1].id : null);
          }
          if (next.length === 0) {
            setIsSplitEditor(false);
            setFocusedPane('primary');
          }
          return next;
        });
      }
    },
    [primaryActiveTabId, secondaryActiveTabId]
  );

  const handleCreateFile = useCallback(
    async (rawPath: string, initialContent = '') => {
      const cleanPath = rawPath.trim().replace(/^\/+/, '');
      if (!cleanPath) return;
      if (files[cleanPath]) {
        openFile(cleanPath);
        return;
      }
      const nextFile = {
        path: cleanPath,
        content: initialContent,
        originalContent: initialContent,
        language: detectLanguageFromPath(cleanPath),
        lastModified: Date.now(),
      };
      setFiles((prev) => ({ ...prev, [cleanPath]: nextFile }));
      if (localFolderHandle) {
        try {
          await writeLocalFile(localFolderHandle, cleanPath, initialContent);
        } catch (err) {
          appendLog(`Failed to write ${cleanPath} to disk: ${String(err)}`);
        }
      }
      openTabInPane({
        id: `file:${cleanPath}`,
        kind: 'file',
        path: cleanPath,
        title: cleanPath.split('/').pop() ?? cleanPath,
      });
      appendLog(`Created file ${cleanPath}`);
    },
    [files, localFolderHandle, openFile, openTabInPane, appendLog]
  );

  const handleCreateFolder = useCallback(
    async (rawFolderPath: string) => {
      const cleanFolder = rawFolderPath.trim().replace(/^\/+|\/+$/g, '');
      if (!cleanFolder) return;
      const parts = cleanFolder.split('/').filter(Boolean);
      const ancestors: string[] = [];
      for (let i = 1; i <= parts.length; i++) {
        ancestors.push(parts.slice(0, i).join('/'));
      }
      setFolders((prev) => Array.from(new Set([...prev, ...ancestors])).sort());
      setShowLeftSidebar(true);
      setLeftSidebarView('explorer');
      if (localFolderHandle) {
        try {
          let current = localFolderHandle.dirHandle;
          for (const seg of parts) {
            current = await current.getDirectoryHandle(seg, { create: true });
          }
        } catch (err) {
          appendLog(`Failed to create folder ${cleanFolder} on disk: ${String(err)}`);
        }
      }
      showToast(`Created folder ${cleanFolder}/`);
      appendLog(`Created folder ${cleanFolder}/`);
    },
    [localFolderHandle, showToast, appendLog]
  );

  const handleDeleteFile = useCallback(
    async (filePath: string) => {
      setFiles((prev) => {
        const next = { ...prev };
        delete next[filePath];
        return next;
      });
      setPrimaryTabs((prev) => prev.filter((t) => t.path !== filePath));
      setSecondaryTabs((prev) => prev.filter((t) => t.path !== filePath));
      if (localFolderHandle) {
        try {
          await deleteLocalFile(localFolderHandle, filePath);
        } catch (err) {
          appendLog(`Failed to delete ${filePath} on disk: ${String(err)}`);
        }
      }
      appendLog(`Deleted file ${filePath}`);
    },
    [localFolderHandle, appendLog]
  );

  const handleRenameFile = useCallback(
    (oldPath: string, newPath: string) => {
      const existing = files[oldPath];
      if (!existing || files[newPath]) return;
      setFiles((prev) => {
        const next = { ...prev };
        delete next[oldPath];
        next[newPath] = {
          ...existing,
          path: newPath,
          language: detectLanguageFromPath(newPath),
          lastModified: Date.now(),
        };
        return next;
      });
      const updateTabList = (tabs: EditorTab[]) =>
        tabs.map((t) =>
          t.id === `file:${oldPath}`
            ? {
                ...t,
                id: `file:${newPath}`,
                path: newPath,
                title: newPath.split('/').pop() ?? newPath,
              }
            : t
        );
      setPrimaryTabs(updateTabList);
      setSecondaryTabs(updateTabList);
      if (primaryActiveTabId === `file:${oldPath}`) setPrimaryActiveTabId(`file:${newPath}`);
      if (secondaryActiveTabId === `file:${oldPath}`) setSecondaryActiveTabId(`file:${newPath}`);
      appendLog(`Renamed ${oldPath} → ${newPath}`);
    },
    [files, primaryActiveTabId, secondaryActiveTabId, appendLog]
  );

  const handleSaveFile = useCallback(
    async (filePath: string) => {
      const target = files[filePath];
      if (!target) return;

      if (localFolderHandle) {
        try {
          await writeLocalFile(localFolderHandle, filePath, target.content);
          setFiles((prev) => ({
            ...prev,
            [filePath]: {
              ...prev[filePath],
              originalContent: target.content,
              lastModified: Date.now(),
            },
          }));
          showToast(`Saved ${filePath} to disk`);
          appendLog(`Saved ${filePath} to local disk`);
        } catch (err) {
          showToast(`Disk write failed for ${filePath}`);
          appendLog(`Disk save error (${filePath}): ${String(err)}`);
        }
      } else {
        setFiles((prev) => ({
          ...prev,
          [filePath]: {
            ...prev[filePath],
            originalContent: target.content,
            lastModified: Date.now(),
          },
        }));
        showToast(`Saved ${filePath}`);
        appendLog(`Saved ${filePath}`);
      }
    },
    [files, localFolderHandle, showToast, appendLog]
  );

  const syncPreviewFiles = useCallback(
    async (
      payloadFiles: Record<string, string>,
      signal?: AbortSignal
    ): Promise<PreviewSessionInfo | null> => {
      const res = await hceFetch('/api/preview/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          previewId: previewSessionRef.current?.previewId,
          replace: true,
          files: payloadFiles,
        }),
        signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        previewId?: string;
        previewToken?: string;
      };
      if (data.previewId && data.previewToken) {
        const nextSession: PreviewSessionInfo = {
          previewId: data.previewId,
          previewToken: data.previewToken,
        };
        setPreviewSession(nextSession);
        return nextSession;
      }
      return null;
    },
    []
  );

  const handleOpenBrowserPreview = useCallback(() => {
    setLiveServerActive(true);
    const browserTab: EditorTab = {
      id: 'browser:preview',
      kind: 'browser',
      path: 'preview',
      title: 'Live Preview',
    };
    openTabInPane(browserTab);
    const payloadFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(files)) {
      payloadFiles[k] = v.content;
    }
    void syncPreviewFiles(payloadFiles).catch(() => {});
    showToast('Live Server active · Port 5500');
  }, [files, openTabInPane, showToast, syncPreviewFiles]);

  const handleOpenLiveServer = useCallback(
    async (filePath: string) => {
      setLiveServerActive(true);
      const payloadFiles: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) {
        payloadFiles[k] = v.content;
      }
      let synced: PreviewSessionInfo | null = previewSessionRef.current;
      try {
        synced = (await syncPreviewFiles(payloadFiles)) || synced;
      } catch {
        // fallback cleanly to internal preview tab
      }
      const encodedPath = filePath
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');
      const liveUrl = synced
        ? `${window.location.origin}/api/preview/s/${encodeURIComponent(synced.previewId)}/${encodedPath}?pt=${encodeURIComponent(synced.previewToken)}`
        : `${window.location.origin}/api/preview/${encodedPath}`;
      const newWindow = window.open(liveUrl, '_blank', 'noopener,noreferrer');
      if (!newWindow) {
        const browserTab: EditorTab = {
          id: `browser:${filePath}`,
          kind: 'browser',
          path: filePath,
          title: `Live: ${filePath.split('/').pop()}`,
        };
        openTabInPane(browserTab);
      }
      showToast(`Live Server: http://127.0.0.1:5500/${encodedPath}`);
      appendLog(`Started Live Server for ${filePath} -> ${liveUrl}`);
    },
    [files, openTabInPane, showToast, appendLog, syncPreviewFiles]
  );

  // Live Server auto-sync (skip empty workspaces and abort cleanly on unmount/update)
  useEffect(() => {
    if (Object.keys(files).length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const payloadFiles: Record<string, string> = {};
      for (const [k, v] of Object.entries(files)) {
        payloadFiles[k] = v.content;
      }
      void syncPreviewFiles(payloadFiles, controller.signal).catch(() => {});
    }, 1200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [files, syncPreviewFiles]);

  const filesRef = useRef(files);
  filesRef.current = files;
  const foldersRef = useRef(folders);
  foldersRef.current = folders;
  const workspaceNameRef = useRef(workspaceName);
  workspaceNameRef.current = workspaceName;
  const localFolderHandleRef = useRef(localFolderHandle);
  localFolderHandleRef.current = localFolderHandle;
  const agentMessagesRef = useRef(agentMessages);
  agentMessagesRef.current = agentMessages;

  useEffect(() => {
    if (settings.autoSave === 'off') return;
    if (settings.autoSave === 'afterDelay') {
      const timer = setTimeout(() => {
        for (const [p, f] of Object.entries(filesRef.current)) {
          if (f.content !== f.originalContent) {
            void handleSaveFile(p);
          }
        }
      }, 1200);
      return () => clearTimeout(timer);
    }
  }, [files, settings.autoSave, handleSaveFile]);

  useEffect(() => {
    if (settings.autoSave !== 'onFocusChange') return;
    const onWindowBlur = () => {
      for (const [p, f] of Object.entries(filesRef.current)) {
        if (f.content !== f.originalContent) {
          void handleSaveFile(p);
        }
      }
    };
    window.addEventListener('blur', onWindowBlur);
    return () => window.removeEventListener('blur', onWindowBlur);
  }, [settings.autoSave, handleSaveFile]);

  const handleFormatFile = useCallback(
    (filePath: string) => {
      const target = files[filePath];
      if (!target) return;
      const formatted = formatCodeContent(target.content, target.language, settings.tabSize);
      setFiles((prev) => ({
        ...prev,
        [filePath]: {
          ...prev[filePath],
          content: formatted,
          lastModified: Date.now(),
        },
      }));
      showToast(`Formatted ${filePath.split('/').pop()}`);
      appendLog(`Formatted ${filePath}`);
    },
    [files, settings.tabSize, showToast, appendLog]
  );

  const handleOpenLocalFolder = useCallback(async () => {
    if (supportsFileSystemAccess()) {
      try {
        const res = await openLocalDirectory();
        if (Object.keys(res.files).length === 0) {
          showToast('Selected folder contained no supported text files.');
          return;
        }
        setWorkspaceName(res.workspaceName);
        setFiles(res.files);
        setFolders(res.folders);
        setGitRemote(null);
        setGitSessionToken('');
        setLocalFolderHandle(res.handle);
        const firstPath = Object.keys(res.files).sort()[0];
        setPrimaryTabs(
          firstPath
            ? [{ id: `file:${firstPath}`, kind: 'file', path: firstPath, title: firstPath.split('/').pop() ?? firstPath }]
            : []
        );
        setPrimaryActiveTabId(firstPath ? `file:${firstPath}` : null);
        setSecondaryTabs([]);
        setIsSplitEditor(false);
        showToast(`Opened local folder: ${res.workspaceName}`);
        appendLog(`Mounted local folder "${res.workspaceName}" (${Object.keys(res.files).length} files)`);
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return;
        // Fall through to webkitdirectory picker if blocked by iframe permissions
      }
    }
    folderFallbackInputRef.current?.click();
  }, [showToast, appendLog]);

  const handleFallbackFolderSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    const loadedFiles: typeof files = {};
    const loadedFolders = new Set<string>();
    let rootName = 'Local-Folder';

    const list = Array.from(fileList).slice(0, 200);
    for (const f of list) {
      const rel = (f.webkitRelativePath || f.name).replace(/^\/+/, '');
      const parts = rel.split('/');
      if (parts.length > 1) {
        rootName = parts[0];
      }
      const cleanPath = parts.length > 1 ? parts.slice(1).join('/') : rel;
      if (
        cleanPath.includes('node_modules/') ||
        cleanPath.includes('.git/') ||
        f.size > 1_500_000
      ) {
        continue;
      }
      const text = await f.text();
      loadedFiles[cleanPath] = {
        path: cleanPath,
        content: text,
        originalContent: text,
        language: detectLanguageFromPath(cleanPath),
        lastModified: f.lastModified || Date.now(),
      };
      const segs = cleanPath.split('/');
      for (let i = 1; i < segs.length; i++) {
        loadedFolders.add(segs.slice(0, i).join('/'));
      }
    }

    if (Object.keys(loadedFiles).length > 0) {
      setWorkspaceName(rootName);
      setFiles(loadedFiles);
      setFolders(Array.from(loadedFolders));
      setGitRemote(null);
      setGitSessionToken('');
      setLocalFolderHandle(null);
      const firstPath = Object.keys(loadedFiles).sort()[0];
      setPrimaryTabs([
        { id: `file:${firstPath}`, kind: 'file', path: firstPath, title: firstPath.split('/').pop() ?? firstPath },
      ]);
      setPrimaryActiveTabId(`file:${firstPath}`);
      showToast(`Imported folder: ${rootName}`);
      appendLog(`Imported local folder "${rootName}" (${Object.keys(loadedFiles).length} files)`);
    }
    e.target.value = '';
  };

  const handleOpenSettings = useCallback(() => {
    openTabInPane({
      id: 'settings:preferences',
      kind: 'settings',
      path: 'settings',
      title: 'Settings',
    });
  }, [openTabInPane]);

  const handleCloseFolder = useCallback(() => {
    setWorkspaceName('');
    setFiles({});
    setFolders([]);
    setGitRemote(null);
    setGitSessionToken('');
    setLocalFolderHandle(null);
    setPrimaryTabs([WELCOME_TAB]);
    setPrimaryActiveTabId(WELCOME_TAB.id);
    setSecondaryTabs([]);
    setSecondaryActiveTabId(null);
    setIsSplitEditor(false);
    setFocusedPane('primary');
    setCommits([]);
    try {
      localStorage.removeItem(WORKSPACE_STORAGE_KEY);
    } catch {
      // ignore
    }
    showToast('Closed workspace folder');
    appendLog('Closed workspace folder and returned to Welcome page');
  }, [showToast, appendLog]);

  const handleShowWelcome = useCallback(() => {
    openTabInPane(WELCOME_TAB, 'primary');
    setFocusedPane('primary');
  }, [openTabInPane]);

  const applyClonedWorkspace = useCallback(
    (
      data: {
        workspaceName?: string;
        repoUrl?: string;
        branch?: string;
        headCommit?: string;
        headMessage?: string;
        recentCommits?: Array<{ hash: string; message: string; timestamp: number }>;
        files?: Record<string, WorkspaceFile>;
        folders?: string[];
        skippedCount?: number;
      },
      diskHandle: LocalFolderHandle | null = null
    ) => {
      const clonedFiles = (data.files ?? {}) as Record<string, WorkspaceFile>;
      const clonedFolders = Array.isArray(data.folders) ? (data.folders as string[]) : [];
      const clonedName =
        typeof data.workspaceName === 'string' && data.workspaceName
          ? data.workspaceName
          : 'cloned-repo';
      const fileKeys = Object.keys(clonedFiles).sort();
      const firstPath =
        fileKeys.find((p) => p.toLowerCase() === 'readme.md') ?? fileKeys[0] ?? null;

      const remoteSnapshots: CommitSnapshot[] = Array.isArray(data.recentCommits)
        ? data.recentCommits.map((c, idx) => ({
            id: `remote-${c.hash || idx}-${c.timestamp}`,
            message: c.message || 'Commit',
            timestamp: c.timestamp || Date.now(),
            filesCount: fileKeys.length,
            pushed: true,
            commitHash: c.hash,
          }))
        : [];

      setWorkspaceName(clonedName);
      setFiles(clonedFiles);
      setFolders(clonedFolders);
      setLocalFolderHandle(diskHandle);
      setCommits(remoteSnapshots);
      setStagedPaths([]);
      setGitRemote(
        data.repoUrl
          ? {
              repoUrl: data.repoUrl,
              branch: data.branch || 'main',
              headCommit: data.headCommit,
              headMessage: data.headMessage,
            }
          : null
      );
      setPrimaryTabs(
        firstPath
          ? [
              {
                id: `file:${firstPath}`,
                kind: 'file',
                path: firstPath,
                title: firstPath.split('/').pop() ?? firstPath,
              },
            ]
          : [WELCOME_TAB]
      );
      setPrimaryActiveTabId(firstPath ? `file:${firstPath}` : WELCOME_TAB.id);
      setSecondaryTabs([]);
      setSecondaryActiveTabId(null);
      setIsSplitEditor(false);
      setFocusedPane('primary');
      return { clonedName, fileCount: fileKeys.length };
    },
    []
  );

  const handleCloneGitHubRepo = useCallback(
    async (
      repoUrl: string,
      branch?: string,
      token?: string,
      destination: CloneDestination = 'workspace'
    ) => {
      setCloneRepoError(null);
      let parentDirHandle: FileSystemDirectoryHandle | null = null;
      let diskFallbackReason: string | null = null;

      if (destination === 'disk' && supportsFileSystemAccess()) {
        try {
          // Prompt immediately inside the click gesture so browser allows directory picker
          parentDirHandle = await pickParentDirectoryHandle();
        } catch (err) {
          if ((err as Error)?.name === 'AbortError') {
            return;
          }
          diskFallbackReason =
            'Browser blocked direct disk picker in embedded mode; cloned to HCE workspace instead.';
        }
      }

      setIsCloningRepo(true);
      try {
        const res = await hceFetch('/api/git/clone', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repoUrl, branch, token: token || undefined }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Clone failed (${res.status})`);
        }
        if (token) {
          setGitSessionToken(token);
        }

        let diskHandle: LocalFolderHandle | null = null;
        if (parentDirHandle) {
          try {
            diskHandle = await materializeClonedRepoInDirectory(
              parentDirHandle,
              typeof data.workspaceName === 'string' && data.workspaceName
                ? data.workspaceName
                : 'cloned-repo',
              (data.files ?? {}) as Record<string, WorkspaceFile>,
              Array.isArray(data.folders) ? (data.folders as string[]) : []
            );
          } catch (writeErr) {
            diskFallbackReason =
              writeErr instanceof Error
                ? `Could not write to local folder (${writeErr.message}); opened in HCE workspace.`
                : 'Could not write to local folder; opened in HCE workspace.';
          }
        }

        const { clonedName, fileCount } = applyClonedWorkspace(data, diskHandle);
        setIsCloneModalOpen(false);
        const skippedNote =
          typeof data.skippedCount === 'number' && data.skippedCount > 0
            ? ` (${data.skippedCount} binary/large skipped)`
            : '';
        if (diskHandle) {
          showToast(`Cloned ${clonedName} to local folder (${fileCount} files)`);
          appendLog(
            `Cloned GitHub repo ${data.repoUrl} (${data.branch}) to local folder "${diskHandle.name}/" — ${fileCount} files${skippedNote}`
          );
        } else if (diskFallbackReason) {
          showToast(`Cloned ${clonedName} (${fileCount} files) · ${diskFallbackReason}`);
          appendLog(
            `Cloned GitHub repo ${data.repoUrl} (${data.branch}) — ${fileCount} files${skippedNote}. ${diskFallbackReason}`
          );
        } else {
          showToast(`Cloned ${clonedName} (${fileCount} files)`);
          appendLog(
            `Cloned GitHub repo ${data.repoUrl} (${data.branch}) — ${fileCount} files${skippedNote}`
          );
        }
      } catch (err) {
        setCloneRepoError(err instanceof Error ? err.message : 'Unable to clone GitHub repository.');
      } finally {
        setIsCloningRepo(false);
      }
    },
    [applyClonedWorkspace, showToast, appendLog]
  );

  const handlePullGitHubRepo = useCallback(async () => {
    if (!gitRemote?.repoUrl || isPullingRepo) return;
    setIsPullingRepo(true);
    try {
      const res = await hceFetch('/api/git/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repoUrl: gitRemote.repoUrl,
          branch: gitRemote.branch,
          token: gitSessionToken || undefined,
          files,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Pull failed (${res.status})`);
      }

      const updatedFiles = Array.isArray(data.updatedFiles)
        ? (data.updatedFiles as WorkspaceFile[])
        : [];
      const deletedPaths = Array.isArray(data.deletedPaths) ? (data.deletedPaths as string[]) : [];
      const createdFolders = Array.isArray(data.createdFolders)
        ? (data.createdFolders as string[])
        : [];
      const skippedConflicts = Array.isArray(data.skippedConflicts)
        ? (data.skippedConflicts as string[])
        : [];

      if (updatedFiles.length > 0 || deletedPaths.length > 0) {
        setFiles((prev) => {
          const next = { ...prev };
          for (const d of deletedPaths) {
            delete next[d];
          }
          for (const f of updatedFiles) {
            next[f.path] = f;
          }
          return next;
        });
        if (deletedPaths.length > 0) {
          setPrimaryTabs((prev) => prev.filter((t) => !deletedPaths.includes(t.path)));
          setSecondaryTabs((prev) => prev.filter((t) => !deletedPaths.includes(t.path)));
        }
        if (localFolderHandle) {
          for (const f of updatedFiles) {
            void writeLocalFile(localFolderHandle, f.path, f.content);
          }
          for (const d of deletedPaths) {
            void deleteLocalFile(localFolderHandle, d);
          }
        }
      }

      if (createdFolders.length > 0) {
        setFolders((prev) => {
          const set = new Set(prev);
          for (const folder of createdFolders) set.add(folder);
          return Array.from(set).sort();
        });
      }

      setGitRemote((prev) =>
        prev
          ? {
              repoUrl: data.repoUrl || prev.repoUrl,
              branch: data.branch || prev.branch,
              headCommit: data.headCommit || prev.headCommit,
              headMessage: data.headMessage || prev.headMessage,
            }
          : prev
      );

      if (updatedFiles.length === 0 && deletedPaths.length === 0) {
        const conflictNote =
          skippedConflicts.length > 0
            ? ` (${skippedConflicts.length} locally edited file(s) kept)`
            : '';
        showToast(`Already up to date (${data.branch || gitRemote.branch})${conflictNote}`);
        appendLog(
          `Git Pull ${gitRemote.repoUrl} (${data.branch || gitRemote.branch}): Already up to date${conflictNote}`
        );
      } else {
        const conflictNote =
          skippedConflicts.length > 0
            ? `, ${skippedConflicts.length} local edit(s) kept`
            : '';
        showToast(
          `Pulled ${updatedFiles.length} updated, ${deletedPaths.length} removed${conflictNote}`
        );
        appendLog(
          `Git Pull ${gitRemote.repoUrl} (${data.branch || gitRemote.branch}): ${updatedFiles.length} updated, ${deletedPaths.length} deleted${conflictNote}`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to pull from GitHub.';
      showToast(msg);
      appendLog(`Git Pull failed: ${msg}`);
    } finally {
      setIsPullingRepo(false);
    }
  }, [gitRemote, isPullingRepo, gitSessionToken, files, localFolderHandle, showToast, appendLog]);

  const handleSignInGitAccount = useCallback(
    (account: GitAccount) => {
      setGitAccount(account);
      setGitSessionToken(account.token);
      showToast(`Signed in to GitHub as @${account.login}`);
      appendLog(`Signed in to GitHub account @${account.login}`);
    },
    [showToast, appendLog]
  );

  const handleSignOutGitAccount = useCallback(() => {
    setGitAccount(null);
    setGitSessionToken('');
    showToast('Signed out of GitHub');
    appendLog('Signed out of GitHub account');
  }, [showToast, appendLog]);

  const handleStageFile = useCallback((filePath: string) => {
    setStagedPaths((prev) => (prev.includes(filePath) ? prev : [...prev, filePath]));
  }, []);

  const handleUnstageFile = useCallback((filePath: string) => {
    setStagedPaths((prev) => prev.filter((p) => p !== filePath));
  }, []);

  const handleStageAll = useCallback(() => {
    const modified = Object.values(files)
      .filter((f) => f.content !== f.originalContent)
      .map((f) => f.path);
    setStagedPaths(modified);
  }, [files]);

  const handleUnstageAll = useCallback(() => {
    setStagedPaths([]);
  }, []);

  const handleCommitChanges = useCallback(
    (message: string) => {
      const modified = Object.values(files).filter((f) => f.content !== f.originalContent);
      if (modified.length === 0) return;
      const targetSet =
        stagedPaths.length > 0
          ? new Set(stagedPaths.filter((p) => files[p] && files[p].content !== files[p].originalContent))
          : new Set(modified.map((f) => f.path));
      if (targetSet.size === 0) return;

      setFiles((prev) => {
        const next = { ...prev };
        for (const p of targetSet) {
          if (next[p]) {
            next[p] = { ...next[p], originalContent: next[p].content };
          }
        }
        return next;
      });
      setStagedPaths((prev) => prev.filter((p) => !targetSet.has(p)));
      setCommits((prev) => [
        {
          id: `snap-${Date.now()}`,
          message,
          timestamp: Date.now(),
          filesCount: targetSet.size,
          pushed: false,
        },
        ...prev,
      ]);
      showToast(`Committed ${targetSet.size} file(s): ${message}`);
      appendLog(`Committed "${message}" (${targetSet.size} file(s))`);
    },
    [files, stagedPaths, showToast, appendLog]
  );

  const handlePushToGitHub = useCallback(
    async (commitMessage?: string, overrideRepoUrl?: string, overrideBranch?: string) => {
      if (isPushingRepo) return;
      const activeToken = gitAccount?.token || gitSessionToken;
      if (!activeToken) {
        setIsAccountsModalOpen(true);
        return;
      }
      const targetRepo = overrideRepoUrl?.trim() || gitRemote?.repoUrl;
      if (!targetRepo) {
        showToast('Enter a target GitHub repository URL to push');
        return;
      }
      const targetBranch = overrideBranch?.trim() || gitRemote?.branch || 'main';
      setIsPushingRepo(true);
      try {
        const res = await hceFetch('/api/git/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            repoUrl: targetRepo,
            branch: targetBranch,
            token: activeToken,
            commitMessage: commitMessage || commits[0]?.message || 'Update from Hafiz Code Editor',
            authorName: gitAccount?.name || gitAccount?.login,
            authorEmail: gitAccount?.email || undefined,
            files,
          }),
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Push failed (${res.status})`);
        }

        setGitRemote({
          repoUrl: data.repoUrl || targetRepo,
          branch: data.branch || targetBranch,
          headCommit: data.headCommit,
          headMessage: data.headMessage,
        });
        setFiles((prev) => {
          const next = { ...prev };
          for (const k of Object.keys(next)) {
            next[k] = { ...next[k], originalContent: next[k].content };
          }
          return next;
        });
        setStagedPaths([]);
        setCommits((prev) => {
          const marked = prev.map((c) => ({ ...c, pushed: true }));
          if (!data.nothingToCommit) {
            return [
              {
                id: `push-${Date.now()}`,
                message: data.headMessage || commitMessage || 'Push to GitHub',
                timestamp: Date.now(),
                filesCount: typeof data.filesPushed === 'number' ? data.filesPushed : Object.keys(files).length,
                pushed: true,
                commitHash: data.headCommit,
              },
              ...marked,
            ];
          }
          return marked;
        });

        if (data.nothingToCommit) {
          showToast(`Everything up-to-date on ${data.branch || targetBranch}`);
          appendLog(`Git Push ${data.repoUrl} (${data.branch}): Everything up-to-date`);
        } else {
          showToast(`Pushed ${data.headCommit || ''} to ${data.branch || targetBranch}`);
          appendLog(`Git Push ${data.repoUrl} (${data.branch}) -> ${data.headCommit || 'HEAD'}`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unable to push to GitHub.';
        showToast(msg);
        appendLog(`Git Push failed: ${msg}`);
      } finally {
        setIsPushingRepo(false);
      }
    },
    [isPushingRepo, gitAccount, gitSessionToken, gitRemote, commits, files, showToast, appendLog]
  );

  const handleStopWorkspaceCommand = useCallback(
    async (sessionId: string) => {
      try {
        await hceFetch('/api/terminal/kill', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId }),
        });
      } catch {
        // ignore stop request errors if process already ended
      }
    },
    []
  );

  const handleTerminalWorkspaceDelta = useCallback(
    (delta: WorkspaceTerminalDelta) => {
      if (delta.updatedFiles.length > 0 || delta.deletedPaths.length > 0) {
        setFiles((prev) => {
          const next = { ...prev };
          for (const d of delta.deletedPaths) {
            delete next[d];
          }
          for (const f of delta.updatedFiles) {
            next[f.path] = f;
          }
          return next;
        });
        const activeLocal = localFolderHandleRef.current;
        if (activeLocal) {
          for (const f of delta.updatedFiles) {
            void writeLocalFile(activeLocal, f.path, f.content);
          }
          for (const d of delta.deletedPaths) {
            void deleteLocalFile(activeLocal, d);
          }
        }
      }
      if (delta.createdFolders.length > 0) {
        setFolders((prev) => {
          const set = new Set(prev);
          for (const folder of delta.createdFolders) set.add(folder);
          return Array.from(set).sort();
        });
      }
    },
    []
  );

  const handleDetectedTerminalPort = useCallback((port: number, label: string) => {
    if (port === 3000 || port === 5500) return;
    setCustomForwardedPorts((prev) => {
      if (prev.some((p) => p.port === port)) return prev;
      const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
      return [...prev, createForwardedPortEntry(port, origin, label, 'Terminal Process')];
    });
  }, []);

  const handleExecuteWorkspaceCommand = useCallback(
    async (
      sessionId: string,
      command: string,
      cwd: string,
      callbacks?: TerminalExecStreamCallbacks,
      overrideState?: {
        files?: Record<string, WorkspaceFile>;
        folders?: string[];
        workspaceName?: string;
      }
    ): Promise<WorkspaceTerminalExecResult> => {
      const activeToken = gitAccount?.token || gitSessionToken;
      const useStream = Boolean(callbacks?.onStdoutChunk || callbacks?.onStderrChunk);
      const effectiveFiles = overrideState?.files ?? filesRef.current;
      const effectiveFolders = overrideState?.folders ?? foldersRef.current;
      const effectiveWorkspaceName = overrideState?.workspaceName ?? (workspaceNameRef.current || 'workspace');
      const res = await hceFetch('/api/terminal/exec', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId,
          workspaceName: effectiveWorkspaceName,
          command,
          cwd,
          files: effectiveFiles,
          folders: effectiveFolders,
          stream: useStream,
          gitContext: {
            repoUrl: gitRemote?.repoUrl || '',
            branch: gitRemote?.branch,
            token: activeToken || undefined,
            authorName: gitAccount?.name || gitAccount?.login,
            authorEmail: gitAccount?.email || undefined,
            stagedPaths,
            commits: commits.slice(0, 20).map((c) => ({
              message: c.message,
              timestamp: c.timestamp,
              commitHash: c.commitHash,
            })),
          },
        }),
      });

      const contentType = res.headers.get('content-type') || '';
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let data: any = null;

      if (contentType.includes('application/x-ndjson') && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let streamError: string | null = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) {
            const trimmedLine = line.trim();
            if (!trimmedLine) continue;
            try {
              const ev = JSON.parse(trimmedLine) as {
                type?: string;
                data?: string;
                error?: string;
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                result?: any;
              };
              if (ev.type === 'stdout' && typeof ev.data === 'string') {
                callbacks?.onStdoutChunk?.(ev.data);
              } else if (ev.type === 'stderr' && typeof ev.data === 'string') {
                callbacks?.onStderrChunk?.(ev.data);
              } else if (ev.type === 'done' && ev.result) {
                data = ev.result;
              } else if (ev.type === 'error') {
                streamError = ev.error || 'Terminal execution error.';
              }
            } catch {
              // ignore malformed stream line
            }
          }
        }
        if (buffer.trim()) {
          try {
            const ev = JSON.parse(buffer.trim()) as {
              type?: string;
              error?: string;
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              result?: any;
            };
            if (ev.type === 'done' && ev.result) {
              data = ev.result;
            } else if (ev.type === 'error') {
              streamError = ev.error || 'Terminal execution error.';
            }
          } catch {
            // ignore trailing fragment
          }
        }
        if (streamError && !data) {
          throw new Error(streamError);
        }
        if (!data) {
          throw new Error('Terminal stream ended without result.');
        }
      } else {
        data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || `Command failed (${res.status})`);
        }
      }

      if (data.clonedWorkspace && typeof data.clonedWorkspace === 'object') {
        const { clonedName, fileCount } = applyClonedWorkspace(data.clonedWorkspace);
        showToast(`Cloned ${clonedName} (${fileCount} files)`);
        appendLog(`Terminal cloned ${data.clonedWorkspace.repoUrl} (${fileCount} files)`);
      }

      if (data.gitStatusUpdate && typeof data.gitStatusUpdate === 'object') {
        setGitRemote({
          repoUrl: data.gitStatusUpdate.repoUrl,
          branch: data.gitStatusUpdate.branch,
          headCommit: data.gitStatusUpdate.headCommit,
          headMessage: data.gitStatusUpdate.headMessage,
        });
      }

      if (data.gitStageUpdate && Array.isArray(data.gitStageUpdate.stagedPaths)) {
        setStagedPaths(data.gitStageUpdate.stagedPaths as string[]);
      }

      if (data.gitCommitCreated && typeof data.gitCommitCreated === 'object') {
        const committedList: string[] = Array.isArray(data.gitCommitCreated.committedPaths)
          ? (data.gitCommitCreated.committedPaths as string[])
          : [];
        const committedSet = new Set(committedList);
        setFiles((prev) => {
          const next = { ...prev };
          for (const p of committedList) {
            if (next[p]) {
              next[p] = { ...next[p], originalContent: next[p].content };
            }
          }
          return next;
        });
        setStagedPaths((prev) => prev.filter((p) => !committedSet.has(p)));
        setCommits((prev) => {
          const updatedPrev = data.gitCommitCreated.pushed
            ? prev.map((c) => ({ ...c, pushed: true }))
            : prev;
          return [
            {
              id: `term-commit-${Date.now()}`,
              message: String(data.gitCommitCreated.message || 'Commit'),
              timestamp: Date.now(),
              filesCount: committedList.length,
              pushed: Boolean(data.gitCommitCreated.pushed),
              commitHash:
                typeof data.gitCommitCreated.commitHash === 'string'
                  ? data.gitCommitCreated.commitHash
                  : undefined,
            },
            ...updatedPrev,
          ];
        });
      }

      const updatedFiles = Array.isArray(data.updatedFiles)
        ? (data.updatedFiles as WorkspaceFile[])
        : [];
      const deletedPaths = Array.isArray(data.deletedPaths) ? (data.deletedPaths as string[]) : [];
      const createdFolders = Array.isArray(data.createdFolders)
        ? (data.createdFolders as string[])
        : [];

      handleTerminalWorkspaceDelta({ updatedFiles, deletedPaths, createdFolders });

      appendLog(`Terminal [${effectiveWorkspaceName}]: $ ${command} (exit ${data.exitCode ?? 0})`);

      return {
        stdout: typeof data.stdout === 'string' ? data.stdout : '',
        stderr: typeof data.stderr === 'string' ? data.stderr : '',
        exitCode: typeof data.exitCode === 'number' ? data.exitCode : 0,
        newCwd: typeof data.newCwd === 'string' ? data.newCwd : undefined,
        clear: Boolean(data.clear),
        killed: Boolean(data.killed),
      };
    },
    [
      gitRemote,
      gitAccount,
      gitSessionToken,
      stagedPaths,
      commits,
      localFolderHandle,
      applyClonedWorkspace,
      showToast,
      appendLog,
    ]
  );

  const handleRunFile = useCallback(
    async (filePath: string, customCommand?: string) => {
      const targetFile = files[filePath];
      if (!targetFile) return;

      // Auto-save dirty file before running
      if (targetFile.content !== targetFile.originalContent) {
        await handleSaveFile(filePath);
      }

      const cmdToRun = resolveRunCommand(
        filePath,
        targetFile.language,
        customCommand ?? customRunCommands[filePath]
      );
      if (!cmdToRun) {
        showToast(`No default run configuration for ${filePath}`);
        return;
      }

      setShowBottomPanel(true);
      setBottomPanelTab('terminal');
      setQueuedTerminalCmd({
        nonce: Date.now(),
        command: cmdToRun,
        cwd: '',
      });
    },
    [files, customRunCommands, handleSaveFile, showToast]
  );

  const handleReplaceAllInWorkspace = useCallback(
    (
      query: string,
      replacement: string,
      options: { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean }
    ): number => {
      if (!query) return 0;
      let flags = options.caseSensitive ? 'g' : 'gi';
      let sourcePattern = options.useRegex
        ? query
        : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (options.wholeWord) {
        sourcePattern = `\\b(?:${sourcePattern})\\b`;
      }
      let re: RegExp;
      try {
        re = new RegExp(sourcePattern, flags);
      } catch {
        return 0;
      }

      let totalReplaced = 0;
      setFiles((prev) => {
        const next = { ...prev };
        for (const [p, file] of Object.entries(prev)) {
          const matches = file.content.match(re);
          if (matches && matches.length > 0) {
            totalReplaced += matches.length;
            next[p] = {
              ...file,
              content: file.content.replace(re, replacement),
              lastModified: Date.now(),
            };
          }
        }
        return next;
      });
      if (totalReplaced > 0) {
        showToast(`Replaced ${totalReplaced} occurrence${totalReplaced === 1 ? '' : 's'}`);
        appendLog(`Workspace Replace All "${query}" → "${replacement}" (${totalReplaced} matches)`);
      }
      return totalReplaced;
    },
    [showToast, appendLog]
  );

  const handleTriggerFindAndReplace = useCallback(() => {
    if (activeFilePath) {
      setEditorSearchTriggerNonce((n) => n + 1);
    } else {
      setShowLeftSidebar(true);
      setLeftSidebarView('search');
      setSidebarShowReplace(true);
      setSidebarSearchFocusNonce((n) => n + 1);
    }
  }, [activeFilePath]);

  const handleToggleSplitEditor = useCallback(() => {
    if (isSplitEditor) {
      setIsSplitEditor(false);
      setFocusedPane('primary');
    } else {
      setIsSplitEditor(true);
      if (secondaryTabs.length === 0 && activeTab) {
        setSecondaryTabs([activeTab]);
        setSecondaryActiveTabId(activeTab.id);
      }
      setFocusedPane('secondary');
    }
  }, [isSplitEditor, secondaryTabs.length, activeTab]);

  const handleNewTerminal = useCallback(() => {
    setShowBottomPanel(true);
    setBottomPanelTab('terminal');
    setNewTerminalNonce((n) => n + 1);
  }, []);

  const applyBatchToWorkspaceState = useCallback(
    async (
      batchProposals: AgentProposal[],
      suggestedWsName?: string
    ): Promise<WorkspaceBatchApplyResult> => {
      const batch = applyWorkspaceProposalsBatch({
        currentFiles: filesRef.current,
        currentFolders: foldersRef.current,
        currentWorkspaceName: workspaceNameRef.current,
        suggestedWorkspaceName: suggestedWsName,
        proposals: batchProposals,
        detectLanguage: detectLanguageFromPath,
      });

      const prevWsName = workspaceNameRef.current;
      filesRef.current = batch.nextFiles;
      foldersRef.current = batch.nextFolders;
      workspaceNameRef.current = batch.nextWorkspaceName;

      setFiles(batch.nextFiles);
      setFolders(batch.nextFolders);
      if (batch.nextWorkspaceName !== prevWsName) {
        setWorkspaceName(batch.nextWorkspaceName);
      }

      if (Object.keys(batch.nextFiles).length === 0) {
        setPrimaryTabs([WELCOME_TAB]);
        setPrimaryActiveTabId(WELCOME_TAB.id);
        setSecondaryTabs([]);
        setSecondaryActiveTabId(null);
        setIsSplitEditor(false);
        setCommits([]);
      } else if (batch.deletedPaths.length > 0) {
        const deletedSet = new Set(batch.deletedPaths);
        setPrimaryTabs((prev) => prev.filter((t) => !deletedSet.has(t.path)));
        setSecondaryTabs((prev) => prev.filter((t) => !deletedSet.has(t.path)));
      }

      const activeDisk = localFolderHandleRef.current;
      if (activeDisk) {
        for (const delPath of batch.pathsToDeleteFromDisk) {
          try {
            await deleteLocalFile(activeDisk, delPath);
          } catch (err) {
            appendLog(`Failed deleting ${delPath} on disk: ${String(err)}`);
          }
        }
        for (const item of batch.filesToWriteToDisk) {
          try {
            await writeLocalFile(activeDisk, item.path, item.content);
          } catch (err) {
            appendLog(`Failed writing ${item.path} to disk: ${String(err)}`);
          }
        }
      }

      const candidatePaths = batch.openedPaths.filter((p) => Boolean(batch.nextFiles[p]));
      if (candidatePaths.length > 0) {
        const preferred =
          candidatePaths.find((p) =>
            /(?:^|\/)(?:readme\.md|server\.[jt]s|index\.html|main\.py|app\.[jt]sx?)$/i.test(p)
          ) ?? candidatePaths[0];
        openTabInPane({
          id: `file:${preferred}`,
          kind: 'file',
          path: preferred,
          title: preferred.split('/').pop() ?? preferred,
        });
      }

      return batch;
    },
    [appendLog, openTabInPane]
  );

  // AI Agent Chat & Autonomous Build Mode / Permission-Gated Execution + Prompt Queue
  const executeAgentTurn = useCallback(
    async (prompt: string, contextFiles: string[], attachments: AgentAttachment[] = []) => {
      const turnStartedAt = Date.now();
      agentRunningRef.current = true;
      setIsAgentLoading(true);
      setAgentStartedAt(turnStartedAt);
      setAgentLiveStatus(
        buildMode ? 'Build Mode — preparing live workspace...' : 'Preparing workspace context...'
      );
      setAgentLiveSteps([
        buildMode ? 'Build Mode — preparing live workspace...' : 'Preparing workspace context...',
      ]);
      setAgentLiveChecklist([]);
      setAgentLiveDeliverables([]);
      setAgentLiveScreenshots([]);
      setAgentLiveReport(null);
      setAgentLiveProgressUpdates([]);
      setAgentLiveExecutionEvents([]);

      const pushLiveStep = (text: string) => {
        const clean = text.trim();
        if (!clean) return;
        setAgentLiveStatus(clean);
        setAgentLiveSteps((prev) =>
          prev[prev.length - 1] === clean ? prev : [...prev.slice(-15), clean]
        );
      };

      const attachmentSummaries: AgentAttachment[] = attachments.map(
        ({ id, name, mimeType, size, kind, category }) => ({ id, name, mimeType, size, kind, category })
      );

      const userMsg: AgentMessage = {
        id: `msg-${Date.now()}`,
        role: 'user',
        content: prompt,
        timestamp: Date.now(),
        contextFiles,
        attachments: attachmentSummaries.length > 0 ? attachmentSummaries : undefined,
      };
      setAgentMessages((prev) => [...prev, userMsg]);

      try {
        const currentFiles = filesRef.current;
        const prioritySet = new Set<string>(contextFiles);
        if (activeFilePath) prioritySet.add(activeFilePath);
        const allFileList = Object.values(currentFiles).sort((a, b) => {
          const ap = prioritySet.has(a.path) ? 0 : 1;
          const bp = prioritySet.has(b.path) ? 0 : 1;
          if (ap !== bp) return ap - bp;
          return a.path.split('/').length - b.path.split('/').length;
        });

        let totalCharsBudget = 2_000_000;
        const compactFiles = allFileList.map((f) => {
          const isPriority = prioritySet.has(f.path);
          const perFileLimit = isPriority ? 45_000 : allFileList.length > 200 ? 4_000 : 25_000;
          let text = f.content;
          if (text.length > perFileLimit) {
            const linesCount = text.split('\n').length;
            text = `${text.slice(0, perFileLimit)}\n// ... truncated for agent context (${linesCount} total lines)`;
          }
          if (!isPriority && totalCharsBudget <= 0) {
            const linesCount = f.content.split('\n').length;
            text = `// [omitted from bulk payload; ${linesCount} lines]`;
          } else {
            totalCharsBudget -= text.length;
          }
          return {
            path: f.path,
            language: f.language,
            content: text,
          };
        });

        const workspacePayload = {
          name: workspaceNameRef.current,
          folders: foldersRef.current,
          files: compactFiles,
        };

        const history = agentMessagesRef.current
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-10)
          .map((m) => ({
            role: m.role as 'user' | 'assistant',
            content: m.content,
          }));

        const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const controller = new AbortController();
        activeAgentAbortRef.current = { requestId, controller };

        const response = await hceFetch('/api/agent/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestId,
            prompt,
            mode: 'agent',
            buildMode,
            reasoning: 'deep',
            activeFilePath,
            contextFiles,
            attachments: attachments.map((a) => ({
              name: a.name,
              mimeType: a.mimeType,
              kind: a.kind,
              textContent: a.textContent,
              base64Data: a.base64Data,
            })),
            history,
            workspace: workspacePayload,
            stream: true,
          }),
          signal: controller.signal,
        });

        const contentType = response.headers.get('content-type') || '';
        let finalPayload: {
          error?: string;
          reply?: string;
          modelUsed?: string;
          durationMs?: number;
          buildMode?: boolean;
          suggestedWorkspaceName?: string;
          traces?: AgentMessage['traces'];
          proposals?: AgentMessage['proposals'];
          checklist?: AgentMessage['checklist'];
          deliverables?: AgentMessage['deliverables'];
          screenshots?: AgentMessage['screenshots'];
          executionReport?: AgentMessage['executionReport'];
          progressUpdates?: AgentMessage['progressUpdates'];
          executionEvents?: AgentMessage['executionEvents'];
          changedFilesSummary?: AgentMessage['changedFilesSummary'];
        } = {};
        let streamedScreenshots: AgentScreenshotArtifact[] = [];
        let streamedReport: AgentExecutionReport | undefined;
        let streamedProgressUpdates: AgentProgressUpdate[] = [];
        let streamedExecutionEvents: AgentExecutionEvent[] = [];

        const upsertStreamScreenshot = (shot: AgentScreenshotArtifact) => {
          const idx = streamedScreenshots.findIndex((s) => s.shotId === shot.shotId);
          if (idx !== -1) {
            streamedScreenshots[idx] = shot;
          } else {
            streamedScreenshots.push(shot);
          }
          setAgentLiveScreenshots([...streamedScreenshots]);
        };

        const pushStreamProgress = (update: AgentProgressUpdate) => {
          const idx = streamedProgressUpdates.findIndex((u) => u.id === update.id);
          if (idx !== -1) {
            streamedProgressUpdates[idx] = update;
          } else {
            streamedProgressUpdates.push(update);
          }
          setAgentLiveProgressUpdates([...streamedProgressUpdates]);
          if (update.message) {
            setAgentLiveStatus(update.message);
          }
        };

        const pushStreamExecutionEvent = (event: AgentExecutionEvent) => {
          const idx = streamedExecutionEvents.findIndex((e) => e.id === event.id);
          if (idx !== -1) {
            streamedExecutionEvents[idx] = event;
          } else {
            streamedExecutionEvents.push(event);
          }
          setAgentLiveExecutionEvents([...streamedExecutionEvents]);
        };

        if (contentType.includes('application/x-ndjson') && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let receivedDone = false;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';

            for (const rawLine of lines) {
              const trimmed = rawLine.trim();
              if (!trimmed) continue;
              let ev: Record<string, unknown>;
              try {
                ev = JSON.parse(trimmed) as Record<string, unknown>;
              } catch {
                continue;
              }
              if (ev.type === 'status' && typeof ev.message === 'string') {
                pushLiveStep(ev.message);
              } else if (ev.type === 'progress' && ev.update && typeof ev.update === 'object') {
                pushStreamProgress(ev.update as AgentProgressUpdate);
              } else if (
                ev.type === 'execution_event' &&
                ev.event &&
                typeof ev.event === 'object'
              ) {
                pushStreamExecutionEvent(ev.event as AgentExecutionEvent);
              } else if (ev.type === 'checklist' && Array.isArray(ev.items)) {
                setAgentLiveChecklist(ev.items as AgentChecklistItem[]);
              } else if (ev.type === 'deliverables' && Array.isArray(ev.items)) {
                setAgentLiveDeliverables(ev.items as BuildDeliverable[]);
              } else if (ev.type === 'screenshot' && ev.screenshot && typeof ev.screenshot === 'object') {
                upsertStreamScreenshot(ev.screenshot as AgentScreenshotArtifact);
              } else if (ev.type === 'report' && ev.report && typeof ev.report === 'object') {
                streamedReport = ev.report as AgentExecutionReport;
                setAgentLiveReport(streamedReport);
              } else if (ev.type === 'trace' && ev.trace && typeof ev.trace === 'object') {
                const tr = ev.trace as { tool?: string; summary?: string };
                if (tr.tool === 'model_failover' && tr.summary) {
                  pushLiveStep(tr.summary);
                }
              } else if (ev.type === 'error' && typeof ev.error === 'string') {
                throw new Error(ev.error);
              } else if (ev.type === 'cancelled' || ev.type === 'done') {
                receivedDone = true;
                finalPayload = {
                  reply: typeof ev.reply === 'string' ? ev.reply : (ev.type === 'cancelled' ? 'Task cancelled. Completed work preserved.' : 'Done.'),
                  modelUsed: typeof ev.modelUsed === 'string' ? ev.modelUsed : undefined,
                  durationMs: typeof ev.durationMs === 'number' ? ev.durationMs : undefined,
                  buildMode: Boolean(ev.buildMode),
                  suggestedWorkspaceName:
                    typeof ev.suggestedWorkspaceName === 'string'
                      ? ev.suggestedWorkspaceName
                      : undefined,
                  traces: Array.isArray(ev.traces) ? (ev.traces as AgentMessage['traces']) : [],
                  proposals: Array.isArray(ev.proposals) ? (ev.proposals as AgentMessage['proposals']) : [],
                  checklist: Array.isArray(ev.checklist) ? (ev.checklist as AgentMessage['checklist']) : [],
                  deliverables: Array.isArray(ev.deliverables) ? (ev.deliverables as AgentMessage['deliverables']) : [],
                  screenshots: Array.isArray(ev.screenshots)
                    ? (ev.screenshots as AgentMessage['screenshots'])
                    : streamedScreenshots,
                  executionReport:
                    ev.executionReport && typeof ev.executionReport === 'object'
                      ? (ev.executionReport as AgentExecutionReport)
                      : streamedReport,
                  progressUpdates: Array.isArray(ev.progressUpdates)
                    ? (ev.progressUpdates as AgentProgressUpdate[])
                    : streamedProgressUpdates,
                  executionEvents: Array.isArray(ev.executionEvents)
                    ? (ev.executionEvents as AgentExecutionEvent[])
                    : streamedExecutionEvents,
                  changedFilesSummary: Array.isArray(ev.changedFilesSummary)
                    ? (ev.changedFilesSummary as AgentChangedFileSummary[])
                    : undefined,
                };
              }
            }
          }

          if (buffer.trim()) {
            let trailingEv: Record<string, unknown> | null = null;
            try {
              trailingEv = JSON.parse(buffer.trim()) as Record<string, unknown>;
            } catch {
              trailingEv = null;
            }
            if (trailingEv) {
              if (trailingEv.type === 'done') {
                receivedDone = true;
                finalPayload = {
                  reply: typeof trailingEv.reply === 'string' ? trailingEv.reply : 'Done.',
                  modelUsed: typeof trailingEv.modelUsed === 'string' ? trailingEv.modelUsed : undefined,
                  durationMs: typeof trailingEv.durationMs === 'number' ? trailingEv.durationMs : undefined,
                  buildMode: Boolean(trailingEv.buildMode),
                  suggestedWorkspaceName:
                    typeof trailingEv.suggestedWorkspaceName === 'string'
                      ? trailingEv.suggestedWorkspaceName
                      : undefined,
                  traces: Array.isArray(trailingEv.traces)
                    ? (trailingEv.traces as AgentMessage['traces'])
                    : [],
                  proposals: Array.isArray(trailingEv.proposals)
                    ? (trailingEv.proposals as AgentMessage['proposals'])
                    : [],
                  checklist: Array.isArray(trailingEv.checklist)
                    ? (trailingEv.checklist as AgentMessage['checklist'])
                    : [],
                  deliverables: Array.isArray(trailingEv.deliverables)
                    ? (trailingEv.deliverables as AgentMessage['deliverables'])
                    : [],
                  screenshots: Array.isArray(trailingEv.screenshots)
                    ? (trailingEv.screenshots as AgentMessage['screenshots'])
                    : streamedScreenshots,
                  executionReport:
                    trailingEv.executionReport && typeof trailingEv.executionReport === 'object'
                      ? (trailingEv.executionReport as AgentExecutionReport)
                      : streamedReport,
                  progressUpdates: Array.isArray(trailingEv.progressUpdates)
                    ? (trailingEv.progressUpdates as AgentProgressUpdate[])
                    : streamedProgressUpdates,
                  executionEvents: Array.isArray(trailingEv.executionEvents)
                    ? (trailingEv.executionEvents as AgentExecutionEvent[])
                    : streamedExecutionEvents,
                  changedFilesSummary: Array.isArray(trailingEv.changedFilesSummary)
                    ? (trailingEv.changedFilesSummary as AgentChangedFileSummary[])
                    : undefined,
                };
              } else if (trailingEv.type === 'error' && typeof trailingEv.error === 'string') {
                throw new Error(trailingEv.error);
              }
            }
          }

          if (!receivedDone) {
            throw new Error(
              !response.ok
                ? `Server error (${response.status})`
                : 'Agent connection ended unexpectedly before finishing. Please try again.'
            );
          }
        } else {
          const rawText = await response.text();
          try {
            finalPayload = rawText ? JSON.parse(rawText) : {};
          } catch {
            throw new Error(`Unexpected response from server (${response.status})`);
          }
          if (!response.ok) {
            throw new Error(finalPayload.error || `Server error (${response.status})`);
          }
        }

        const totalDurationMs = Math.max(
          Date.now() - turnStartedAt,
          typeof finalPayload.durationMs === 'number' ? finalPayload.durationMs : 0
        );
        setLastAgentDurationMs(totalDurationMs);

        const assistantMsgId = `msg-${Date.now()}-ai`;
        const usedBuildMode = Boolean(finalPayload.buildMode ?? buildMode);
        let finalProposals = finalPayload.proposals ?? [];
        let finalChangedSummary = finalPayload.changedFilesSummary;

        if (usedBuildMode && !localFolderHandleRef.current) {
          const autoApplyTargets = finalProposals.filter(
            (p) => p.status === 'pending' && p.action !== 'firebase_setup' && p.action !== 'command'
          );
          if (autoApplyTargets.length > 0) {
            buildRevertSnapshotsRef.current.set(assistantMsgId, {
              files: filesRef.current,
              folders: foldersRef.current,
              workspaceName: workspaceNameRef.current,
            });
            await applyBatchToWorkspaceState(
              autoApplyTargets,
              finalPayload.suggestedWorkspaceName
            );
            const autoIds = new Set(autoApplyTargets.map((p) => p.id));
            finalProposals = finalProposals.map((p) =>
              autoIds.has(p.id) ? { ...p, status: 'approved' as const } : p
            );
            if (finalChangedSummary) {
              finalChangedSummary = finalChangedSummary.map((item) =>
                item.proposalId && autoIds.has(item.proposalId)
                  ? { ...item, status: 'applied' as const }
                  : item
              );
            }
            showToast(`Build Mode applied ${autoApplyTargets.length} workspace update${autoApplyTargets.length === 1 ? '' : 's'}`);
          }
        }

        const resolvedProgress =
          finalPayload.progressUpdates && finalPayload.progressUpdates.length > 0
            ? finalPayload.progressUpdates
            : streamedProgressUpdates.length > 0
              ? streamedProgressUpdates
              : undefined;
        const resolvedEvents =
          finalPayload.executionEvents && finalPayload.executionEvents.length > 0
            ? finalPayload.executionEvents
            : streamedExecutionEvents.length > 0
              ? streamedExecutionEvents
              : undefined;

        const assistantMsg: AgentMessage = {
          id: assistantMsgId,
          role: 'assistant',
          content: finalPayload.reply || 'Done.',
          timestamp: Date.now(),
          durationMs: totalDurationMs,
          buildMode: usedBuildMode,
          suggestedWorkspaceName: finalPayload.suggestedWorkspaceName,
          modelUsed: typeof finalPayload.modelUsed === 'string' ? finalPayload.modelUsed : undefined,
          traces: finalPayload.traces ?? [],
          proposals: finalProposals,
          checklist:
            finalPayload.checklist && finalPayload.checklist.length > 0
              ? finalPayload.checklist
              : undefined,
          deliverables:
            finalPayload.deliverables && finalPayload.deliverables.length > 0
              ? finalPayload.deliverables
              : undefined,
          screenshots:
            finalPayload.screenshots && finalPayload.screenshots.length > 0
              ? finalPayload.screenshots
              : streamedScreenshots.length > 0
                ? streamedScreenshots
                : undefined,
          executionReport: finalPayload.executionReport ?? streamedReport,
          progressUpdates: resolvedProgress,
          executionEvents: resolvedEvents,
          changedFilesSummary:
            finalChangedSummary && finalChangedSummary.length > 0 ? finalChangedSummary : undefined,
        };
        setAgentMessages((prev) => [...prev, assistantMsg]);
      } catch (err) {
        const totalDurationMs = Math.max(0, Date.now() - turnStartedAt);
        setLastAgentDurationMs(totalDurationMs);
        const isAbort =
          err instanceof Error && (err.name === 'AbortError' || err.message.includes('aborted'));
        const errorMsg: AgentMessage = {
          id: `msg-${Date.now()}-err`,
          role: isAbort ? 'assistant' : 'error',
          content: isAbort ? 'Task cancelled by user. Completed work preserved.' : (err instanceof Error ? err.message : 'Failed to communicate with AI Agent.'),
          timestamp: Date.now(),
          durationMs: totalDurationMs,
          cancelled: isAbort,
        };
        setAgentMessages((prev) => [...prev, errorMsg]);
      } finally {
        activeAgentAbortRef.current = null;
        setIsAgentCancelling(false);
        agentRunningRef.current = false;
        setAgentStartedAt(null);
        setAgentLiveStatus('');
        setAgentLiveSteps([]);
        setAgentLiveChecklist([]);
        setAgentLiveDeliverables([]);
        setAgentLiveScreenshots([]);
        setAgentLiveReport(null);
        setAgentLiveProgressUpdates([]);
        setAgentLiveExecutionEvents([]);
        setIsAgentLoading(false);
      }
    },
    [activeFilePath, buildMode, applyBatchToWorkspaceState, showToast]
  );

  const handleSendAgentPrompt = useCallback(
    (prompt: string, contextFiles: string[], attachments: AgentAttachment[] = []) => {
      if (agentRunningRef.current || isAgentLoading) {
        const queuedItem: QueuedAgentPrompt = {
          id: `queue-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          prompt,
          contextFiles,
          attachments,
          createdAt: Date.now(),
        };
        setAgentPromptQueue((prev) => enqueuePrompt(prev, queuedItem));
        return;
      }
      void executeAgentTurn(prompt, contextFiles, attachments);
    },
    [isAgentLoading, executeAgentTurn]
  );

  useEffect(() => {
    if (isAgentLoading || agentRunningRef.current || agentPromptQueue.length === 0) {
      return;
    }
    const { next, rest } = dequeuePrompt(agentPromptQueue);
    if (!next) return;
    setAgentPromptQueue(rest);
    void executeAgentTurn(next.prompt, next.contextFiles, next.attachments);
  }, [isAgentLoading, agentPromptQueue, executeAgentTurn]);

  const applyProposalToWorkspace = useCallback(
    async (
      proposal: AgentProposal
    ): Promise<{ commandOutput?: string; commandExitCode?: number } | void> => {
      if (proposal.action === 'command') {
        const cmd = proposal.command || proposal.proposedContent;
        const result = await handleExecuteWorkspaceCommand(
          `agent-${proposal.id}`,
          cmd,
          proposal.cwd ?? ''
        );
        const combinedOutput = [result.stdout, result.stderr]
          .filter(Boolean)
          .join('\n')
          .trim();
        setShowBottomPanel(true);
        setBottomPanelTab('terminal');
        return {
          commandOutput: combinedOutput || `(exit code ${result.exitCode})`,
          commandExitCode: result.exitCode,
        };
      }

      await applyBatchToWorkspaceState([proposal]);
      appendLog(`AI Agent ${proposal.action} approved & applied: ${proposal.path}`);
    },
    [handleExecuteWorkspaceCommand, applyBatchToWorkspaceState, appendLog]
  );

  const formatProposalSummaryLine = (p: AgentProposal, cmdRes?: { commandExitCode?: number }): string => {
    if (p.action === 'firebase_setup') {
      return `• Agreed to Firestore Rules & configured Firebase project \`${p.firebaseConfig?.projectId || p.path}\``;
    }
    if (p.action === 'command') {
      const cmd = p.command || p.proposedContent;
      return `• Executed \`${cmd}\` (exit ${cmdRes?.commandExitCode ?? p.commandExitCode ?? 0})`;
    }
    if (p.action === 'delete_bulk') {
      return p.deleteScope === 'all'
        ? '• Cleared all workspace files & folders'
        : `• Deleted folder \`${p.path}/\` (${p.affectedCount ?? 0} files)`;
    }
    if (p.action === 'rename') {
      return `• Renamed \`${p.path}\` → \`${p.newPath || p.proposedContent}\``;
    }
    if (p.action === 'create_folder') {
      return p.isWorkspaceRoot
        ? `• Created workspace folder \`${p.path}/\``
        : `• Created folder \`${p.path}/\``;
    }
    if (p.action === 'delete') return `• Deleted \`${p.path}\``;
    if (p.action === 'create') return `• Created \`${p.path}\``;
    return `• Updated \`${p.path}\`${p.rationale ? ` — ${p.rationale}` : ''}`;
  };

  const handleApproveProposal = useCallback(
    async (messageId: string, proposalId: string) => {
      const msg = agentMessages.find((m) => m.id === messageId);
      const proposal = msg?.proposals?.find((p) => p.id === proposalId);
      if (!proposal || proposal.status !== 'pending') return;

      try {
        if (!workspaceName && msg?.suggestedWorkspaceName && proposal.action !== 'delete' && proposal.action !== 'delete_bulk') {
          setWorkspaceName(msg.suggestedWorkspaceName);
        }
        const cmdRes = await applyProposalToWorkspace(proposal);
        setAgentMessages((prev) => {
          const updated = prev.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  proposals: m.proposals?.map((p) =>
                    p.id === proposalId
                      ? {
                          ...p,
                          status: 'approved' as const,
                          ...(cmdRes ?? {}),
                        }
                      : p
                  ),
                  changedFilesSummary: m.changedFilesSummary?.map((item) =>
                    item.proposalId === proposalId ? { ...item, status: 'applied' as const } : item
                  ),
                }
              : m
          );
          if (msg?.buildMode) {
            return updated;
          }
          const summaryChatMsg: AgentMessage = {
            id: `msg-${Date.now()}-applied`,
            role: 'assistant',
            content: `Applied to workspace:\n${formatProposalSummaryLine(proposal, cmdRes ?? undefined)}`,
            timestamp: Date.now(),
          };
          return [...updated, summaryChatMsg];
        });
        showToast(
          proposal.action === 'command'
            ? `Executed command: ${proposal.command || proposal.proposedContent}`
            : proposal.action === 'delete_bulk'
              ? `Deleted ${proposal.deleteScope === 'all' ? 'all workspace files & folders' : `folder ${proposal.path}`}`
              : proposal.action === 'create_folder'
                ? `Created folder ${proposal.path}/`
                : `Applied AI change to ${proposal.path}`
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Proposal execution failed.';
        setAgentMessages((prev) =>
          prev.map((m) =>
            m.id === messageId
              ? {
                  ...m,
                  proposals: m.proposals?.map((p) =>
                    p.id === proposalId
                      ? {
                          ...p,
                          status: 'approved',
                          commandOutput: message,
                          commandExitCode: 1,
                        }
                      : p
                  ),
                }
              : m
          )
        );
        showToast(message);
      }
    },
    [agentMessages, workspaceName, applyProposalToWorkspace, showToast]
  );

  const handleRejectProposal = useCallback(
    (messageId: string, proposalId: string) => {
      setAgentMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                proposals: m.proposals?.map((p) =>
                  p.id === proposalId && p.status === 'pending' ? { ...p, status: 'rejected' } : p
                ),
                changedFilesSummary: m.changedFilesSummary?.map((item) =>
                  item.proposalId === proposalId && item.status === 'pending'
                    ? { ...item, status: 'rejected' as const }
                    : item
                ),
              }
            : m
        )
      );
      appendLog('Rejected AI Agent proposal');
    },
    [appendLog]
  );

  const handleApproveAllInMessage = useCallback(
    async (messageId: string) => {
      const msg = agentMessages.find((m) => m.id === messageId);
      if (!msg?.proposals) return;
      const pendingList = msg.proposals.filter(
        (p) => p.status === 'pending' && p.action !== 'firebase_setup'
      );
      if (pendingList.length === 0) return;

      const fileBatchList = pendingList.filter((p) => p.action !== 'command');
      const commandList = pendingList.filter((p) => p.action === 'command');

      let batchResult: WorkspaceBatchApplyResult | null = null;
      if (fileBatchList.length > 0) {
        batchResult = await applyBatchToWorkspaceState(
          fileBatchList,
          msg.suggestedWorkspaceName
        );
      } else if (!workspaceNameRef.current && msg.suggestedWorkspaceName) {
        workspaceNameRef.current = msg.suggestedWorkspaceName;
        setWorkspaceName(msg.suggestedWorkspaceName);
      }

      const resultsById = new Map<string, { commandOutput?: string; commandExitCode?: number }>();
      for (const cmdProp of commandList) {
        try {
          const cmd = cmdProp.command || cmdProp.proposedContent;
          const result = await handleExecuteWorkspaceCommand(
            `agent-${cmdProp.id}`,
            cmd,
            cmdProp.cwd ?? '',
            undefined,
            batchResult
              ? {
                  files: batchResult.nextFiles,
                  folders: batchResult.nextFolders,
                  workspaceName: batchResult.nextWorkspaceName || 'workspace',
                }
              : undefined
          );
          const combinedOutput = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
          setShowBottomPanel(true);
          setBottomPanelTab('terminal');
          resultsById.set(cmdProp.id, {
            commandOutput: combinedOutput || `(exit code ${result.exitCode})`,
            commandExitCode: result.exitCode,
          });
        } catch (err) {
          resultsById.set(cmdProp.id, {
            commandOutput: err instanceof Error ? err.message : 'Execution failed.',
            commandExitCode: 1,
          });
        }
      }
      const approvedIds = new Set(pendingList.map((p) => p.id));
      setAgentMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                proposals: m.proposals?.map((p) =>
                  approvedIds.has(p.id)
                    ? { ...p, status: 'approved' as const, ...(resultsById.get(p.id) ?? {}) }
                    : p
                ),
                changedFilesSummary: m.changedFilesSummary?.map((item) =>
                  item.proposalId && approvedIds.has(item.proposalId)
                    ? { ...item, status: 'applied' as const }
                    : item
                ),
              }
            : m
        );
        if (msg.buildMode) {
          return updated;
        }
        const summaryLines = pendingList.map((p) =>
          formatProposalSummaryLine(p, resultsById.get(p.id))
        );
        const summaryChatMsg: AgentMessage = {
          id: `msg-${Date.now()}-applied-all`,
          role: 'assistant',
          content: `Applied ${pendingList.length} approved workspace action${pendingList.length === 1 ? '' : 's'}:\n${summaryLines.join('\n')}`,
          timestamp: Date.now(),
        };
        return [...updated, summaryChatMsg];
      });
      showToast('Applied all approved AI Agent actions');
    },
    [agentMessages, applyBatchToWorkspaceState, handleExecuteWorkspaceCommand, showToast]
  );

  const handleRevertBuildMessage = useCallback(
    (messageId: string) => {
      const snap = buildRevertSnapshotsRef.current.get(messageId);
      if (!snap) return;
      buildRevertSnapshotsRef.current.delete(messageId);

      filesRef.current = snap.files;
      foldersRef.current = snap.folders;
      workspaceNameRef.current = snap.workspaceName;

      setFiles(snap.files);
      setFolders(snap.folders);
      setWorkspaceName(snap.workspaceName);

      const restoredKeys = new Set(Object.keys(snap.files));
      if (restoredKeys.size === 0) {
        setPrimaryTabs([WELCOME_TAB]);
        setPrimaryActiveTabId(WELCOME_TAB.id);
        setSecondaryTabs([]);
        setSecondaryActiveTabId(null);
        setIsSplitEditor(false);
      } else {
        setPrimaryTabs((prev) => prev.filter((t) => t.kind !== 'file' || restoredKeys.has(t.path)));
        setSecondaryTabs((prev) => prev.filter((t) => t.kind !== 'file' || restoredKeys.has(t.path)));
      }

      setAgentMessages((prev) =>
        prev.map((m) =>
          m.id === messageId
            ? {
                ...m,
                proposals: m.proposals?.map((p) =>
                  p.action !== 'command' && p.status === 'approved'
                    ? { ...p, status: 'pending' as const }
                    : p
                ),
                changedFilesSummary: m.changedFilesSummary?.map((item) =>
                  item.status === 'applied' ? { ...item, status: 'pending' as const } : item
                ),
              }
            : m
        )
      );
      showToast('Reverted workspace changes from Build Mode run');
      appendLog(`Reverted Build Mode changes for message ${messageId}`);
    },
    [appendLog, showToast]
  );

  const handleRejectAllInMessage = useCallback((messageId: string) => {
    setAgentMessages((prev) =>
      prev.map((m) =>
        m.id === messageId
          ? {
              ...m,
              proposals: m.proposals?.map((p) =>
                p.status === 'pending' ? { ...p, status: 'rejected' } : p
              ),
              changedFilesSummary: m.changedFilesSummary?.map((item) =>
                item.status === 'pending' ? { ...item, status: 'rejected' as const } : item
              ),
            }
          : m
      )
    );
  }, []);

  const handleInspectProposalDiff = useCallback(
    (proposal: AgentProposal) => {
      openTabInPane({
        id: `diff:agent:${proposal.id}`,
        kind: 'diff',
        path: proposal.path,
        title: `${proposal.path.split('/').pop()} (AI Diff)`,
        diffOriginal: proposal.originalContent,
        diffModified: proposal.proposedContent,
        diffLabel: `AI Proposal · ${proposal.path}`,
      });
    },
    [openTabInPane]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && (e.key.toLowerCase() === 'k' || e.key.toLowerCase() === 'p')) {
        e.preventDefault();
        setIsCommandPaletteOpen((v) => !v);
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setShowLeftSidebar((v) => !v);
      } else if (mod && e.shiftKey && (e.key === '`' || e.key === '~' || e.code === 'Backquote')) {
        e.preventDefault();
        handleNewTerminal();
      } else if (mod && !e.shiftKey && e.key === '`') {
        e.preventDefault();
        setShowBottomPanel((v) => !v);
      } else if (mod && e.key === ',') {
        e.preventDefault();
        handleOpenSettings();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftSidebarView('search');
        setSidebarShowReplace(true);
        setSidebarSearchFocusNonce((n) => n + 1);
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        handleTriggerFindAndReplace();
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftSidebarView('search');
        setSidebarSearchFocusNonce((n) => n + 1);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftSidebarView('explorer');
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftSidebarView('scm');
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        setShowLeftSidebar(true);
        setLeftSidebarView('extensions');
      } else if (mod && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setShowAgentPanel((v) => !v);
      } else if (mod && e.key.toLowerCase() === 's') {
        if (activeFilePath) {
          e.preventDefault();
          handleSaveFile(activeFilePath);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeFilePath,
    handleNewTerminal,
    handleOpenSettings,
    handleSaveFile,
    handleTriggerFindAndReplace,
  ]);

  // Sidebar drag resizing
  const startResize = (side: 'left' | 'right', startX: number, startWidth: number) => {
    const onMove = (ev: MouseEvent) => {
      const delta = ev.clientX - startX;
      if (side === 'left') {
        setLeftWidth(Math.max(200, Math.min(440, startWidth + delta)));
      } else {
        setRightWidth(Math.max(280, Math.min(540, startWidth - delta)));
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const hasWorkspace =
    Boolean(workspaceName) || Object.keys(files).length > 0 || folders.length > 0;
  const activeTabInFocusedPane =
    focusedPane === 'primary'
      ? primaryTabs.find((t) => t.id === primaryActiveTabId) ?? primaryTabs[0] ?? null
      : secondaryTabs.find((t) => t.id === secondaryActiveTabId) ?? secondaryTabs[0] ?? null;
  const isWelcomeView = !activeTabInFocusedPane || activeTabInFocusedPane.kind === 'welcome';

  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: 'new-file',
        label: 'File: New Untitled File',
        shortcut: 'Alt+N',
        run: () => handleCreateFile(`untitled-${Object.keys(files).length + 1}.ts`, '// New file\n'),
      },
      ...(!hasWorkspace || isWelcomeView
        ? [
            {
              id: 'open-folder',
              label: 'File: Open Local Desktop Folder',
              shortcut: 'Ctrl+O',
              run: handleOpenLocalFolder,
            },
            {
              id: 'clone-repo',
              label: 'Git: Clone GitHub Repository...',
              run: () => {
                setCloneRepoError(null);
                setIsCloneModalOpen(true);
              },
            },
          ]
        : []),
      ...(gitRemote
        ? [
            {
              id: 'pull-repo',
              label: 'Git: Pull Latest Code from GitHub',
              run: () => {
                void handlePullGitHubRepo();
              },
            },
          ]
        : []),
      {
        id: 'find-replace',
        label: 'Edit: Find & Replace',
        shortcut: 'Ctrl+H',
        run: handleTriggerFindAndReplace,
      },
      {
        id: 'close-folder',
        label: 'File: Close Folder',
        run: handleCloseFolder,
      },
      {
        id: 'show-welcome',
        label: 'Help: Welcome Page',
        run: handleShowWelcome,
      },
      {
        id: 'save-file',
        label: 'File: Save Active File',
        shortcut: 'Ctrl+S',
        run: () => {
          if (activeFilePath) handleSaveFile(activeFilePath);
        },
      },
      {
        id: 'format-doc',
        label: 'Editor: Format Active Document',
        shortcut: 'Shift+Alt+F',
        run: () => {
          if (activeFilePath) handleFormatFile(activeFilePath);
        },
      },
      {
        id: 'new-terminal',
        label: 'Terminal: Create New Terminal (Project Root)',
        shortcut: 'Ctrl+Shift+`',
        run: handleNewTerminal,
      },
      {
        id: 'toggle-problems',
        label: 'View: Show Problems',
        run: () => {
          setShowBottomPanel(true);
          setBottomPanelTab('problems');
        },
      },
      {
        id: 'toggle-output',
        label: 'View: Show Output',
        run: () => {
          setShowBottomPanel(true);
          setBottomPanelTab('output');
        },
      },
      {
        id: 'toggle-debug-console',
        label: 'View: Show Debug Console',
        run: () => {
          setShowBottomPanel(true);
          setBottomPanelTab('debug');
        },
      },
      {
        id: 'toggle-terminal',
        label: 'View: Toggle Integrated Terminal',
        shortcut: 'Ctrl+`',
        run: () => {
          setShowBottomPanel((v) => !v);
          setBottomPanelTab('terminal');
        },
      },
      {
        id: 'toggle-ports',
        label: 'View: Show Ports',
        run: () => {
          setShowBottomPanel(true);
          setBottomPanelTab('ports');
        },
      },
      {
        id: 'check-updates',
        label: 'Help: Check for Updates...',
        run: () => {
          void checkForUpdates(false);
        },
      },
      {
        id: 'toggle-agent',
        label: 'View: Toggle HCE AI Agent',
        shortcut: 'Ctrl+Shift+A',
        run: () => setShowAgentPanel((v) => !v),
      },
      {
        id: 'toggle-split',
        label: 'View: Toggle Split Editor',
        run: handleToggleSplitEditor,
      },
      {
        id: 'install-desktop-app',
        label: 'Desktop: Install Hafiz Code Editor on Desktop',
        run: () => {
          void handleInstallDesktopApp();
        },
      },
      {
        id: 'download-python-desktop-kit',
        label: 'Desktop: Download Python Desktop Installer Kit (.zip)',
        run: () => {
          void handleDownloadPythonDesktopKit();
        },
      },
      {
        id: 'open-build-modal',
        label: 'Build: Open App Build & Packaging Center',
        run: () => {
          setIsBuildModalOpen(true);
        },
      },
      {
        id: 'package-android-apk',
        label: 'Build: Package Android APK Build Kit (.zip)',
        run: () => {
          void handlePackageWorkspace({ target: 'android-apk' });
        },
      },
      {
        id: 'package-windows-desktop',
        label: 'Build: Package Windows / Python Desktop Installer Kit (.zip)',
        run: () => {
          void handlePackageWorkspace({ target: 'windows-exe' });
        },
      },
      {
        id: 'export-zip',
        label: 'Project: Export Workspace as ZIP',
        run: () => exportWorkspaceAsZip(workspaceName || 'hce-workspace', files),
      },
      {
        id: 'open-settings',
        label: 'Preferences: Open Editor Settings',
        shortcut: 'Ctrl+,',
        run: handleOpenSettings,
      },
    ],
    [
      files,
      activeFilePath,
      workspaceName,
      hasWorkspace,
      isWelcomeView,
      gitRemote,
      handleCreateFile,
      handleOpenLocalFolder,
      handlePullGitHubRepo,
      handleTriggerFindAndReplace,
      handleCloseFolder,
      handleShowWelcome,
      handleSaveFile,
      handleFormatFile,
      handleNewTerminal,
      checkForUpdates,
      handleToggleSplitEditor,
      handleInstallDesktopApp,
      handleDownloadPythonDesktopKit,
      handlePackageWorkspace,
      handleOpenSettings,
    ]
  );

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--hce-chrome)', color: 'var(--hce-text)' }}
    >
      {/* Hidden folder fallback input for sandboxed environments */}
      <input
        ref={folderFallbackInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={handleFallbackFolderSelected}
      />

      <TitleBar
        workspaceName={workspaceName}
        hasWorkspace={hasWorkspace}
        isWelcomeView={isWelcomeView}
        isLocalFolder={Boolean(localFolderHandle)}
        showLeftSidebar={showLeftSidebar}
        showBottomPanel={showBottomPanel}
        showAgentPanel={showAgentPanel}
        isSplitEditor={isSplitEditor}
        onToggleLeftSidebar={() => setShowLeftSidebar((v) => !v)}
        onToggleBottomPanel={() => setShowBottomPanel((v) => !v)}
        onNewTerminal={handleNewTerminal}
        onToggleAgentPanel={() => setShowAgentPanel((v) => !v)}
        onToggleSplitEditor={handleToggleSplitEditor}
        onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
        onNewFile={() =>
          handleCreateFile(`untitled-${Object.keys(files).length + 1}.ts`, '// New file\n')
        }
        onOpenLocalFolder={handleOpenLocalFolder}
        onCloneRepo={() => {
          setCloneRepoError(null);
          setIsCloneModalOpen(true);
        }}
        hasGitRemote={Boolean(gitRemote)}
        onPullRepo={() => void handlePullGitHubRepo()}
        onCloseFolder={handleCloseFolder}
        onShowWelcome={handleShowWelcome}
        onSaveActive={() => {
          if (activeFilePath) handleSaveFile(activeFilePath);
        }}
        onFormatActive={() => {
          if (activeFilePath) handleFormatFile(activeFilePath);
        }}
        onFindAndReplace={handleTriggerFindAndReplace}
        onExportZip={() => exportWorkspaceAsZip(workspaceName || 'hce-workspace', files)}
        onOpenSettings={handleOpenSettings}
        updateState={updateState}
        onCheckForUpdates={() => void checkForUpdates(false)}
        onApplyUpdate={handleApplyUpdate}
        canInstallDesktop={Boolean(deferredInstallPrompt)}
        onInstallDesktop={() => void handleInstallDesktopApp()}
        onDownloadPythonDesktopKit={() => void handleDownloadPythonDesktopKit()}
      />

      {/* Main Workbench */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <ActivityBar
          activeView={leftSidebarView}
          showLeftSidebar={showLeftSidebar}
          showAgentPanel={showAgentPanel}
          modifiedCount={modifiedCount}
          pendingProposalsCount={pendingProposalsCount}
          gitAccount={gitAccount}
          onSelectSidebarView={(view) => {
            if (showLeftSidebar && leftSidebarView === view) {
              setShowLeftSidebar(false);
            } else {
              setLeftSidebarView(view);
              setShowLeftSidebar(true);
            }
          }}
          onToggleAgentPanel={() => setShowAgentPanel((v) => !v)}
          onOpenAccounts={() => setIsAccountsModalOpen(true)}
          onOpenSettings={handleOpenSettings}
        />

        {showLeftSidebar && (
          <>
            <aside
              aria-label="Primary Sidebar"
              className="h-full border-r overflow-hidden shrink-0"
              style={{
                width: `${leftWidth}px`,
                backgroundColor: 'var(--hce-surface)',
                borderColor: 'var(--hce-border)',
              }}
            >
              {leftSidebarView === 'explorer' && (
                <ExplorerSidebar
                  workspaceName={workspaceName}
                  isLocalFolder={Boolean(localFolderHandle)}
                  files={files}
                  folders={folders}
                  activeFilePath={activeFilePath}
                  onOpenFile={openFile}
                  onCreateFile={(p) => handleCreateFile(p, '')}
                  onCreateFolder={(p) => void handleCreateFolder(p)}
                  onRenameFile={handleRenameFile}
                  onDeleteFile={handleDeleteFile}
                  onOpenLocalFolder={handleOpenLocalFolder}
                  onCloneRepo={() => {
                    setCloneRepoError(null);
                    setIsCloneModalOpen(true);
                  }}
                  hasGitRemote={Boolean(gitRemote)}
                  isPulling={isPullingRepo}
                  onPullRepo={() => void handlePullGitHubRepo()}
                  onOpenLiveServer={handleOpenLiveServer}
                />
              )}

              {leftSidebarView === 'search' && (
                <SearchSidebar
                  files={files}
                  focusNonce={sidebarSearchFocusNonce}
                  initialShowReplace={sidebarShowReplace}
                  onJumpToLocation={(path, line, column) => {
                    openFile(path);
                    setJumpTarget({ path, line, column, nonce: Date.now() });
                  }}
                  onReplaceAllInWorkspace={handleReplaceAllInWorkspace}
                />
              )}

              {leftSidebarView === 'scm' && (
                <SourceControlSidebar
                  hasWorkspace={hasWorkspace}
                  files={files}
                  stagedPaths={stagedPaths}
                  commits={commits}
                  gitRemote={gitRemote}
                  gitAccount={gitAccount}
                  isPulling={isPullingRepo}
                  isPushing={isPushingRepo}
                  onOpenDiff={(filePath) => {
                    const f = files[filePath];
                    if (!f) return;
                    openTabInPane({
                      id: `diff:scm:${filePath}`,
                      kind: 'diff',
                      path: filePath,
                      title: `${filePath.split('/').pop()} (Working Tree)`,
                      diffOriginal: f.originalContent,
                      diffModified: f.content,
                      diffLabel: `Working Tree Diff · ${filePath}`,
                    });
                  }}
                  onStageFile={handleStageFile}
                  onUnstageFile={handleUnstageFile}
                  onStageAll={handleStageAll}
                  onUnstageAll={handleUnstageAll}
                  onDiscardChange={(filePath) => {
                    setFiles((prev) => ({
                      ...prev,
                      [filePath]: {
                        ...prev[filePath],
                        content: prev[filePath].originalContent,
                      },
                    }));
                    setStagedPaths((prev) => prev.filter((p) => p !== filePath));
                    showToast(`Discarded changes in ${filePath}`);
                  }}
                  onCommitChanges={handleCommitChanges}
                  onPushToGitHub={(msg, url, branch) => void handlePushToGitHub(msg, url, branch)}
                  onCloneRepo={() => {
                    setCloneRepoError(null);
                    setIsCloneModalOpen(true);
                  }}
                  onPullRepo={() => void handlePullGitHubRepo()}
                  onOpenAccounts={() => setIsAccountsModalOpen(true)}
                />
              )}

              {leftSidebarView === 'extensions' && (
                <ExtensionsSidebar
                  extensions={extensions}
                  activeTheme={settings.theme}
                  onToggleInstall={(id) => {
                    setExtensions((prev) =>
                      prev.map((ext) =>
                        ext.id === id
                          ? { ...ext, installed: !ext.installed, enabled: !ext.installed }
                          : ext
                      )
                    );
                  }}
                  onInstallMarketplaceExtension={(ext) => {
                    setExtensions((prev) => {
                      const exists = prev.some((item) => item.id.toLowerCase() === ext.id.toLowerCase());
                      if (exists) {
                        return prev.map((item) =>
                          item.id.toLowerCase() === ext.id.toLowerCase()
                            ? { ...item, installed: true, enabled: true }
                            : item
                        );
                      }
                      return [...prev, { ...ext, installed: true, enabled: true }];
                    });
                    showToast(`Installed extension: ${ext.name}`);
                    appendLog(`Installed extension ${ext.id} (${ext.name})`);
                  }}
                  onToggleEnable={(id) => {
                    setExtensions((prev) =>
                      prev.map((ext) => {
                        if (ext.id !== id) return ext;
                        const nextEnabled = !ext.enabled;
                        if (ext.settingKey) {
                          setSettings((s) => ({ ...s, [ext.settingKey!]: nextEnabled }));
                        }
                        return { ...ext, enabled: nextEnabled };
                      })
                    );
                  }}
                  onApplyTheme={(themeId) => {
                    setSettings((s) => ({ ...s, theme: themeId }));
                    showToast(`Applied theme: ${themeId}`);
                  }}
                />
              )}
            </aside>

            {/* Left Resize Handle */}
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize left sidebar"
              onMouseDown={(e) => startResize('left', e.clientX, leftWidth)}
              className="w-1 cursor-col-resize hover:bg-[var(--hce-accent)] transition-colors shrink-0"
            />
          </>
        )}

        {/* Center Editor + Bottom Panel Column */}
        <main className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
          <div
            className={
              showBottomPanel && isBottomPanelMaximized
                ? 'hidden'
                : 'flex-1 min-h-0 flex overflow-hidden'
            }
          >
            <EditorPaneView
              paneId="primary"
              isFocused={focusedPane === 'primary'}
              tabs={primaryTabs}
              activeTabId={primaryActiveTabId}
              files={files}
              settings={settings}
              jumpTarget={jumpTarget}
              searchTriggerNonce={editorSearchTriggerNonce}
              pythonExtensionEnabled={pythonExtensionEnabled}
              previewSession={previewSession}
              isTerminalRunning={Boolean(runningTerminalSessionId)}
              customRunCommands={customRunCommands}
              onFocusPane={() => setFocusedPane('primary')}
              onSelectTab={(id) => setPrimaryActiveTabId(id)}
              onCloseTab={(id) => closeTab('primary', id)}
              onChangeFileContent={(filePath, nextContent) =>
                setFiles((prev) => ({
                  ...prev,
                  [filePath]: {
                    ...prev[filePath],
                    content: nextContent,
                    lastModified: Date.now(),
                  },
                }))
              }
              onCursorChange={(line, column) => setCursorPos({ line, column })}
              onSaveFile={handleSaveFile}
              onFormatFile={handleFormatFile}
              onRunFile={(p, cmd) => void handleRunFile(p, cmd)}
              onStopRun={() => {
                if (runningTerminalSessionId) {
                  void handleStopWorkspaceCommand(runningTerminalSessionId);
                }
              }}
              onSetCustomRunCommand={(p, cmd) =>
                setCustomRunCommands((prev) => ({ ...prev, [p]: cmd }))
              }
              onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
              onCloseWorkspace={handleCloseFolder}
              onNewFile={() =>
                handleCreateFile(`untitled-${Object.keys(files).length + 1}.ts`, '// New file\n')
              }
              onNewFolder={(folderPath) => void handleCreateFolder(folderPath)}
              onOpenLocalFolder={handleOpenLocalFolder}
              onCloneRepo={() => {
                setCloneRepoError(null);
                setIsCloneModalOpen(true);
              }}
              onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
              onFocusAgent={() => setShowAgentPanel(true)}
              onToggleTerminal={() => {
                setShowBottomPanel(true);
                setBottomPanelTab('terminal');
              }}
            />

            {isSplitEditor && (
              <EditorPaneView
                paneId="secondary"
                isFocused={focusedPane === 'secondary'}
                tabs={secondaryTabs}
                activeTabId={secondaryActiveTabId}
                files={files}
                settings={settings}
                jumpTarget={jumpTarget}
                searchTriggerNonce={editorSearchTriggerNonce}
                pythonExtensionEnabled={pythonExtensionEnabled}
                previewSession={previewSession}
                isTerminalRunning={Boolean(runningTerminalSessionId)}
                customRunCommands={customRunCommands}
                onFocusPane={() => setFocusedPane('secondary')}
                onSelectTab={(id) => setSecondaryActiveTabId(id)}
                onCloseTab={(id) => closeTab('secondary', id)}
                onChangeFileContent={(filePath, nextContent) =>
                  setFiles((prev) => ({
                    ...prev,
                    [filePath]: {
                      ...prev[filePath],
                      content: nextContent,
                      lastModified: Date.now(),
                    },
                  }))
                }
                onCursorChange={(line, column) => setCursorPos({ line, column })}
                onSaveFile={handleSaveFile}
                onFormatFile={handleFormatFile}
                onRunFile={(p, cmd) => void handleRunFile(p, cmd)}
                onStopRun={() => {
                  if (runningTerminalSessionId) {
                    void handleStopWorkspaceCommand(runningTerminalSessionId);
                  }
                }}
                onSetCustomRunCommand={(p, cmd) =>
                  setCustomRunCommands((prev) => ({ ...prev, [p]: cmd }))
                }
                onUpdateSettings={(patch) => setSettings((s) => ({ ...s, ...patch }))}
                onCloseWorkspace={handleCloseFolder}
                onNewFile={() =>
                  handleCreateFile(`untitled-${Object.keys(files).length + 1}.ts`, '// New file\n')
                }
                onNewFolder={(folderPath) => void handleCreateFolder(folderPath)}
                onOpenLocalFolder={handleOpenLocalFolder}
                onCloneRepo={() => {
                  setCloneRepoError(null);
                  setIsCloneModalOpen(true);
                }}
                onOpenCommandPalette={() => setIsCommandPaletteOpen(true)}
                onFocusAgent={() => setShowAgentPanel(true)}
                onToggleTerminal={() => {
                  setShowBottomPanel(true);
                  setBottomPanelTab('terminal');
                }}
              />
            )}
          </div>

          {showBottomPanel && (
            <BottomPanel
              workspaceName={workspaceName}
              activeFilePath={activeFilePath}
              activeTab={bottomPanelTab}
              height={bottomPanelHeight}
              isMaximized={isBottomPanelMaximized}
              files={files}
              folders={folders}
              diagnostics={diagnostics}
              outputLogs={outputLogs}
              forwardedPorts={forwardedPorts}
              liveServerActive={liveServerActive}
              queuedCommand={queuedTerminalCmd}
              newTerminalNonce={newTerminalNonce}
              onChangeTab={setBottomPanelTab}
              onResizeHeight={setBottomPanelHeight}
              onToggleMaximize={() => setIsBottomPanelMaximized((v) => !v)}
              onClosePanel={() => {
                setShowBottomPanel(false);
                setIsBottomPanelMaximized(false);
              }}
              onJumpToDiagnostic={(path, line, column) => {
                openFile(path);
                setJumpTarget({ path, line, column, nonce: Date.now() });
              }}
              onRunWorkspaceCommand={handleExecuteWorkspaceCommand}
              onStopWorkspaceCommand={handleStopWorkspaceCommand}
              onTerminalRunningChange={setRunningTerminalSessionId}
              onWorkspaceDeltaSync={handleTerminalWorkspaceDelta}
              onDetectedTerminalPort={handleDetectedTerminalPort}
              onClearOutput={() => setOutputLogs([])}
              onAddPort={(entry) => {
                setCustomForwardedPorts((prev) => [...prev, entry]);
                showToast(`Forwarded port ${entry.port}`);
              }}
              onRemovePort={(port) => {
                setCustomForwardedPorts((prev) => prev.filter((p) => p.port !== port));
                showToast(`Stopped forwarding port ${port}`);
              }}
              onOpenPortPreview={(port) => {
                if (port === 5500) {
                  handleOpenBrowserPreview();
                } else {
                  const target = forwardedPorts.find((p) => p.port === port);
                  if (target) {
                    window.open(target.forwardedAddress, '_blank', 'noopener,noreferrer');
                  }
                }
              }}
              onCopyAddress={(address) => {
                void navigator.clipboard?.writeText(address).then(() => {
                  showToast(`Copied ${address}`);
                });
              }}
            />
          )}
        </main>

        {showAgentPanel && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize AI agent sidebar"
              onMouseDown={(e) => startResize('right', e.clientX, rightWidth)}
              className="w-1 cursor-col-resize hover:bg-[var(--hce-accent)] transition-colors shrink-0"
            />
            <div className="h-full shrink-0" style={{ width: `${rightWidth}px` }}>
              <AIAgentPanel
                files={files}
                activeFilePath={activeFilePath}
                messages={agentMessages}
                isLoading={isAgentLoading}
                liveStatus={agentLiveStatus}
                liveSteps={agentLiveSteps}
                liveChecklist={agentLiveChecklist}
                liveDeliverables={agentLiveDeliverables}
                liveScreenshots={agentLiveScreenshots}
                liveReport={agentLiveReport}
                liveProgressUpdates={agentLiveProgressUpdates}
                liveExecutionEvents={agentLiveExecutionEvents}
                activeRequestStartedAt={agentStartedAt}
                lastRunDurationMs={lastAgentDurationMs}
                promptQueue={agentPromptQueue}
                buildMode={buildMode}
                onToggleBuildMode={() => {
                  setBuildMode((prev) => {
                    const next = !prev;
                    showToast(
                      next
                        ? 'Build Mode activated — agent builds & tests autonomously in sandbox'
                        : 'Build Mode off — agent will ask permission before edits & commands'
                    );
                    return next;
                  });
                }}
                hasLocalFolder={Boolean(localFolderHandle)}
                canRevertMessageId={(id) => buildRevertSnapshotsRef.current.has(id)}
                onRevertBuildMessage={handleRevertBuildMessage}
                onSendPrompt={handleSendAgentPrompt}
                onRemoveQueuedPrompt={(id) =>
                  setAgentPromptQueue((prev) => prev.filter((item) => item.id !== id))
                }
                onApproveProposal={handleApproveProposal}
                onRejectProposal={handleRejectProposal}
                onApproveAllInMessage={handleApproveAllInMessage}
                onRejectAllInMessage={handleRejectAllInMessage}
                onInspectProposalDiff={handleInspectProposalDiff}
                onClearChat={() => {
                  buildRevertSnapshotsRef.current.clear();
                  setAgentMessages([]);
                }}
                isCancelling={isAgentCancelling}
                onCancelRun={handleCancelAgentTurn}
              />
            </div>
          </>
        )}
      </div>

      <StatusBar
        workspaceName={workspaceName}
        isLocalFolder={Boolean(localFolderHandle)}
        errorCount={errorCount}
        warningCount={warningCount}
        portsCount={forwardedPorts.length}
        liveServerActive={liveServerActive}
        cursorLine={cursorPos.line}
        cursorColumn={cursorPos.column}
        tabSize={settings.tabSize}
        activeLanguage={activeFile?.language ?? null}
        activeTheme={settings.theme}
        inlineAiCompletion={settings.inlineAiCompletion}
        onClickProblems={() => {
          setShowBottomPanel(true);
          setBottomPanelTab('problems');
        }}
        onClickPorts={() => {
          setShowBottomPanel(true);
          setBottomPanelTab('ports');
        }}
        onChangeLanguage={(lang: LanguageId) => {
          if (!activeFilePath) return;
          setFiles((prev) => ({
            ...prev,
            [activeFilePath]: { ...prev[activeFilePath], language: lang },
          }));
        }}
        onToggleInlineCompletion={() =>
          setSettings((s) => ({ ...s, inlineAiCompletion: !s.inlineAiCompletion }))
        }
        onCycleTheme={() => {
          const order: EditorSettings['theme'][] = [
            'obsidian',
            'tokyo-night',
            'dracula',
            'github-dark',
            'one-dark-pro',
            'nordic-light',
            'warm-paper',
          ];
          const next = order[(order.indexOf(settings.theme) + 1) % order.length];
          setSettings((s) => ({ ...s, theme: next }));
        }}
        onOpenBrowserPreview={handleOpenBrowserPreview}
      />

      <CommandPaletteModal
        isOpen={isCommandPaletteOpen}
        files={files}
        commands={paletteCommands}
        onClose={() => setIsCommandPaletteOpen(false)}
        onOpenFile={openFile}
      />

      <CloneRepoModal
        isOpen={isCloneModalOpen}
        isCloning={isCloningRepo}
        error={cloneRepoError}
        gitAccount={gitAccount}
        onClose={() => {
          if (!isCloningRepo) setIsCloneModalOpen(false);
        }}
        onOpenAccounts={() => {
          setIsCloneModalOpen(false);
          setIsAccountsModalOpen(true);
        }}
        onClone={handleCloneGitHubRepo}
      />

      <BuildAppModal
        isOpen={isBuildModalOpen}
        defaultAppName={workspaceName || 'HCE App'}
        onClose={() => setIsBuildModalOpen(false)}
        onBuild={(p) => handlePackageWorkspace(p)}
      />

      <GitAccountModal
        isOpen={isAccountsModalOpen}
        account={gitAccount}
        onClose={() => setIsAccountsModalOpen(false)}
        onSignIn={handleSignInGitAccount}
        onSignOut={handleSignOutGitAccount}
      />

      {isAccessCodeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="hce-access-code-title"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!accessCodeInput.trim() || isSubmittingAccessCode) return;
              setAccessCodeError(null);
              setIsSubmittingAccessCode(true);
              try {
                await submitWorkspaceAccessCode(accessCodeInput.trim());
                setAccessCodeInput('');
                setIsAccessCodeModalOpen(false);
                showToast('Workspace unlocked');
              } catch (err) {
                setAccessCodeError(
                  err instanceof Error ? err.message : 'Invalid workspace access code.'
                );
              } finally {
                setIsSubmittingAccessCode(false);
              }
            }}
            className="w-full max-w-sm rounded-lg border p-4 shadow-2xl space-y-3 text-xs"
            style={{
              backgroundColor: 'var(--hce-surface)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text)',
            }}
          >
            <h2 id="hce-access-code-title" className="text-sm font-semibold">
              Workspace Access Code Required
            </h2>
            <p className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              Enter the workspace access code configured on this server to authorize AI, terminal, and build operations.
            </p>
            <input
              type="password"
              autoFocus
              value={accessCodeInput}
              onChange={(e) => setAccessCodeInput(e.target.value)}
              placeholder="Enter access code..."
              autoComplete="off"
              className="w-full px-3 py-2 rounded border outline-none text-xs"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            />
            {accessCodeError && (
              <div className="text-[11px]" style={{ color: 'var(--hce-danger)' }}>
                {accessCodeError}
              </div>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsAccessCodeModalOpen(false)}
                className="px-3 py-1.5 rounded border text-xs"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!accessCodeInput.trim() || isSubmittingAccessCode}
                className="px-3.5 py-1.5 rounded text-xs font-semibold text-white disabled:opacity-40"
                style={{ backgroundColor: 'var(--hce-accent)' }}
              >
                {isSubmittingAccessCode ? 'Unlocking...' : 'Unlock'}
              </button>
            </div>
          </form>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="fixed bottom-9 right-4 z-50 px-3 py-2 rounded-md border shadow-lg text-xs font-medium"
          style={{
            backgroundColor: 'var(--hce-surface)',
            borderColor: 'var(--hce-border)',
            color: 'var(--hce-text)',
          }}
        >
          {toast}
        </div>
      )}
    </div>
  );
}
