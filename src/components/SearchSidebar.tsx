import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Regex,
  Replace,
  ReplaceAll,
  Search,
  WholeWord,
} from 'lucide-react';
import type { WorkspaceFile } from '../types/ide';
import { searchWorkspaceFiles } from '../utils/workspaceSearch';

interface SearchSidebarProps {
  files: Record<string, WorkspaceFile>;
  focusNonce?: number;
  initialShowReplace?: boolean;
  onJumpToLocation: (path: string, line: number, column: number) => void;
  onReplaceAllInWorkspace: (
    query: string,
    replacement: string,
    options: { caseSensitive: boolean; wholeWord: boolean; useRegex: boolean }
  ) => number;
}

export const SearchSidebar: React.FC<SearchSidebarProps> = ({
  files,
  focusNonce = 0,
  initialShowReplace = false,
  onJumpToLocation,
  onReplaceAllInWorkspace,
}) => {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [showReplace, setShowReplace] = useState(initialShowReplace);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [replaceNotice, setReplaceNotice] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (initialShowReplace) {
      setShowReplace(true);
    }
  }, [initialShowReplace]);

  useEffect(() => {
    if (focusNonce > 0) {
      if (initialShowReplace) setShowReplace(true);
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    }
  }, [focusNonce, initialShowReplace]);

  const results = useMemo(() => {
    if (!query.trim()) return [];
    return searchWorkspaceFiles(files, query, {
      caseSensitive,
      wholeWord,
      useRegex,
      maxResultsPerFile: 40,
    });
  }, [files, query, caseSensitive, wholeWord, useRegex]);

  const totalMatches = useMemo(
    () => results.reduce((acc, g) => acc + g.matches.length, 0),
    [results]
  );

  const handleReplaceAll = () => {
    if (!query.trim() || totalMatches === 0) return;
    const replacedCount = onReplaceAllInWorkspace(query, replacement, {
      caseSensitive,
      wholeWord,
      useRegex,
    });
    setReplaceNotice(`Replaced ${replacedCount} occurrence${replacedCount === 1 ? '' : 's'}`);
    setTimeout(() => setReplaceNotice(null), 2500);
  };

  return (
    <div className="h-full flex flex-col select-none">
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--hce-text-muted)' }}>
          Search
        </span>
        {query.trim() && (
          <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
            {totalMatches} in {results.length} files
          </span>
        )}
      </div>

      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--hce-border)' }}>
        <div className="flex items-start gap-1">
          <button
            type="button"
            onClick={() => setShowReplace((v) => !v)}
            aria-label="Toggle Replace"
            aria-expanded={showReplace}
            title="Toggle Replace (Ctrl+Shift+H)"
            className="mt-1 p-1 rounded hover:bg-[var(--hce-surface-hover)] shrink-0"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            {showReplace ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
          </button>

          <div className="flex-1 min-w-0 space-y-1.5">
            <div
              className="flex items-center gap-1.5 px-2 py-1 rounded border"
              style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
            >
              <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search across all project files..."
                aria-label="Global workspace search"
                dir="auto"
                className="w-full bg-transparent text-xs outline-none"
                style={{ color: 'var(--hce-text)' }}
              />
            </div>

            {showReplace && (
              <div className="flex items-center gap-1.5">
                <div
                  className="flex-1 flex items-center gap-1.5 px-2 py-1 rounded border min-w-0"
                  style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
                >
                  <Replace className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
                  <input
                    type="text"
                    value={replacement}
                    onChange={(e) => setReplacement(e.target.value)}
                    placeholder="Replace..."
                    aria-label="Replace in workspace"
                    dir="auto"
                    className="w-full bg-transparent text-xs outline-none"
                    style={{ color: 'var(--hce-text)' }}
                  />
                </div>
                <button
                  type="button"
                  onClick={handleReplaceAll}
                  disabled={!query.trim() || totalMatches === 0}
                  title="Replace All in Workspace"
                  aria-label="Replace All"
                  className="p-1.5 rounded border hover:bg-[var(--hce-surface-hover)] disabled:opacity-40 shrink-0"
                  style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
                >
                  <ReplaceAll className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center justify-between gap-1 pl-6">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setCaseSensitive((v) => !v)}
              aria-pressed={caseSensitive}
              aria-label="Match Case"
              title="Match Case"
              className="px-2 py-1 rounded text-xs flex items-center gap-1 border transition-colors"
              style={{
                borderColor: caseSensitive ? 'var(--hce-accent)' : 'var(--hce-border)',
                backgroundColor: caseSensitive ? 'var(--hce-accent-soft)' : 'transparent',
                color: caseSensitive ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
              }}
            >
              <CaseSensitive className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setWholeWord((v) => !v)}
              aria-pressed={wholeWord}
              aria-label="Match Whole Word"
              title="Match Whole Word"
              className="px-2 py-1 rounded text-xs flex items-center gap-1 border transition-colors"
              style={{
                borderColor: wholeWord ? 'var(--hce-accent)' : 'var(--hce-border)',
                backgroundColor: wholeWord ? 'var(--hce-accent-soft)' : 'transparent',
                color: wholeWord ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
              }}
            >
              <WholeWord className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setUseRegex((v) => !v)}
              aria-pressed={useRegex}
              aria-label="Use Regular Expression (regexp)"
              title="Use Regular Expression (regexp) — pattern search e.g. ^import.* or \d+"
              className="px-2 py-1 rounded text-xs flex items-center gap-1 border transition-colors"
              style={{
                borderColor: useRegex ? 'var(--hce-accent)' : 'var(--hce-border)',
                backgroundColor: useRegex ? 'var(--hce-accent-soft)' : 'transparent',
                color: useRegex ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
              }}
            >
              <Regex className="w-3.5 h-3.5" />
            </button>
          </div>

          {replaceNotice && (
            <span className="text-[11px]" style={{ color: 'var(--hce-success)' }}>
              {replaceNotice}
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto py-1">
        {!query.trim() ? (
          <div className="p-4 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            Enter a term or regex to search across every file in the workspace. Press Ctrl+H to Find & Replace.
          </div>
        ) : results.length === 0 ? (
          <div className="p-4 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            No matches found for "{query}".
          </div>
        ) : (
          results.map((group) => (
            <div key={group.path} className="mb-2">
              <div
                className="px-3 py-1 text-xs font-medium flex items-center justify-between"
                style={{ color: 'var(--hce-text)' }}
              >
                <span className="truncate">{group.path}</span>
                <span className="font-mono-code text-[10px] shrink-0" style={{ color: 'var(--hce-text-muted)' }}>
                  {group.matches.length}
                </span>
              </div>
              {group.matches.map((m, idx) => (
                <button
                  key={`${group.path}:${m.line}:${m.column}:${idx}`}
                  type="button"
                  onClick={() => onJumpToLocation(group.path, m.line, m.column)}
                  className="w-full px-4 py-1 text-left text-[11px] font-mono-code flex items-baseline gap-2 hover:bg-[var(--hce-surface-hover)] transition-colors"
                  style={{ color: 'var(--hce-text-muted)' }}
                >
                  <span className="shrink-0 opacity-70">{m.line}:</span>
                  <span className="truncate">{m.lineText.trim()}</span>
                </button>
              ))}
            </div>
          ))
        )}
      </div>
    </div>
  );
};
