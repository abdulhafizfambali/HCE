import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUpCircle,
  Columns2,
  FolderOpen,
  GitBranch,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Search,
} from 'lucide-react';
import type { AppUpdateState } from '../types/ide';

interface TitleBarProps {
  workspaceName: string;
  hasWorkspace: boolean;
  isWelcomeView: boolean;
  isLocalFolder: boolean;
  showLeftSidebar: boolean;
  showBottomPanel: boolean;
  showAgentPanel: boolean;
  isSplitEditor: boolean;
  onToggleLeftSidebar: () => void;
  onToggleBottomPanel: () => void;
  onNewTerminal: () => void;
  onToggleAgentPanel: () => void;
  onToggleSplitEditor: () => void;
  onOpenCommandPalette: () => void;
  onNewFile: () => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
  hasGitRemote?: boolean;
  onPullRepo?: () => void;
  onCloseFolder: () => void;
  onShowWelcome: () => void;
  onSaveActive: () => void;
  onFormatActive: () => void;
  onFindAndReplace: () => void;
  onExportZip: () => void;
  onOpenSettings: () => void;
  updateState?: AppUpdateState | null;
  onCheckForUpdates?: () => void;
  onApplyUpdate?: () => void;
  canInstallDesktop?: boolean;
  onInstallDesktop?: () => void;
  onDownloadPythonDesktopKit?: () => void;
}

type MenuKey = 'File' | 'Edit' | 'View' | 'Terminal' | 'Help' | null;

