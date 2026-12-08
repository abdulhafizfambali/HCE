import React, { useEffect, useMemo, useState } from 'react';
import { Command, FileCode2, Search } from 'lucide-react';
import type { WorkspaceFile } from '../types/ide';
import { fuzzyFilterPaths } from '../utils/workspaceSearch';
import { getLanguageMeta } from '../utils/languageRegistry';

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteModalProps {
  isOpen: boolean;
  files: Record<string, WorkspaceFile>;
  commands: PaletteCommand[];
  onClose: () => void;
  onOpenFile: (path: string) => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  isOpen,
  files,
  commands,
  onClose,
  onOpenFile,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
    }
  }, [isOpen]);

  const isCommandMode = query.startsWith('>');

  const items = useMemo(() => {
    if (isCommandMode) {
      const cmdQuery = query.slice(1).trim().toLowerCase();
      return commands
        .filter((c) => !cmdQuery || c.label.toLowerCase().includes(cmdQuery))
        .map((c) => ({ type: 'command' as const, id: c.id, label: c.label, shortcut: c.shortcut, run: c.run }));
    }

    const matchedPaths = fuzzyFilterPaths(Object.keys(files), query);
    const fileItems = matchedPaths.slice(0, 12).map((p) => ({
      type: 'file' as const,
      id: p,
      label: p,
      language: files[p].language,
      run: () => onOpenFile(p),
    }));

    const cmdMatches = query.trim()
      ? commands
          .filter((c) => c.label.toLowerCase().includes(query.trim().toLowerCase()))
          .slice(0, 5)
          .map((c) => ({ type: 'command' as const, id: c.id, label: c.label, shortcut: c.shortcut, run: c.run }))
      : [];

    return [...fileItems, ...cmdMatches];
  }, [isCommandMode, query, commands, files, onOpenFile]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  if (!isOpen) return null;

  const executeSelected = (idx: number) => {
    const item = items[idx];
    if (!item) return;
    onClose();
    item.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-16 bg-black/55 px-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Quick Open and Command Palette"
    >
      <div
        className="w-full max-w-xl rounded-lg border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text)',
        }}
      >
        <div
          className="px-3 py-2.5 border-b flex items-center gap-2"
          style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-bg)' }}
        >
          <Search className="w-4 h-4 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
          <input
            autoFocus
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                executeSelected(selectedIndex);
              }
            }}
            placeholder="Type a file name to open, or '>' for commands..."
            aria-label="Command palette search"
            dir="auto"
            className="w-full bg-transparent text-xs outline-none font-mono-code"
          />
        </div>

        <div className="max-h-80 overflow-y-auto py-1">
          {items.length === 0 ? (
            <div className="p-4 text-xs text-center" style={{ color: 'var(--hce-text-muted)' }}>
              No matching files or commands.
            </div>
          ) : (
            items.map((item, idx) => {
              const selected = idx === selectedIndex;
              return (
                <button
                  key={`${item.type}:${item.id}`}
                  type="button"
                  onClick={() => executeSelected(idx)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className="w-full px-3 py-2 text-left text-xs flex items-center justify-between gap-3 transition-colors"
                  style={{
                    backgroundColor: selected ? 'var(--hce-accent-soft)' : 'transparent',
                  }}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    {item.type === 'file' ? (
                      <FileCode2
                        className="w-3.5 h-3.5 shrink-0"
                        style={{ color: getLanguageMeta(item.language).color }}
                      />
                    ) : (
                      <Command className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                    )}
                    <span className="truncate font-mono-code">{item.label}</span>
                  </div>
                  {'shortcut' in item && item.shortcut && (
                    <span
                      className="font-mono-code text-[11px] shrink-0"
                      style={{ color: 'var(--hce-text-muted)' }}
                    >
                      {item.shortcut}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
