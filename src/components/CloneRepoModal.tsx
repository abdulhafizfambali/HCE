import React, { useEffect, useMemo, useState } from 'react';
import {
  FolderDown,
  FolderOpen,
  GitBranch,
  Globe,
  HardDrive,
  KeyRound,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  UserCircle2,
  X,
} from 'lucide-react';
import type { GitAccount } from '../types/ide';
import { hceFetch } from '../utils/apiClient';
import { supportsFileSystemAccess } from '../utils/localFsSync';

export type CloneDestination = 'disk' | 'workspace';

interface RemoteRepoItem {
  fullName: string;
  name: string;
  cloneUrl: string;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
  description: string;
  updatedAt: string;
}

interface CloneRepoModalProps {
  isOpen: boolean;
  isCloning: boolean;
  error: string | null;
  gitAccount: GitAccount | null;
  onClose: () => void;
  onOpenAccounts: () => void;
  onClone: (
    repoUrl: string,
    branch?: string,
    token?: string,
    destination?: CloneDestination
  ) => void;
}

function previewParsedGitHubRepo(
  rawInput: string,
  rawBranch: string
): { target: string; repoName: string; branchHint?: string } | null {
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.includes('..')) return null;

  const sshMatch = trimmed.match(
    /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i
  );
  if (sshMatch) {
    return {
      target: `https://github.com/${sshMatch[1]}/${sshMatch[2]}`,
      repoName: sshMatch[2],
      branchHint: rawBranch.trim() || undefined,
    };
  }

  let candidate = trimmed;
  if (!trimmed.includes('://')) {
    const cleanShort = trimmed.replace(/^github\.com\//i, '').replace(/\/+$/, '');
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(cleanShort)) {
      candidate = `https://github.com/${cleanShort}`;
    } else {
      return null;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
      return null;
    }
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length < 2) return null;
    const owner = segs[0];
    const repo = segs[1].replace(/\.git$/i, '');
    const urlBranch =
      (segs[2] === 'tree' || segs[2] === 'blob') && segs[3] ? segs[3] : undefined;
    return {
      target: `https://github.com/${owner}/${repo}`,
      repoName: repo,
      branchHint: rawBranch.trim() || urlBranch,
    };
  } catch {
    return null;
  }
}