export const TitleBar: React.FC<TitleBarProps> = ({
  workspaceName,
  hasWorkspace,
  isWelcomeView,
  isLocalFolder,
  showLeftSidebar,
  showBottomPanel,
  showAgentPanel,
  isSplitEditor,
  onToggleLeftSidebar,
  onToggleBottomPanel,
  onNewTerminal,
  onToggleAgentPanel,
  onToggleSplitEditor,
  onOpenCommandPalette,
  onNewFile,
  onOpenLocalFolder,
  onCloneRepo,
  hasGitRemote = false,
  onPullRepo,
  onCloseFolder,
  onShowWelcome,
  onSaveActive,
  onFormatActive,
  onFindAndReplace,
  onExportZip,
  onOpenSettings,
  updateState,
  onCheckForUpdates,
  onApplyUpdate,
  canInstallDesktop = false,
  onInstallDesktop,
  onDownloadPythonDesktopKit,
}) => {
  const [openMenu, setOpenMenu] = useState<MenuKey>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (menuContainerRef.current && !menuContainerRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    window.addEventListener('mousedown', handleOutside);
    return () => window.removeEventListener('mousedown', handleOutside);
  }, []);

  const menus: Record<Exclude<MenuKey, null>, Array<{ label: string; shortcut?: string; action: () => void }>> = {
    File: [
      { label: 'New File', shortcut: 'Alt+N', action: onNewFile },
      ...(!hasWorkspace || isWelcomeView
        ? [
            { label: 'Open Local Folder...', shortcut: 'Ctrl+O', action: onOpenLocalFolder },
            { label: 'Clone GitHub Repository...', action: onCloneRepo },
          ]
        : []),
      ...(hasGitRemote && onPullRepo
        ? [{ label: 'Pull Latest from GitHub', action: onPullRepo }]
        : []),
      { label: 'Save Active File', shortcut: 'Ctrl+S', action: onSaveActive },
      { label: 'Close Folder', action: onCloseFolder },
      { label: 'Export Workspace Files (.zip)', action: onExportZip },
      { label: 'Settings', shortcut: 'Ctrl+,', action: onOpenSettings },
    ],
    Edit: [
      { label: 'Find & Replace', shortcut: 'Ctrl+H', action: onFindAndReplace },
      { label: 'Format Document', shortcut: 'Shift+Alt+F', action: onFormatActive },
      { label: 'Command Palette', shortcut: 'Ctrl+K', action: onOpenCommandPalette },
    ],
    View: [
      { label: `${showLeftSidebar ? 'Hide' : 'Show'} Primary Sidebar`, shortcut: 'Ctrl+B', action: onToggleLeftSidebar },
      { label: `${showBottomPanel ? 'Hide' : 'Show'} Bottom Panel`, shortcut: 'Ctrl+`', action: onToggleBottomPanel },
      { label: `${showAgentPanel ? 'Hide' : 'Show'} AI Agent Panel`, shortcut: 'Ctrl+Shift+A', action: onToggleAgentPanel },
      { label: `${isSplitEditor ? 'Close' : 'Open'} Split Editor`, action: onToggleSplitEditor },
    ],
    Terminal: [
      { label: 'New Terminal', shortcut: 'Ctrl+Shift+`', action: onNewTerminal },
      { label: 'Toggle Terminal Panel', shortcut: 'Ctrl+`', action: onToggleBottomPanel },
    ],
    Help: [
      { label: 'Welcome Page', action: onShowWelcome },
      { label: 'Open Command Palette', shortcut: 'Ctrl+P', action: onOpenCommandPalette },
      ...(onInstallDesktop
        ? [{ label: 'Install HCE on Desktop (App)', action: onInstallDesktop }]
        : []),
      ...(onDownloadPythonDesktopKit
        ? [{ label: 'Download Python Desktop Installer (.zip)', action: onDownloadPythonDesktopKit }]
        : []),
      ...(onCheckForUpdates ? [{ label: 'Check for Updates...', action: onCheckForUpdates }] : []),
    ],
  };

  return (
    <header
      className="h-9 flex items-center justify-between gap-4 px-3 border-b select-none shrink-0"
      style={{
        backgroundColor: 'var(--hce-chrome)',
        borderColor: 'var(--hce-border)',
        color: 'var(--hce-text)',
      }}
    >
      {/* Left: Brand + Desktop Window Menus */}
      <div className="flex items-center gap-3 min-w-0" ref={menuContainerRef}>
        <div className="flex items-center gap-2 shrink-0">
          <svg width="18" height="18" viewBox="0 0 512 512" fill="none" aria-hidden="true">
            <rect width="512" height="512" rx="96" fill="#161b22" stroke="#30363d" strokeWidth="16" />
            <path d="M164 166L92 256L164 346" stroke="#3b82f6" strokeWidth="38" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M348 166L420 256L348 346" stroke="#3b82f6" strokeWidth="38" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M222 146V366M290 146V366M222 256H290" stroke="#e6edf3" strokeWidth="38" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="text-xs font-semibold tracking-tight whitespace-nowrap">
            Hafiz Code Editor
          </span>
        </div>

        <nav className="hidden lg:flex items-center gap-0.5 relative" aria-label="Application menu">
          {(Object.keys(menus) as Array<Exclude<MenuKey, null>>).map((menuName) => (
            <div key={menuName} className="relative">
              <button
                type="button"
                onClick={() => setOpenMenu(openMenu === menuName ? null : menuName)}
                className="px-2 py-1 text-xs rounded transition-colors whitespace-nowrap shrink-0 hover:opacity-100"
                style={{
                  color: openMenu === menuName ? 'var(--hce-text)' : 'var(--hce-text-muted)',
                  backgroundColor: openMenu === menuName ? 'var(--hce-surface)' : 'transparent',
                }}
              >
                {menuName}
              </button>
              {openMenu === menuName && (
                <div
                  className="absolute left-0 top-full mt-1 w-64 py-1 rounded-md border shadow-xl z-50"
                  style={{
                    backgroundColor: 'var(--hce-surface)',
                    borderColor: 'var(--hce-border)',
                  }}
                >
                  {menus[menuName].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        setOpenMenu(null);
                        item.action();
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs flex items-center justify-between gap-4 hover:bg-[var(--hce-surface-hover)] transition-colors"
                      style={{ color: 'var(--hce-text)' }}
                    >
                      <span className="truncate">{item.label}</span>
                      {item.shortcut && (
                        <span
                          className="font-mono-code text-[11px] shrink-0"
                          style={{ color: 'var(--hce-text-muted)' }}
                        >
                          {item.shortcut}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
      </div>

      {/* Center: Command Palette / Quick Open Trigger */}
      <button
        type="button"
        onClick={onOpenCommandPalette}
        aria-label="Open Command Palette or Quick Open"
        className="flex-1 max-w-md h-6 px-3 rounded border flex items-center justify-center gap-2 text-xs transition-colors hover:bg-[var(--hce-surface)] truncate"
        style={{
          backgroundColor: 'var(--hce-bg)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text-muted)',
        }}
      >
        <Search className="w-3.5 h-3.5 shrink-0" />
        <span className="truncate">
          {workspaceName
            ? `${workspaceName}${isLocalFolder ? ' (Local)' : ''}`
            : 'Hafiz Code Editor'}{' '}
          — Quick Open & Commands
        </span>
        <span className="hidden sm:inline font-mono-code text-[10px] opacity-75 shrink-0">
          Ctrl+K
        </span>
      </button>

      {/* Right: Folder, Clone GitHub (when no workspace or on Welcome), and Layout Toggles */}
      <div className="flex items-center gap-1 shrink-0">
        {(!hasWorkspace || isWelcomeView) && (
          <>
            <button
              type="button"
              onClick={onCloneRepo}
              title="Clone a GitHub Repository"
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors hover:bg-[var(--hce-surface)] whitespace-nowrap shrink-0"
              style={{ color: 'var(--hce-accent)' }}
            >
              <GitBranch className="w-3.5 h-3.5" />
              <span>Clone GitHub</span>
            </button>

            <button
              type="button"
              onClick={onOpenLocalFolder}
              title="Open Local Desktop Folder"
              className="hidden sm:flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors hover:bg-[var(--hce-surface)] whitespace-nowrap shrink-0"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>Open Folder</span>
            </button>

            <div className="h-4 w-px mx-1" style={{ backgroundColor: 'var(--hce-border)' }} />
          </>
        )}

        {canInstallDesktop && onInstallDesktop && (
          <button
            type="button"
            onClick={onInstallDesktop}
            title="Install Hafiz Code Editor onto your Desktop"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium transition-colors hover:bg-[var(--hce-surface)] whitespace-nowrap shrink-0 mr-1"
            style={{ color: 'var(--hce-accent)' }}
          >
            <span>Install Desktop</span>
          </button>
        )}

        {updateState?.updateAvailable && onApplyUpdate && (
          <button
            type="button"
            onClick={onApplyUpdate}
            title={`Update Hafiz Code Editor to v${updateState.latestVersion}`}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-medium bg-emerald-600 hover:bg-emerald-500 text-white transition-colors whitespace-nowrap shrink-0 mr-1"
          >
            <ArrowUpCircle className="w-3.5 h-3.5 shrink-0" />
            <span>Update</span>
          </button>
        )}

        <button
          type="button"
          onClick={onToggleLeftSidebar}
          aria-label="Toggle Left Sidebar"
          aria-pressed={showLeftSidebar}
          title="Toggle Primary Sidebar (Ctrl+B)"
          className="p-1.5 rounded transition-colors hover:bg-[var(--hce-surface)]"
          style={{
            color: showLeftSidebar ? 'var(--hce-text)' : 'var(--hce-text-muted)',
            backgroundColor: showLeftSidebar ? 'var(--hce-surface)' : 'transparent',
          }}
        >
          <PanelLeft className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleBottomPanel}
          aria-label="Toggle Bottom Panel"
          aria-pressed={showBottomPanel}
          title="Toggle Terminal Panel (Ctrl+`)"
          className="p-1.5 rounded transition-colors hover:bg-[var(--hce-surface)]"
          style={{
            color: showBottomPanel ? 'var(--hce-text)' : 'var(--hce-text-muted)',
            backgroundColor: showBottomPanel ? 'var(--hce-surface)' : 'transparent',
          }}
        >
          <PanelBottom className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleSplitEditor}
          aria-label="Toggle Split Editor"
          aria-pressed={isSplitEditor}
          title="Split Editor Right"
          className="p-1.5 rounded transition-colors hover:bg-[var(--hce-surface)]"
          style={{
            color: isSplitEditor ? 'var(--hce-text)' : 'var(--hce-text-muted)',
            backgroundColor: isSplitEditor ? 'var(--hce-surface)' : 'transparent',
          }}
        >
          <Columns2 className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={onToggleAgentPanel}
          aria-label="Toggle AI Agent Panel"
          aria-pressed={showAgentPanel}
          title="Toggle AI Agent Sidebar (Ctrl+Shift+A)"
          className="p-1.5 rounded transition-colors hover:bg-[var(--hce-surface)]"
          style={{
            color: showAgentPanel ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
            backgroundColor: showAgentPanel ? 'var(--hce-accent-soft)' : 'transparent',
          }}
        >
          <PanelRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
};
