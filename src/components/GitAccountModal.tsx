import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, ExternalLink, KeyRound, Loader2, LogOut, UserCircle2, X } from 'lucide-react';
import type { GitAccount } from '../types/ide';
import { hceFetch } from '../utils/apiClient';

interface GitAccountModalProps {
  isOpen: boolean;
  account: GitAccount | null;
  onClose: () => void;
  onSignIn: (account: GitAccount) => void;
  onSignOut: () => void;
}

export const GitAccountModal: React.FC<GitAccountModalProps> = ({
  isOpen,
  account,
  onClose,
  onSignIn,
  onSignOut,
}) => {
  const [token, setToken] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [oauthAvailable, setOauthAvailable] = useState(false);
  const [isOauthLoading, setIsOauthLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const popupRef = useRef<Window | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError(null);
    fetch('/api/auth/github/config')
      .then((r) => r.json())
      .then((d: { oauthAvailable?: boolean }) => {
        setOauthAvailable(Boolean(d.oauthAvailable));
      })
      .catch(() => setOauthAvailable(false));
  }, [isOpen]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (popupRef.current && ev.source !== popupRef.current) return;
      if (!ev.data || typeof ev.data !== 'object') return;
      const msg = ev.data as { type?: string; account?: GitAccount; error?: string };
      if (msg.type === 'HCE_GITHUB_AUTH' && msg.account) {
        popupRef.current = null;
        setIsOauthLoading(false);
        setError(null);
        onSignIn(msg.account);
        onClose();
      } else if (msg.type === 'HCE_GITHUB_AUTH_ERROR') {
        popupRef.current = null;
        setIsOauthLoading(false);
        setError(msg.error || 'GitHub OAuth failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onSignIn, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isVerifying && !isOauthLoading) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isVerifying, isOauthLoading, onClose]);

  if (!isOpen) return null;

  const handleOAuthSignIn = async () => {
    setError(null);
    setIsOauthLoading(true);
    try {
      const res = await hceFetch('/api/auth/github/url');
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok || !data.url) {
        throw new Error(data.error || 'Unable to start GitHub OAuth sign-in.');
      }
      const popup = window.open(
        data.url,
        'hce_github_oauth',
        'width=540,height=680,menubar=no,toolbar=no,location=yes'
      );
      if (!popup) {
        throw new Error('Popup blocked. Please allow popups for this site or sign in with a GitHub token below.');
      }
      popupRef.current = popup;
    } catch (err) {
      popupRef.current = null;
      setIsOauthLoading(false);
      setError(err instanceof Error ? err.message : 'GitHub OAuth failed.');
    }
  };

  const handleTokenSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token.trim() || isVerifying) return;
    setError(null);
    setIsVerifying(true);
    try {
      const res = await hceFetch('/api/git/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: token.trim() }),
      });
      const data = (await res.json()) as { account?: GitAccount; error?: string };
      if (!res.ok || !data.account) {
        throw new Error(data.error || 'GitHub authentication failed.');
      }
      setToken('');
      onSignIn(data.account);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to verify GitHub token.');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="git-account-modal-title"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !isVerifying && !isOauthLoading) onClose();
      }}
    >
      <div
        className="w-full max-w-md rounded-lg border shadow-2xl overflow-hidden"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--hce-border)' }}
        >
          <div className="flex items-center gap-2">
            <UserCircle2 className="w-4 h-4" style={{ color: 'var(--hce-accent)' }} />
            <h2 id="git-account-modal-title" className="text-sm font-semibold">
              GitHub Account & Git Sync
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close GitHub account dialog"
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 text-xs">
          {account ? (
            <div className="space-y-4">
              <div
                className="p-3 rounded-md border flex items-center gap-3"
                style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
              >
                {account.avatarUrl ? (
                  <img
                    src={account.avatarUrl}
                    alt={account.login}
                    className="w-10 h-10 rounded-full border shrink-0"
                    style={{ borderColor: 'var(--hce-border)' }}
                  />
                ) : (
                  <UserCircle2 className="w-10 h-10 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                )}
                <div className="min-w-0 flex-1">
                  <div className="font-semibold flex items-center gap-1.5 truncate">
                    <span>{account.name || account.login}</span>
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-success)' }} />
                  </div>
                  <div className="font-mono-code text-[11px] truncate" style={{ color: 'var(--hce-text-muted)' }}>
                    @{account.login} {account.email ? `· ${account.email}` : ''}
                  </div>
                </div>
              </div>

              <p className="leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
                You are signed in to GitHub. You can stage, commit, pull, and push code directly from Source Control or the integrated terminal (<span className="font-mono-code">git push</span>).
              </p>

              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSignOut();
                    onClose();
                  }}
                  className="px-3 py-1.5 rounded border text-xs font-medium flex items-center gap-1.5 hover:bg-[var(--hce-surface-hover)]"
                  style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-danger)' }}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Sign Out</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-3.5 py-1.5 rounded text-xs font-medium text-white"
                  style={{ backgroundColor: 'var(--hce-accent)' }}
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <p className="leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
                Sign in to GitHub to commit and push code from Source Control and Terminal just like VS Code.
              </p>

              {oauthAvailable && (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={handleOAuthSignIn}
                    disabled={isOauthLoading || isVerifying}
                    className="w-full py-2 rounded text-xs font-semibold text-white flex items-center justify-center gap-2 disabled:opacity-50"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  >
                    {isOauthLoading ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <ExternalLink className="w-4 h-4" />
                    )}
                    <span>{isOauthLoading ? 'Waiting for GitHub...' : 'Continue with GitHub OAuth'}</span>
                  </button>
                  <div className="flex items-center gap-2 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                    <div className="flex-1 h-px" style={{ backgroundColor: 'var(--hce-border)' }} />
                    <span>or sign in with Personal Access Token</span>
                    <div className="flex-1 h-px" style={{ backgroundColor: 'var(--hce-border)' }} />
                  </div>
                </div>
              )}

              <form onSubmit={handleTokenSubmit} className="space-y-3">
                <div className="space-y-1.5">
                  <label htmlFor="github-pat-input" className="flex items-center gap-1.5 font-medium">
                    <KeyRound className="w-3.5 h-3.5" style={{ color: 'var(--hce-accent)' }} />
                    <span>GitHub Personal Access Token (repo scope)</span>
                  </label>
                  <input
                    id="github-pat-input"
                    autoFocus={!oauthAvailable}
                    type="password"
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder="ghp_... or github_pat_..."
                    autoComplete="off"
                    disabled={isVerifying}
                    className="w-full px-3 py-2 rounded border outline-none font-mono-code text-xs"
                    style={{
                      backgroundColor: 'var(--hce-bg)',
                      borderColor: 'var(--hce-border)',
                      color: 'var(--hce-text)',
                    }}
                  />
                  <p className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                    Verified live via <span className="font-mono-code">api.github.com/user</span> and used for git push/pull/clone.
                  </p>
                </div>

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

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isVerifying}
                    className="px-3 py-1.5 rounded border text-xs font-medium hover:bg-[var(--hce-surface-hover)]"
                    style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={!token.trim() || isVerifying}
                    className="px-4 py-1.5 rounded text-xs font-semibold text-white flex items-center gap-1.5 disabled:opacity-40"
                    style={{ backgroundColor: 'var(--hce-accent)' }}
                  >
                    {isVerifying && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isVerifying ? 'Signing in...' : 'Sign in to GitHub'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
