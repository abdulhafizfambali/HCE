import React, { useState } from 'react';
import {
  Bot,
  Command,
  FilePlus,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Terminal,
} from 'lucide-react';

interface WelcomeTabProps {
  onNewFile: () => void;
  onNewFolder: (folderPath: string) => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
  onOpenCommandPalette: () => void;
  onFocusAgent: () => void;
  onToggleTerminal: () => void;
}

export const WelcomeTab: React.FC<WelcomeTabProps> = ({
  onNewFile,
  onNewFolder,
  onOpenLocalFolder,
  onCloneRepo,
  onOpenCommandPalette,
  onFocusAgent,
  onToggleTerminal,
}) => {
  const [isCreatingFolder, setIsCreatingFolder] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);

  const handleFolderSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = folderName.trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned) {
      setFolderError('Enter a folder name.');
      return;
    }
    onNewFolder(cleaned);
    setFolderName('');
    setFolderError(null);
    setIsCreatingFolder(false);
  };

  return (
    <div
      className="flex-1 min-h-0 flex items-center justify-center p-6 md:p-8 overflow-y-auto"
      style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
    >
      <div className="w-full max-w-2xl space-y-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Hafiz Code Editor (HCE)</h1>
          <p className="mt-1 text-xs md:text-sm" style={{ color: 'var(--hce-text-muted)' }}>
            Lightweight polyglot code editor with fast syntax highlighting, rich extensions & full terminal capabilities, GitHub Source Control, and autonomous AI coding agent. Created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University.
          </p>
        </div>

        {/* Start Actions Grid */}
        <div className="space-y-3">
          <div
            className="text-[11px] font-semibold uppercase tracking-wider"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            Quick Actions
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={onOpenLocalFolder}
              className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <FolderOpen className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <div>
                <div className="text-xs font-semibold">Open Folder...</div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  Mount a local project directory from disk
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={onCloneRepo}
              className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <GitBranch className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <div>
                <div className="text-xs font-semibold">Clone GitHub Repository...</div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  Clone any GitHub repository into HCE
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={onNewFile}
              className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <FilePlus className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <div>
                <div className="text-xs font-semibold">New File</div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  Create a source file in any language
                </div>
              </div>
            </button>

            {isCreatingFolder ? (
              <form
                onSubmit={handleFolderSubmit}
                className="p-3 rounded-md border flex flex-col gap-2"
                style={{
                  borderColor: 'var(--hce-accent)',
                  backgroundColor: 'var(--hce-surface)',
                }}
              >
                <div className="flex items-center gap-2">
                  <FolderPlus className="w-4 h-4 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  <input
                    autoFocus
                    type="text"
                    value={folderName}
                    onChange={(e) => {
                      setFolderName(e.target.value);
                      if (folderError) setFolderError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setIsCreatingFolder(false);
                        setFolderError(null);
                      }
                    }}
                    aria-label="New folder name"
                    placeholder="e.g. src or my-project"
                    className="flex-1 min-w-0 px-2 py-1 text-xs rounded border outline-none font-mono-code"
                    style={{
                      backgroundColor: 'var(--hce-bg)',
                      borderColor: folderError ? 'var(--hce-danger)' : 'var(--hce-border)',
                      color: 'var(--hce-text)',
                    }}
                  />
                </div>
                {folderError && (
                  <div className="text-[11px]" style={{ color: 'var(--hce-danger)' }}>
                    {folderError}
                  </div>
                )}
                <div className="flex items-center justify-end gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsCreatingFolder(false);
                      setFolderError(null);
                    }}
                    className="px-2 py-0.5 rounded text-[11px] hover:bg-[var(--hce-surface-hover)]"
                    style={{ color: 'var(--hce-text-muted)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-2.5 py-0.5 rounded text-[11px] font-medium text-white"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  >
                    Create
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setIsCreatingFolder(true);
                  setFolderName('');
                  setFolderError(null);
                }}
                className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
                style={{ borderColor: 'var(--hce-border)' }}
              >
                <FolderPlus className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                <div>
                  <div className="text-xs font-semibold">New Folder</div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                    Create a new folder in the workspace
                  </div>
                </div>
              </button>
            )}

            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <Command className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <div>
                <div className="text-xs font-semibold">Quick Open & Commands</div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  Press Ctrl+K or Ctrl+P anytime
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={onFocusAgent}
              className="p-3.5 rounded-md border text-left hover:bg-[var(--hce-surface)] transition-colors flex items-start gap-3"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              <Bot className="w-4 h-4 mt-0.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <div>
                <div className="text-xs font-semibold">Ask HCE AI Agent</div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  Build, verify & edit projects autonomously
                </div>
              </div>
            </button>
          </div>
        </div>

        <div
          className="pt-3 border-t flex items-center justify-between text-xs"
          style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
        >
          <span>Open a folder or create a file to start editing</span>
          <button
            type="button"
            onClick={onToggleTerminal}
            className="flex items-center gap-1.5 hover:text-[var(--hce-text)]"
          >
            <Terminal className="w-3.5 h-3.5" />
            <span>Open Terminal</span>
          </button>
        </div>
      </div>
    </div>
  );
};
