import React, { useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  Code2,
  FileDiff,
  Globe,
  Home,
  Play,
  Save,
  Settings,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type {
  EditorSettings,
  EditorTab,
  LanguageId,
  WorkspaceFile,
} from '../types/ide';
import { getLanguageMeta } from '../utils/languageRegistry';
import { getRunConfigForFile } from '../utils/runFileHelper';
import { CodeMirrorEditor } from './CodeMirrorEditor';
import { DiffViewer } from './DiffViewer';
import { SettingsTab } from './SettingsTab';
import { WelcomeTab } from './WelcomeTab';
import { IntegratedBrowser } from './IntegratedBrowser';
import type { PreviewSessionInfo } from './IntegratedBrowser';

interface EditorPaneViewProps {
  paneId: 'primary' | 'secondary';
  isFocused: boolean;
  tabs: EditorTab[];
  activeTabId: string | null;
  files: Record<string, WorkspaceFile>;
  settings: EditorSettings;
  jumpTarget: { path: string; line: number; column: number; nonce: number } | null;
  searchTriggerNonce?: number;
  pythonExtensionEnabled?: boolean;
  previewSession?: PreviewSessionInfo | null;
  isTerminalRunning?: boolean;
  customRunCommands?: Record<string, string>;
  onFocusPane: () => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onChangeFileContent: (path: string, nextContent: string) => void;
  onCursorChange: (line: number, column: number) => void;
  onSaveFile: (path: string) => void;
  onFormatFile: (path: string) => void;
  onRunFile?: (path: string, customCommand?: string) => void;
  onStopRun?: () => void;
  onSetCustomRunCommand?: (path: string, command: string) => void;
  onUpdateSettings: (patch: Partial<EditorSettings>) => void;
  onCloseWorkspace: () => void;
  onNewFile: () => void;
  onNewFolder: (folderPath: string) => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
  onOpenCommandPalette: () => void;
  onFocusAgent: () => void;
  onToggleTerminal: () => void;
}

function renderSimpleMarkdown(md: string): React.ReactNode[] {
  const lines = md.split('\n');
  const elements: React.ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      if (inCode) {
        elements.push(
          <pre
            key={`code-${i}`}
            className="p-3 rounded border overflow-x-auto font-mono-code text-xs my-2"
            style={{ backgroundColor: 'var(--hce-surface)', borderColor: 'var(--hce-border)' }}
          >
            <code>{codeLines.join('\n')}</code>
          </pre>
        );
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }

    if (inCode) {
      codeLines.push(line);
      continue;
    }

    if (line.startsWith('# ')) {
      elements.push(
        <h1 key={i} className="text-xl font-bold mt-4 mb-2 border-b pb-1.5" style={{ borderColor: 'var(--hce-border)' }}>
          {line.slice(2)}
        </h1>
      );
    } else if (line.startsWith('## ')) {
      elements.push(
        <h2 key={i} className="text-base font-semibold mt-4 mb-1.5">
          {line.slice(3)}
        </h2>
      );
    } else if (line.startsWith('### ')) {
      elements.push(
        <h3 key={i} className="text-sm font-semibold mt-3 mb-1">
          {line.slice(4)}
        </h3>
      );
    } else if (line.trim().startsWith('- ')) {
      elements.push(
        <li key={i} className="ml-5 list-disc text-sm leading-relaxed">
          {line.trim().slice(2)}
        </li>
      );
    } else if (line.trim() === '') {
      elements.push(<div key={i} className="h-2" />);
    } else {
      elements.push(
        <p key={i} className="text-sm leading-relaxed">
          {line}
        </p>
      );
    }
  }
  return elements;
}

