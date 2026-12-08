import React from 'react';
import { AlertCircle, AlertTriangle, GitBranch, Globe, Sparkles } from 'lucide-react';
import type { LanguageId, ThemeId } from '../types/ide';
import { ALL_LANGUAGES, getLanguageMeta } from '../utils/languageRegistry';

interface StatusBarProps {
  workspaceName: string;
  isLocalFolder: boolean;
  errorCount: number;
  warningCount: number;
  portsCount: number;
  liveServerActive: boolean;
  cursorLine: number;
  cursorColumn: number;
  tabSize: number;
  activeLanguage: LanguageId | null;
  activeTheme: ThemeId;
  inlineAiCompletion: boolean;
  onClickProblems: () => void;
  onClickPorts: () => void;
  onChangeLanguage: (lang: LanguageId) => void;
  onCycleTheme: () => void;
  onToggleInlineCompletion: () => void;
  onOpenBrowserPreview: () => void;
}

const THEME_LABELS: Record<ThemeId, string> = {
  obsidian: 'Obsidian',
  'tokyo-night': 'Tokyo Night',
  'nordic-light': 'Nordic Light',
  'warm-paper': 'Warm Paper',
  dracula: 'Dracula',
  'github-dark': 'GitHub Dark',
  'one-dark-pro': 'One Dark Pro',
};

export const StatusBar: React.FC<StatusBarProps> = ({
  workspaceName,
  isLocalFolder,
  errorCount,
  warningCount,
  portsCount,
  liveServerActive,
  cursorLine,
  cursorColumn,
  tabSize,
  activeLanguage,
  activeTheme,
  inlineAiCompletion,
  onClickProblems,
  onClickPorts,
  onChangeLanguage,
  onCycleTheme,
  onToggleInlineCompletion,
  onOpenBrowserPreview,
}) => {
  const langMeta = activeLanguage ? getLanguageMeta(activeLanguage) : null;

  return (
    <footer
      className="h-6 px-3 border-t flex items-center justify-between text-[11px] select-none shrink-0"
      style={{
        backgroundColor: 'var(--hce-chrome)',
        borderColor: 'var(--hce-border)',
        color: 'var(--hce-text-muted)',
      }}
    >
      <div className="flex items-center gap-4 min-w-0">
        <span className="flex items-center gap-1.5 font-medium truncate" style={{ color: 'var(--hce-text)' }}>
          <GitBranch className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-accent)' }} />
          {workspaceName ? (
            <>
              <span>main</span>
              <span className="opacity-60">·</span>
              <span className="truncate">{isLocalFolder ? `${workspaceName} (Local)` : workspaceName}</span>
            </>
          ) : (
            <span className="truncate" style={{ color: 'var(--hce-text-muted)' }}>No Folder Open</span>
          )}
        </span>

        <button
          type="button"
          onClick={onClickProblems}
          aria-label="Open Problems Panel"
          className="flex items-center gap-2.5 hover:text-[var(--hce-text)] transition-colors font-mono-code"
        >
          <span className="flex items-center gap-1">
            <AlertCircle className="w-3 h-3" style={{ color: errorCount > 0 ? 'var(--hce-danger)' : undefined }} />
            <span>{errorCount}</span>
          </span>
          <span className="flex items-center gap-1">
            <AlertTriangle className="w-3 h-3" style={{ color: warningCount > 0 ? 'var(--hce-warning)' : undefined }} />
            <span>{warningCount}</span>
          </span>
        </button>

        <button
          type="button"
          onClick={onClickPorts}
          aria-label="Open Ports Panel"
          title="Open Ports Panel"
          className="hidden sm:flex items-center gap-1 hover:text-[var(--hce-text)] transition-colors font-mono-code"
        >
          <Globe className="w-3 h-3" />
          <span>Ports: {portsCount}</span>
        </button>
      </div>

      <div className="flex items-center gap-4 shrink-0 font-mono-code">
        {langMeta && (
          <>
            <span>
              Ln {cursorLine}, Col {cursorColumn}
            </span>
            <span className="hidden sm:inline">Spaces: {tabSize}</span>
            <span className="hidden md:inline">UTF-8</span>
            <select
              aria-label="Select Editor Language Mode"
              value={langMeta.id}
              onChange={(e) => onChangeLanguage(e.target.value as LanguageId)}
              className="bg-transparent outline-none cursor-pointer hover:text-[var(--hce-text)] font-sans text-[11px]"
              style={{ color: 'var(--hce-text)' }}
            >
              {ALL_LANGUAGES.map((l) => (
                <option key={l.id} value={l.id} style={{ backgroundColor: '#161b22', color: '#e6edf3' }}>
                  {l.label}
                </option>
              ))}
            </select>
          </>
        )}

        <button
          type="button"
          onClick={onOpenBrowserPreview}
          title="Go Live - Open Integrated Browser Preview (Port 5500)"
          className="flex items-center gap-1.5 px-2 py-0.5 rounded hover:bg-[var(--hce-surface)] text-[var(--hce-accent)] font-sans font-medium transition-colors"
        >
          <Globe className="w-3 h-3" />
          <span>{liveServerActive ? 'Port : 5500' : 'Go Live · 5500'}</span>
        </button>

        <button
          type="button"
          onClick={onToggleInlineCompletion}
          aria-pressed={inlineAiCompletion}
          title="Toggle Inline AI Code Completions (Alt+\\ to trigger manually)"
          className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--hce-surface)] transition-colors font-sans"
          style={{
            color: inlineAiCompletion ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
          }}
        >
          <Sparkles className="w-3 h-3" />
          <span>{inlineAiCompletion ? 'AI Inline: On' : 'AI Inline: Off'}</span>
        </button>

        <button
          type="button"
          onClick={onCycleTheme}
          title="Switch Color Theme"
          className="hover:text-[var(--hce-text)] transition-colors font-sans"
        >
          Theme: {THEME_LABELS[activeTheme]}
        </button>
      </div>
    </footer>
  );
};
