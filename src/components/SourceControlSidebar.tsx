import React, { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  GitBranch,
  GitCommitHorizontal,
  Link2,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  UserCircle2,
} from 'lucide-react';
import type { CommitSnapshot, GitAccount, WorkspaceFile } from '../types/ide';

export interface GitRemoteMeta {
  repoUrl: string;
  branch: string;
  headCommit?: string;
  headMessage?: string;
}

interface SourceControlSidebarProps {
  hasWorkspace: boolean;
  files: Record<string, WorkspaceFile>;
  stagedPaths: string[];
  commits: CommitSnapshot[];
  gitRemote: GitRemoteMeta | null;
  gitAccount: GitAccount | null;
  isPulling: boolean;
  isPushing: boolean;
  onOpenDiff: (path: string) => void;
  onStageFile: (path: string) => void;
  onUnstageFile: (path: string) => void;
  onStageAll: () => void;
  onUnstageAll: () => void;
  onDiscardChange: (path: string) => void;
  onCommitChanges: (message: string) => void;
  onPushToGitHub: (commitMessage?: string, overrideRepoUrl?: string, overrideBranch?: string) => void;
  onCloneRepo: () => void;
  onPullRepo: () => void;
  onOpenAccounts: () => void;
}

export const SourceControlSidebar: React.FC<SourceControlSidebarProps> = ({
  hasWorkspace,
  files,
  stagedPaths,
  commits,
  gitRemote,
  gitAccount,
  isPulling,
  isPushing,
  onOpenDiff,
  onStageFile,
  onUnstageFile,
  onStageAll,
  onUnstageAll,
  onDiscardChange,
  onCommitChanges,
  onPushToGitHub,
  onCloneRepo,
  onPullRepo,
  onOpenAccounts,
}) => {
  const [commitMessage, setCommitMessage] = useState('');
  const [showRemoteForm, setShowRemoteForm] = useState(false);
  const [manualRepoUrl, setManualRepoUrl] = useState('');
  const [manualBranch, setManualBranch] = useState('main');

  const changedFiles = Object.values(files)
    .filter((f) => f.content !== f.originalContent)
    .sort((a, b) => a.path.localeCompare(b.path));

  const stagedSet = new Set(stagedPaths);
  const stagedFiles = changedFiles.filter((f) => stagedSet.has(f.path));
  const unstagedFiles = changedFiles.filter((f) => !stagedSet.has(f.path));
  const pendingPushCount = commits.filter((c) => !c.pushed).length;

  const handleCommit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!commitMessage.trim() || changedFiles.length === 0) return;
    onCommitChanges(commitMessage.trim());
    setCommitMessage('');
  };

  const handlePushClick = () => {
    if (!gitAccount) {
      onOpenAccounts();
      return;
    }
    if (!gitRemote?.repoUrl) {
      setShowRemoteForm(true);
      return;
    }
    onPushToGitHub(commitMessage.trim() || undefined);
    if (changedFiles.length > 0 && commitMessage.trim()) {
      setCommitMessage('');
    }
  };

  const handleRemotePushSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualRepoUrl.trim()) return;
    onPushToGitHub(commitMessage.trim() || undefined, manualRepoUrl.trim(), manualBranch.trim() || 'main');
    setShowRemoteForm(false);
    setCommitMessage('');
  };

  return (
    <div className="h-full flex flex-col select-none">
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--hce-text-muted)' }}>
          Source Control
        </span>
        <div className="flex items-center gap-1.5">
          <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
            {changedFiles.length} changed
          </span>
        </div>
      </div>

      {/* GitHub Account Bar */}
      <div
        className="px-2.5 py-2 border-b flex items-center justify-between gap-2 text-[11px] shrink-0"
        style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)' }}
      >
        {gitAccount ? (
          <button
            type="button"
            onClick={onOpenAccounts}
            className="flex items-center gap-1.5 min-w-0 hover:opacity-80"
          >
            <UserCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-success)' }} />
            <span className="truncate font-medium">@{gitAccount.login}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onOpenAccounts}
            className="flex items-center gap-1.5 font-medium hover:underline"
            style={{ color: 'var(--hce-accent)' }}
          >
            <UserCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>Sign in to GitHub to Push</span>
          </button>
        )}
        {gitRemote && (
          <span
            className="px-1.5 py-0.5 rounded font-mono-code text-[10px] shrink-0"
            style={{ backgroundColor: 'var(--hce-accent-soft)', color: 'var(--hce-accent)' }}
          >
            {gitRemote.branch}
          </span>
        )}
      </div>

      {/* Connected Remote */}
      {gitRemote && (
        <div
          className="p-2.5 border-b space-y-2 shrink-0"
          style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-bg)' }}
        >
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="font-semibold truncate" title={gitRemote.repoUrl}>
              {gitRemote.repoUrl.replace(/^https:\/\/github\.com\//, '')}
            </span>
          </div>
          {gitRemote.headCommit && (
            <div
              className="font-mono-code text-[10px] truncate"
              style={{ color: 'var(--hce-text-muted)' }}
              title={gitRemote.headMessage || ''}
            >
              {gitRemote.headCommit} {gitRemote.headMessage ? `· ${gitRemote.headMessage}` : ''}
            </div>
          )}
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onPullRepo}
              disabled={isPulling || isPushing}
              className="py-1.5 px-2 rounded border text-[11px] font-medium flex items-center justify-center gap-1 hover:bg-[var(--hce-surface-hover)] disabled:opacity-50"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
            >
              {isPulling ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowDown className="w-3 h-3" />}
              <span>Pull</span>
            </button>
            <button
              type="button"
              onClick={handlePushClick}
              disabled={isPushing || isPulling}
              className="py-1.5 px-2 rounded text-[11px] font-medium text-white flex items-center justify-center gap-1 disabled:opacity-50"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              {isPushing ? <Loader2 className="w-3 h-3 animate-spin" /> : <ArrowUp className="w-3 h-3" />}
              <span>
                {isPushing
                  ? 'Pushing...'
                  : pendingPushCount > 0
                    ? `Push (${pendingPushCount})`
                    : 'Push'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Commit & Push Controls */}
      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--hce-border)' }}>
        <form onSubmit={handleCommit} className="space-y-2">
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Message (Ctrl+Enter to commit)..."
            aria-label="Commit message"
            className="w-full px-2.5 py-1.5 text-xs rounded border outline-none"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text)',
            }}
          />
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              disabled={!commitMessage.trim() || changedFiles.length === 0}
              className="flex-1 py-1.5 rounded text-xs font-medium text-white flex items-center justify-center gap-1.5 disabled:opacity-40 transition-opacity"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              <Check className="w-3.5 h-3.5" />
              <span>
                Commit {stagedFiles.length > 0 ? `(${stagedFiles.length})` : changedFiles.length > 0 ? `All (${changedFiles.length})` : ''}
              </span>
            </button>

            {!gitRemote && (
              <button
                type="button"
                onClick={handlePushClick}
                disabled={isPushing}
                title="Push workspace to GitHub"
                className="px-2.5 py-1.5 rounded border text-xs font-medium flex items-center gap-1 hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
              >
                {isPushing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ArrowUp className="w-3.5 h-3.5" />}
                <span>Push</span>
              </button>
            )}
          </div>
        </form>

        {showRemoteForm && !gitRemote && (
          <form
            onSubmit={handleRemotePushSubmit}
            className="p-2 rounded border space-y-2"
            style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
          >
            <div className="flex items-center gap-1.5 text-[11px] font-medium">
              <Link2 className="w-3 h-3" style={{ color: 'var(--hce-accent)' }} />
              <span>Target GitHub Repository</span>
            </div>
            <input
              type="text"
              value={manualRepoUrl}
              onChange={(e) => setManualRepoUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
              className="w-full px-2 py-1 rounded border text-[11px] font-mono-code outline-none"
              style={{ backgroundColor: 'var(--hce-surface)', borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
            />
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={manualBranch}
                onChange={(e) => setManualBranch(e.target.value)}
                placeholder="main"
                className="w-24 px-2 py-1 rounded border text-[11px] font-mono-code outline-none"
                style={{ backgroundColor: 'var(--hce-surface)', borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
              />
              <button
                type="submit"
                disabled={!manualRepoUrl.trim() || isPushing}
                className="flex-1 py-1 rounded text-[11px] font-medium text-white disabled:opacity-40"
                style={{ backgroundColor: 'var(--hce-accent)' }}
              >
                Push to Repo
              </button>
              <button
                type="button"
                onClick={() => setShowRemoteForm(false)}
                className="px-2 py-1 rounded border text-[11px]"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {!hasWorkspace && (
          <button
            type="button"
            onClick={onCloneRepo}
            className="w-full py-1.5 rounded border text-xs font-medium flex items-center justify-center gap-1.5 hover:bg-[var(--hce-surface-hover)] transition-colors"
            style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
          >
            <GitBranch className="w-3.5 h-3.5" style={{ color: 'var(--hce-accent)' }} />
            <span>Clone GitHub Repository...</span>
          </button>
        )}
      </div>

      {/* Staged & Unstaged Changes */}
      <div className="flex-1 overflow-y-auto">
        {stagedFiles.length > 0 && (
          <div>
            <div className="px-3 py-1.5 flex items-center justify-between text-[11px] font-semibold" style={{ color: 'var(--hce-text-muted)' }}>
              <span>Staged Changes ({stagedFiles.length})</span>
              <button
                type="button"
                onClick={onUnstageAll}
                title="Unstage All Changes"
                className="p-0.5 rounded hover:bg-[var(--hce-surface-hover)]"
              >
                <Minus className="w-3.5 h-3.5" />
              </button>
            </div>
            {stagedFiles.map((file) => (
              <div
                key={`staged-${file.path}`}
                className="group flex items-center justify-between px-3 py-1.5 text-xs hover:bg-[var(--hce-surface-hover)]"
              >
                <button
                  type="button"
                  onClick={() => onOpenDiff(file.path)}
                  className="flex-1 min-w-0 text-left truncate"
                  style={{ color: 'var(--hce-text)' }}
                >
                  {file.path}
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => onUnstageFile(file.path)}
                    aria-label={`Unstage ${file.path}`}
                    title="Unstage Changes"
                    className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--hce-surface)]"
                    style={{ color: 'var(--hce-text-muted)' }}
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <span className="font-mono-code text-[11px] font-semibold" style={{ color: 'var(--hce-success)' }}>
                    M
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="px-3 py-1.5 flex items-center justify-between text-[11px] font-semibold" style={{ color: 'var(--hce-text-muted)' }}>
          <span>Changes ({unstagedFiles.length})</span>
          {unstagedFiles.length > 0 && (
            <button
              type="button"
              onClick={onStageAll}
              title="Stage All Changes"
              className="p-0.5 rounded hover:bg-[var(--hce-surface-hover)]"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        {unstagedFiles.length === 0 && stagedFiles.length === 0 ? (
          <div className="px-3 pb-3 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            Working tree clean. Edit a file or approve an AI Agent patch to see tracked changes.
          </div>
        ) : (
          unstagedFiles.map((file) => (
            <div
              key={file.path}
              className="group flex items-center justify-between px-3 py-1.5 text-xs hover:bg-[var(--hce-surface-hover)]"
            >
              <button
                type="button"
                onClick={() => onOpenDiff(file.path)}
                className="flex-1 min-w-0 text-left truncate"
                style={{ color: 'var(--hce-text)' }}
              >
                {file.path}
              </button>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => onStageFile(file.path)}
                  aria-label={`Stage ${file.path}`}
                  title="Stage Changes"
                  className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--hce-surface)]"
                  style={{ color: 'var(--hce-text-muted)' }}
                >
                  <Plus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => onDiscardChange(file.path)}
                  aria-label={`Discard changes in ${file.path}`}
                  title="Discard Changes"
                  className="p-1 rounded opacity-0 group-hover:opacity-100 hover:bg-[var(--hce-surface)]"
                  style={{ color: 'var(--hce-text-muted)' }}
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
                <span className="font-mono-code text-[11px] font-semibold" style={{ color: 'var(--hce-warning)' }}>
                  M
                </span>
              </div>
            </div>
          ))
        )}

        <div
          className="mt-2 px-3 py-1.5 flex items-center justify-between text-[11px] font-semibold border-t"
          style={{ color: 'var(--hce-text-muted)', borderColor: 'var(--hce-border)' }}
        >
          <span>Commits ({commits.length})</span>
          {gitRemote && (
            <button
              type="button"
              onClick={onPullRepo}
              title="Refresh from remote"
              className="p-0.5 rounded hover:bg-[var(--hce-surface-hover)]"
            >
              <RefreshCw className="w-3 h-3" />
            </button>
          )}
        </div>
        {commits.length === 0 ? (
          <div className="px-3 pb-3 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            No commits recorded yet.
          </div>
        ) : (
          commits.map((c) => (
            <div key={c.id} className="px-3 py-1.5 text-xs flex items-start gap-2">
              <GitCommitHorizontal
                className="w-3.5 h-3.5 mt-0.5 shrink-0"
                style={{ color: c.pushed ? 'var(--hce-success)' : 'var(--hce-accent)' }}
              />
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.message}</div>
                <div className="font-mono-code text-[10px]" style={{ color: 'var(--hce-text-muted)' }}>
                  {c.commitHash ? `${c.commitHash} · ` : ''}
                  {c.filesCount} files · {c.pushed ? 'Pushed' : 'Local'}
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