export const EditorPaneView: React.FC<EditorPaneViewProps> = ({
  paneId,
  isFocused,
  tabs,
  activeTabId,
  files,
  settings,
  jumpTarget,
  searchTriggerNonce = 0,
  pythonExtensionEnabled = false,
  previewSession = null,
  isTerminalRunning = false,
  customRunCommands = {},
  onFocusPane,
  onSelectTab,
  onCloseTab,
  onChangeFileContent,
  onCursorChange,
  onSaveFile,
  onFormatFile,
  onRunFile,
  onStopRun,
  onSetCustomRunCommand,
  onUpdateSettings,
  onCloseWorkspace,
  onNewFile,
  onNewFolder,
  onOpenLocalFolder,
  onCloneRepo,
  onOpenCommandPalette,
  onFocusAgent,
  onToggleTerminal,
}) => {
  const [markdownPreviewMap, setMarkdownPreviewMap] = useState<Record<string, boolean>>({});
  const [showRunMenu, setShowRunMenu] = useState(false);
  const [customCmdDraft, setCustomCmdDraft] = useState('');
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0] ?? null;
  const activeFile = activeTab?.kind === 'file' ? files[activeTab.path] : undefined;

  const isMarkdown = activeFile?.language === 'markdown';
  const showMdPreview = Boolean(activeFile && markdownPreviewMap[activeFile.path]);
  const runConfig = activeFile
    ? getRunConfigForFile(activeFile.path, activeFile.language)
    : { supported: false, shortLabel: 'Run', defaultCommand: '', presets: [] };
  const activeCustomCmd = activeFile ? customRunCommands[activeFile.path] : undefined;

  return (
    <div
      onMouseDown={onFocusPane}
      className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{
        backgroundColor: 'var(--hce-bg)',
        borderLeft: paneId === 'secondary' ? '1px solid var(--hce-border)' : undefined,
      }}
    >
      {/* Tab Strip */}
      {tabs.length > 0 && (
        <div
          role="tablist"
          aria-label={`${paneId} editor tabs`}
          className="h-9 flex items-center overflow-x-auto border-b select-none shrink-0"
          style={{
            backgroundColor: 'var(--hce-chrome)',
            borderColor: 'var(--hce-border)',
          }}
        >
          {tabs.map((tab) => {
            const selected = activeTab?.id === tab.id;
            const file = tab.kind === 'file' ? files[tab.path] : undefined;
            const isDirty = file ? file.content !== file.originalContent : false;
            const meta = file ? getLanguageMeta(file.language as LanguageId) : null;

            return (
              <div
                key={tab.id}
                className="group relative h-full flex items-center border-r shrink-0 max-w-[210px]"
                style={{
                  borderColor: 'var(--hce-border)',
                  backgroundColor: selected ? 'var(--hce-bg)' : 'var(--hce-chrome)',
                }}
              >
                {selected && isFocused && (
                  <span
                    className="absolute top-0 left-0 right-0 h-0.5"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  />
                )}
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => onSelectTab(tab.id)}
                  className="h-full pl-3 pr-1.5 flex items-center gap-2 text-xs min-w-0"
                  style={{
                    color: selected ? 'var(--hce-text)' : 'var(--hce-text-muted)',
                  }}
                >
                  {tab.kind === 'diff' ? (
                    <FileDiff className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  ) : tab.kind === 'settings' ? (
                    <Settings className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  ) : tab.kind === 'welcome' ? (
                    <Home className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  ) : tab.kind === 'browser' ? (
                    <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  ) : meta ? (
                    <span
                      className="font-mono-code text-[9px] font-semibold shrink-0"
                      style={{ color: meta.color }}
                    >
                      {meta.shortTag}
                    </span>
                  ) : null}
                  <span className="truncate whitespace-nowrap">{tab.title}</span>
                  {isDirty && (
                    <span
                      className="text-xs font-bold shrink-0"
                      style={{ color: 'var(--hce-warning)' }}
                      title="Unsaved changes"
                    >
                      ●
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                  aria-label={`Close ${tab.title}`}
                  className="mr-1.5 p-1 rounded opacity-70 hover:opacity-100 hover:bg-[var(--hce-surface-hover)] shrink-0"
                  style={{ color: 'var(--hce-text-muted)' }}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Breadcrumbs & File Actions */}
      {activeFile && (
        <div
          className="h-7 px-3 border-b flex items-center justify-between gap-3 text-[11px] shrink-0 select-none"
          style={{
            backgroundColor: 'var(--hce-bg)',
            borderColor: 'var(--hce-border)',
            color: 'var(--hce-text-muted)',
          }}
        >
          <div className="flex items-center gap-1.5 min-w-0 font-mono-code truncate">
            {activeFile.path.split('/').map((seg, idx, arr) => (
              <React.Fragment key={`${seg}-${idx}`}>
                <span
                  className="truncate"
                  style={{ color: idx === arr.length - 1 ? 'var(--hce-text)' : undefined }}
                >
                  {seg}
                </span>
                {idx < arr.length - 1 && <span aria-hidden="true">/</span>}
              </React.Fragment>
            ))}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isMarkdown && (
              <button
                type="button"
                onClick={() =>
                  setMarkdownPreviewMap((prev) => ({
                    ...prev,
                    [activeFile.path]: !prev[activeFile.path],
                  }))
                }
                className="px-2 py-0.5 rounded flex items-center gap-1 hover:bg-[var(--hce-surface)] transition-colors"
                style={{ color: showMdPreview ? 'var(--hce-accent)' : 'var(--hce-text-muted)' }}
              >
                {showMdPreview ? <Code2 className="w-3 h-3" /> : <BookOpen className="w-3 h-3" />}
                <span>{showMdPreview ? 'Source' : 'Preview'}</span>
              </button>
            )}

            {runConfig.supported && onRunFile && (
              <div className="relative flex items-center">
                {isTerminalRunning ? (
                  <button
                    type="button"
                    onClick={() => onStopRun?.()}
                    title="Stop running program in Terminal"
                    className="px-2 py-0.5 rounded flex items-center gap-1 text-white transition-opacity hover:opacity-90"
                    style={{ backgroundColor: 'var(--hce-danger)' }}
                  >
                    <Square className="w-2.5 h-2.5 fill-current" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <div className="flex items-center">
                    <button
                      type="button"
                      onClick={() => onRunFile(activeFile.path, activeCustomCmd)}
                      title={`Run: ${activeCustomCmd || runConfig.defaultCommand}`}
                      className="px-2 py-0.5 rounded-l flex items-center gap-1 text-white transition-opacity hover:opacity-90"
                      style={{ backgroundColor: 'var(--hce-accent)' }}
                    >
                      <Play className="w-3 h-3 fill-current" />
                      <span>Run</span>
                    </button>
                    <button
                      type="button"
                      aria-label="Run command options"
                      title="Choose run preset or custom command"
                      onClick={() => {
                        setCustomCmdDraft(activeCustomCmd || runConfig.defaultCommand);
                        setShowRunMenu((v) => !v);
                      }}
                      className="px-1 py-0.5 rounded-r border-l border-white/25 flex items-center text-white transition-opacity hover:opacity-90"
                      style={{ backgroundColor: 'var(--hce-accent)' }}
                    >
                      <ChevronDown className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {showRunMenu && !isTerminalRunning && (
                  <div
                    className="absolute right-0 top-full mt-1 w-80 rounded border shadow-lg z-40 p-2 space-y-1.5"
                    style={{
                      backgroundColor: 'var(--hce-chrome)',
                      borderColor: 'var(--hce-border)',
                      color: 'var(--hce-text)',
                    }}
                  >
                    <div className="text-[10px] font-semibold uppercase tracking-wider px-1" style={{ color: 'var(--hce-text-muted)' }}>
                      Run Configurations
                    </div>
                    {runConfig.presets.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          onSetCustomRunCommand?.(activeFile.path, preset.command);
                          setShowRunMenu(false);
                          onRunFile(activeFile.path, preset.command);
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-[var(--hce-surface)] transition-colors"
                      >
                        <div className="text-[11px] font-medium">{preset.label}</div>
                        <div className="text-[10px] font-mono-code truncate" style={{ color: 'var(--hce-text-muted)' }}>
                          {preset.command}
                        </div>
                      </button>
                    ))}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const trimmed = customCmdDraft.trim();
                        if (!trimmed) return;
                        onSetCustomRunCommand?.(activeFile.path, trimmed);
                        setShowRunMenu(false);
                        onRunFile(activeFile.path, trimmed);
                      }}
                      className="pt-1.5 border-t space-y-1"
                      style={{ borderColor: 'var(--hce-border)' }}
                    >
                      <label className="block text-[10px]" style={{ color: 'var(--hce-text-muted)' }}>
                        Custom Run Command
                      </label>
                      <div className="flex items-center gap-1">
                        <input
                          type="text"
                          value={customCmdDraft}
                          onChange={(e) => setCustomCmdDraft(e.target.value)}
                          placeholder={runConfig.defaultCommand}
                          className="flex-1 min-w-0 px-2 py-1 rounded border text-[11px] font-mono-code outline-none"
                          style={{
                            backgroundColor: 'var(--hce-surface)',
                            borderColor: 'var(--hce-border)',
                            color: 'var(--hce-text)',
                          }}
                        />
                        <button
                          type="submit"
                          className="px-2 py-1 rounded text-[11px] text-white shrink-0"
                          style={{ backgroundColor: 'var(--hce-accent)' }}
                        >
                          Run
                        </button>
                      </div>
                    </form>
                  </div>
                )}
              </div>
            )}

            <button
              type="button"
              onClick={() => onFormatFile(activeFile.path)}
              title="Format Document (Shift+Alt+F)"
              className="px-2 py-0.5 rounded flex items-center gap-1 hover:bg-[var(--hce-surface)] transition-colors"
            >
              <Sparkles className="w-3 h-3" />
              <span>Format</span>
            </button>

            <button
              type="button"
              onClick={() => onSaveFile(activeFile.path)}
              title="Save File (Ctrl+S)"
              className="px-2 py-0.5 rounded flex items-center gap-1 hover:bg-[var(--hce-surface)] transition-colors"
              style={{
                color:
                  activeFile.content !== activeFile.originalContent
                    ? 'var(--hce-accent)'
                    : 'var(--hce-text-muted)',
              }}
            >
              <Save className="w-3 h-3" />
              <span>Save</span>
            </button>
          </div>
        </div>
      )}

      {/* Body */}
      {!activeTab || activeTab.kind === 'welcome' ? (
        <WelcomeTab
          onNewFile={onNewFile}
          onNewFolder={onNewFolder}
          onOpenLocalFolder={onOpenLocalFolder}
          onCloneRepo={onCloneRepo}
          onOpenCommandPalette={onOpenCommandPalette}
          onFocusAgent={onFocusAgent}
          onToggleTerminal={onToggleTerminal}
        />
      ) : activeTab.kind === 'diff' ? (
        <DiffViewer
          title={activeTab.diffLabel || activeTab.title}
          originalText={activeTab.diffOriginal ?? ''}
          modifiedText={activeTab.diffModified ?? ''}
        />
      ) : activeTab.kind === 'settings' ? (
        <SettingsTab
          settings={settings}
          onUpdateSettings={onUpdateSettings}
          onCloseWorkspace={onCloseWorkspace}
        />
      ) : activeTab.kind === 'browser' ? (
        <IntegratedBrowser
          files={Object.values(files)}
          activeFilePath={activeFile?.path ?? null}
          previewSession={previewSession}
        />
      ) : activeFile ? (
        showMdPreview ? (
          <div
            className="flex-1 min-h-0 overflow-y-auto p-6"
            style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
          >
            <div className="max-w-3xl">{renderSimpleMarkdown(activeFile.content)}</div>
          </div>
        ) : (
          <CodeMirrorEditor
            filePath={activeFile.path}
            content={activeFile.content}
            language={activeFile.language}
            settings={settings}
            jumpTarget={jumpTarget}
            searchTriggerNonce={isFocused ? searchTriggerNonce : 0}
            pythonIntelliSense={pythonExtensionEnabled}
            workspaceSummary={Object.keys(files).slice(0, 40).join(', ')}
            onChange={(nextVal) => onChangeFileContent(activeFile.path, nextVal)}
            onCursorChange={onCursorChange}
            onSave={() => onSaveFile(activeFile.path)}
          />
        )
      ) : (
        <div className="p-6 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
          File "{activeTab.path}" is no longer in the workspace.
        </div>
      )}
    </div>
  );
};