export const CloneRepoModal: React.FC<CloneRepoModalProps> = ({
  isOpen,
  isCloning,
  error,
  gitAccount,
  onClose,
  onOpenAccounts,
  onClone,
}) => {
  const canPickDiskFolder = supportsFileSystemAccess();
  const [repoUrl, setRepoUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [token, setToken] = useState('');
  const [showPatInput, setShowPatInput] = useState(false);
  const [destination, setDestination] = useState<CloneDestination>(() =>
    canPickDiskFolder ? 'disk' : 'workspace'
  );

  const [userRepos, setUserRepos] = useState<RemoteRepoItem[]>([]);
  const [reposLoading, setReposLoading] = useState(false);
  const [reposError, setReposError] = useState<string | null>(null);
  const [repoFilter, setRepoFilter] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCloning) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isCloning, onClose]);

  const fetchAccountRepos = React.useCallback(async (authToken: string) => {
    setReposLoading(true);
    setReposError(null);
    try {
      const res = await hceFetch('/api/git/repos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-github-token': authToken,
        },
        body: JSON.stringify({ token: authToken }),
      });
      const data = (await res.json()) as { repos?: RemoteRepoItem[]; error?: string };
      if (!res.ok) {
        throw new Error(data.error || `Failed to load repositories (${res.status})`);
      }
      setUserRepos(Array.isArray(data.repos) ? data.repos : []);
    } catch (err) {
      setReposError(err instanceof Error ? err.message : 'Unable to load repositories.');
    } finally {
      setReposLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen || !gitAccount?.token) {
      if (!gitAccount) {
        setUserRepos([]);
        setReposError(null);
      }
      return;
    }
    void fetchAccountRepos(gitAccount.token);
  }, [isOpen, gitAccount, fetchAccountRepos]);

  const preview = useMemo(() => previewParsedGitHubRepo(repoUrl, branch), [repoUrl, branch]);

  const filteredRepos = useMemo(() => {
    const q = repoFilter.trim().toLowerCase();
    if (!q) return userRepos;
    return userRepos.filter(
      (r) =>
        r.fullName.toLowerCase().includes(q) ||
        r.description.toLowerCase().includes(q)
    );
  }, [userRepos, repoFilter]);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!repoUrl.trim() || isCloning) return;
    const effectiveToken = token.trim() || gitAccount?.token || undefined;
    onClone(repoUrl.trim(), branch.trim() || undefined, effectiveToken, destination);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="clone-repo-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isCloning) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-lg border shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text)',
        }}
      >
        {/* Header */}
        <div
          className="px-4 py-3 border-b flex items-center justify-between shrink-0"
          style={{ borderColor: 'var(--hce-border)' }}
        >
          <div className="flex items-center gap-2">
            <GitBranch className="w-4 h-4" style={{ color: 'var(--hce-accent)' }} />
            <h2 id="clone-repo-title" className="text-sm font-semibold">
              Clone GitHub Repository
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isCloning}
            aria-label="Close clone dialog"
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4 text-xs overflow-y-auto">
          {/* Primary URL / Shorthand Bar (VS Code style) */}
          <div className="space-y-1.5">
            <label htmlFor="clone-repo-url" className="block font-medium">
              Provide repository URL or pick a repository from GitHub below
            </label>
            <input
              id="clone-repo-url"
              autoFocus
              type="text"
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/owner/repo or owner/repo"
              disabled={isCloning}
              className="w-full px-3 py-2 rounded border outline-none font-mono-code text-xs"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            />
          </div>

          {/* Clone from GitHub Account Picker */}
          <div
            className="rounded-md border overflow-hidden"
            style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-bg)' }}
          >
            <div
              className="px-3 py-2 border-b flex items-center justify-between gap-2"
              style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-chrome)' }}
            >
              {gitAccount ? (
                <>
                  <div className="flex items-center gap-1.5 min-w-0">
                    <UserCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-success)' }} />
                    <span className="font-medium truncate">
                      Clone from GitHub (@{gitAccount.login})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchAccountRepos(gitAccount.token)}
                    disabled={reposLoading || isCloning}
                    aria-label="Refresh GitHub repositories"
                    className="p-1 rounded hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
                    style={{ color: 'var(--hce-text-muted)' }}
                    title="Refresh your GitHub repositories"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reposLoading ? 'animate-spin' : ''}`} />
                  </button>
                </>
              ) : (
                <div className="w-full flex items-center justify-between gap-2">
                  <span style={{ color: 'var(--hce-text-muted)' }}>
                    Sign in to browse your GitHub repositories & private repos
                  </span>
                  <button
                    type="button"
                    onClick={onOpenAccounts}
                    disabled={isCloning}
                    className="px-2.5 py-1 rounded text-[11px] font-medium text-white shrink-0"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  >
                    Sign in to GitHub
                  </button>
                </div>
              )}
            </div>

            {gitAccount && (
              <div>
                <div
                  className="px-2.5 py-1.5 border-b flex items-center gap-1.5"
                  style={{ borderColor: 'var(--hce-border)' }}
                >
                  <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
                  <input
                    type="text"
                    value={repoFilter}
                    onChange={(e) => setRepoFilter(e.target.value)}
                    placeholder="Filter your GitHub repositories..."
                    aria-label="Filter your GitHub repositories"
                    className="w-full bg-transparent text-xs outline-none"
                    style={{ color: 'var(--hce-text)' }}
                  />
                </div>
                <div className="max-h-36 overflow-y-auto divide-y" style={{ borderColor: 'var(--hce-border)' }}>
                  {reposLoading ? (
                    <div className="p-3 flex items-center gap-2 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Loading your GitHub repositories...</span>
                    </div>
                  ) : reposError ? (
                    <div className="p-3 text-xs" style={{ color: 'var(--hce-danger)' }}>
                      {reposError}
                    </div>
                  ) : filteredRepos.length === 0 ? (
                    <div className="p-3 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
                      {userRepos.length === 0
                        ? 'No repositories returned for this account.'
                        : 'No repositories match your filter.'}
                    </div>
                  ) : (
                    filteredRepos.map((repo) => {
                      const selected = repoUrl.trim().replace(/\.git$/i, '') === repo.htmlUrl;
                      return (
                        <button
                          key={repo.fullName}
                          type="button"
                          onClick={() => {
                            setRepoUrl(repo.htmlUrl);
                            setBranch(repo.defaultBranch);
                          }}
                          className="w-full px-3 py-2 text-left flex items-center justify-between gap-2 hover:bg-[var(--hce-surface-hover)] transition-colors"
                          style={{
                            borderColor: 'var(--hce-border)',
                            backgroundColor: selected ? 'var(--hce-accent-soft)' : 'transparent',
                          }}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              {repo.private ? (
                                <Lock className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-warning)' }} />
                              ) : (
                                <Globe className="w-3 h-3 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
                              )}
                              <span className="font-mono-code font-medium truncate">{repo.fullName}</span>
                            </div>
                            {repo.description && (
                              <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--hce-text-muted)' }}>
                                {repo.description}
                              </div>
                            )}
                          </div>
                          <span
                            className="px-1.5 py-0.5 rounded font-mono-code text-[10px] shrink-0"
                            style={{ backgroundColor: 'var(--hce-surface)', color: 'var(--hce-text-muted)' }}
                          >
                            {repo.defaultBranch}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Branch & Optional Token */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="clone-repo-branch" className="flex items-center gap-1.5 font-medium">
                <GitBranch className="w-3.5 h-3.5" style={{ color: 'var(--hce-text-muted)' }} />
                <span>Branch (optional)</span>
              </label>
              <input
                id="clone-repo-branch"
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="Default branch (e.g. main)"
                disabled={isCloning}
                className="w-full px-3 py-1.5 rounded border outline-none font-mono-code text-xs"
                style={{
                  backgroundColor: 'var(--hce-bg)',
                  borderColor: 'var(--hce-border)',
                  color: 'var(--hce-text)',
                }}
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-medium">
                  <KeyRound className="w-3.5 h-3.5" style={{ color: 'var(--hce-text-muted)' }} />
                  <span>Authentication</span>
                </span>
                <button
                  type="button"
                  onClick={() => setShowPatInput((v) => !v)}
                  className="text-[11px] hover:underline"
                  style={{ color: 'var(--hce-accent)' }}
                >
                  {showPatInput ? 'Hide PAT' : gitAccount ? 'Override token' : 'Enter PAT'}
                </button>
              </div>
              {showPatInput ? (
                <input
                  id="clone-repo-token"
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="github_pat_... (session only)"
                  disabled={isCloning}
                  autoComplete="off"
                  className="w-full px-3 py-1.5 rounded border outline-none font-mono-code text-xs"
                  style={{
                    backgroundColor: 'var(--hce-bg)',
                    borderColor: 'var(--hce-border)',
                    color: 'var(--hce-text)',
                  }}
                />
              ) : (
                <div
                  className="px-3 py-1.5 rounded border text-[11px] truncate"
                  style={{
                    backgroundColor: 'var(--hce-bg)',
                    borderColor: 'var(--hce-border)',
                    color: gitAccount ? 'var(--hce-success)' : 'var(--hce-text-muted)',
                  }}
                >
                  {gitAccount
                    ? `Using signed-in @${gitAccount.login} token`
                    : 'Public clone (or click Sign in / Enter PAT)'}
                </div>
              )}
            </div>
          </div>

          {/* Clone Destination (Physical Disk Folder vs HCE Workspace) */}
          <div className="space-y-1.5">
            <div className="font-medium flex items-center gap-1.5">
              <HardDrive className="w-3.5 h-3.5" style={{ color: 'var(--hce-text-muted)' }} />
              <span>Repository Location</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                disabled={!canPickDiskFolder || isCloning}
                onClick={() => setDestination('disk')}
                aria-pressed={destination === 'disk'}
                className="p-2.5 rounded border text-left transition-colors disabled:opacity-45"
                style={{
                  borderColor: destination === 'disk' ? 'var(--hce-accent)' : 'var(--hce-border)',
                  backgroundColor:
                    destination === 'disk' ? 'var(--hce-accent-soft)' : 'var(--hce-bg)',
                }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <FolderDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  <span>Local Folder on Disk</span>
                </div>
                <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--hce-text-muted)' }}>
                  {canPickDiskFolder
                    ? `Pick a folder on your computer to write "${preview?.repoName || 'repo'}/" directly on disk.`
                    : 'Requires Chrome/Edge standalone tab for direct disk writes.'}
                </p>
              </button>

              <button
                type="button"
                disabled={isCloning}
                onClick={() => setDestination('workspace')}
                aria-pressed={destination === 'workspace'}
                className="p-2.5 rounded border text-left transition-colors"
                style={{
                  borderColor:
                    destination === 'workspace' ? 'var(--hce-accent)' : 'var(--hce-border)',
                  backgroundColor:
                    destination === 'workspace' ? 'var(--hce-accent-soft)' : 'var(--hce-bg)',
                }}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <FolderOpen className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                  <span>HCE Virtual Workspace</span>
                </div>
                <p className="mt-1 text-[11px] leading-snug" style={{ color: 'var(--hce-text-muted)' }}>
                  Open immediately inside HCE with Git Pull/Push &amp; .zip export.
                </p>
              </button>
            </div>
          </div>

          {preview && (
            <div
              className="px-3 py-2 rounded border font-mono-code text-[11px] flex items-center justify-between gap-2"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text-muted)',
              }}
            >
              <span className="truncate">Target: {preview.target}</span>
              {preview.branchHint && (
                <span className="shrink-0" style={{ color: 'var(--hce-accent)' }}>
                  branch: {preview.branchHint}
                </span>
              )}
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-2.5 rounded border text-xs"
              style={{
                backgroundColor: 'var(--hce-diff-del-bg)',
                borderColor: 'var(--hce-danger)',
                color: 'var(--hce-danger)',
              }}
            >
              {error}
            </div>
          )}

          <div className="pt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={isCloning}
              className="px-3 py-1.5 rounded border text-xs font-medium hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!repoUrl.trim() || isCloning}
              className="px-4 py-1.5 rounded text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-40"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              {isCloning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>
                {isCloning
                  ? 'Cloning Repository...'
                  : destination === 'disk'
                    ? 'Select Folder & Clone'
                    : 'Clone Repository'}
              </span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

