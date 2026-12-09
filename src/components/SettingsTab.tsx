import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle, KeyRound, Trash2 } from 'lucide-react';
import type { EditorSettings, ThemeId } from '../types/ide';
import { hceFetch } from '../utils/apiClient';

interface SettingsTabProps {
  settings: EditorSettings;
  onUpdateSettings: (patch: Partial<EditorSettings>) => void;
  onCloseWorkspace: () => void;
}

interface GeminiServerConfigStatus {
  configured: boolean;
  envVar: string;
  source: 'environment' | 'dotenv' | 'none';
  envPath: string;
}

const THEMES: Array<{ id: ThemeId; name: string; kind: string }> = [
  { id: 'obsidian', name: 'Obsidian Carbon', kind: 'Dark' },
  { id: 'tokyo-night', name: 'Midnight Tokyo', kind: 'Dark' },
  { id: 'dracula', name: 'Dracula Official', kind: 'Dark' },
  { id: 'github-dark', name: 'GitHub Dark Default', kind: 'Dark' },
  { id: 'one-dark-pro', name: 'One Dark Pro', kind: 'Dark' },
  { id: 'nordic-light', name: 'Nordic Daylight', kind: 'Light' },
  { id: 'warm-paper', name: 'Warm Studio Paper', kind: 'Light' },
];

export const SettingsTab: React.FC<SettingsTabProps> = ({
  settings,
  onUpdateSettings,
  onCloseWorkspace,
}) => {
  const [geminiStatus, setGeminiStatus] = useState<GeminiServerConfigStatus | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingKey, setSavingKey] = useState(false);
  const [keyNotice, setKeyNotice] = useState<{ kind: 'success' | 'error'; text: string } | null>(
    null
  );

  const loadGeminiStatus = useCallback(async () => {
    try {
      const res = await hceFetch('/api/config/gemini');
      if (!res.ok) return;
      const data = (await res.json()) as GeminiServerConfigStatus & { ok?: boolean };
      setGeminiStatus({
        configured: Boolean(data.configured),
        envVar: data.envVar || 'GEMINI_API_KEY',
        source: data.source || 'none',
        envPath: data.envPath || '.env',
      });
    } catch {
      // Ignore transient status fetch failures
    }
  }, []);

  useEffect(() => {
    void loadGeminiStatus();
  }, [loadGeminiStatus]);

  const handleSaveGeminiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = apiKeyInput.trim();
    if (!candidate) {
      setKeyNotice({ kind: 'error', text: 'Please paste your Gemini API key first.' });
      return;
    }

    setSavingKey(true);
    setKeyNotice(null);
    try {
      const res = await hceFetch('/api/config/gemini', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: candidate }),
      });
      const data = (await res.json()) as Partial<GeminiServerConfigStatus> & { error?: string };
      if (!res.ok) {
        setKeyNotice({ kind: 'error', text: data.error || 'Failed to save API key.' });
        return;
      }
      // Clear key input immediately so key never lingers in React state
      setApiKeyInput('');
      setGeminiStatus({
        configured: Boolean(data.configured),
        envVar: data.envVar || 'GEMINI_API_KEY',
        source: data.source || 'dotenv',
        envPath: data.envPath || '.env',
      });
      setKeyNotice({
        kind: 'success',
        text: 'GEMINI_API_KEY saved securely on the backend and loaded for immediate use.',
      });
    } catch (err) {
      setKeyNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to save API key.',
      });
    } finally {
      setSavingKey(false);
    }
  };

  const handleClearGeminiKey = async () => {
    setSavingKey(true);
    setKeyNotice(null);
    try {
      const res = await hceFetch('/api/config/gemini', { method: 'DELETE' });
      const data = (await res.json()) as Partial<GeminiServerConfigStatus> & { error?: string };
      if (!res.ok) {
        setKeyNotice({ kind: 'error', text: data.error || 'Unable to clear API key.' });
        return;
      }
      setApiKeyInput('');
      setGeminiStatus({
        configured: Boolean(data.configured),
        envVar: data.envVar || 'GEMINI_API_KEY',
        source: data.source || 'none',
        envPath: data.envPath || '.env',
      });
      setKeyNotice({
        kind: 'success',
        text: 'Removed GEMINI_API_KEY from server .env configuration.',
      });
    } catch (err) {
      setKeyNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to clear API key.',
      });
    } finally {
      setSavingKey(false);
    }
  };

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto p-6"
      style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
    >
      <div className="max-w-2xl space-y-6">
        <div className="border-b pb-4" style={{ borderColor: 'var(--hce-border)' }}>
          <h1 className="text-lg font-semibold">Editor Settings</h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            Configure Hafiz Code Editor appearance, AI backend credentials, typography, and editing behavior.
          </p>
        </div>

        <section
          className="space-y-3 p-4 rounded-md border"
          style={{
            backgroundColor: 'var(--hce-surface)',
            borderColor: 'var(--hce-border)',
          }}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 shrink-0" style={{ color: 'var(--hce-accent)' }} />
              <h2 className="text-xs font-semibold uppercase tracking-wider">
                AI & Backend Configuration (GEMINI_API_KEY)
              </h2>
            </div>

            {geminiStatus && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded border"
                style={{
                  borderColor: geminiStatus.configured ? '#10b98155' : '#f59e0b55',
                  backgroundColor: geminiStatus.configured ? '#10b98118' : '#f59e0b18',
                  color: geminiStatus.configured ? '#34d399' : '#fbbf24',
                }}
              >
                {geminiStatus.configured ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Configured ({geminiStatus.source})
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5" />
                    Not Configured
                  </>
                )}
              </span>
            )}
          </div>

          <p className="text-xs leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
            The AI Agent reads <code className="font-mono-code px-1 py-0.5 rounded bg-[var(--hce-bg)]">GEMINI_API_KEY</code> on the backend server only. Keys saved here are written directly to your server <code className="font-mono-code px-1 py-0.5 rounded bg-[var(--hce-bg)]">.env</code> file and are never stored in browser storage, frontend JavaScript, or API responses.
          </p>

          <form onSubmit={handleSaveGeminiKey} className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="password"
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={savingKey}
              placeholder="Paste GEMINI_API_KEY (write-only)..."
              aria-label="Gemini API Key"
              className="flex-1 min-w-[220px] px-3 py-1.5 rounded border text-xs font-mono-code outline-none"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            />
            <button
              type="submit"
              disabled={savingKey || !apiKeyInput.trim()}
              className="px-3 py-1.5 rounded text-xs font-medium text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              {savingKey ? 'Saving...' : 'Save to Server .env'}
            </button>
            {geminiStatus?.configured && (
              <button
                type="button"
                disabled={savingKey}
                onClick={() => void handleClearGeminiKey()}
                className="px-2.5 py-1.5 rounded border text-xs flex items-center gap-1 hover:bg-[var(--hce-bg)] disabled:opacity-50"
                style={{
                  borderColor: 'var(--hce-border)',
                  color: 'var(--hce-danger)',
                }}
                title="Remove GEMINI_API_KEY from .env"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear</span>
              </button>
            )}
          </form>

          {keyNotice && (
            <div
              className="text-xs px-2.5 py-1.5 rounded border"
              style={{
                borderColor: keyNotice.kind === 'success' ? '#10b98144' : '#ef444444',
                backgroundColor: keyNotice.kind === 'success' ? '#10b98114' : '#ef444414',
                color: keyNotice.kind === 'success' ? '#34d399' : 'var(--hce-danger)',
              }}
            >
              {keyNotice.text}
            </div>
          )}

          <div
            className="text-[11px] leading-relaxed p-2.5 rounded border space-y-1"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text-muted)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--hce-text)' }}>
              Manual .env Setup (Local / Windows / Desktop):
            </div>
            <div>
              1. Copy <code className="font-mono-code">.env.example</code> to{' '}
              <code className="font-mono-code">.env</code> at:{' '}
              <code className="font-mono-code break-all">
                {geminiStatus?.envPath || '.env'}
              </code>
            </div>
            <div>
              2. Replace <code className="font-mono-code">MY_GEMINI_API_KEY</code> with your real key:{' '}
              <code className="font-mono-code">GEMINI_API_KEY=AIza...</code>
            </div>
          </div>
        </section>

        <section className="space-y-4 border-t pt-5" style={{ borderColor: 'var(--hce-border)' }}>
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--hce-text-muted)' }}>
            Color Theme
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {THEMES.map((t) => {
              const active = settings.theme === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => onUpdateSettings({ theme: t.id })}
                  className="p-3 rounded-md border text-left transition-colors"
                  style={{
                    borderColor: active ? 'var(--hce-accent)' : 'var(--hce-border)',
                    backgroundColor: active ? 'var(--hce-accent-soft)' : 'var(--hce-surface)',
                  }}
                >
                  <div className="text-xs font-semibold">{t.name}</div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                    {t.kind} Palette
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        <section className="space-y-4 border-t pt-5" style={{ borderColor: 'var(--hce-border)' }}>
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--hce-text-muted)' }}>
            Typography & Indentation
          </h2>

          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="setting-font-size" className="text-xs font-medium block">
                Editor Font Size
              </label>
              <span className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                JetBrains Mono size in pixels (11–20px)
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="setting-font-size"
                type="number"
                min={11}
                max={20}
                value={settings.fontSize}
                onChange={(e) =>
                  onUpdateSettings({
                    fontSize: Math.max(11, Math.min(20, Number(e.target.value) || 13)),
                  })
                }
                className="w-20 px-2.5 py-1 rounded border text-xs font-mono-code"
                style={{
                  backgroundColor: 'var(--hce-surface)',
                  borderColor: 'var(--hce-border)',
                }}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="setting-tab-size" className="text-xs font-medium block">
                Tab Size
              </label>
              <span className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                Spaces inserted per indentation level
              </span>
            </div>
            <select
              id="setting-tab-size"
              value={settings.tabSize}
              onChange={(e) => onUpdateSettings({ tabSize: Number(e.target.value) })}
              className="px-3 py-1 rounded border text-xs font-mono-code"
              style={{
                backgroundColor: 'var(--hce-surface)',
                borderColor: 'var(--hce-border)',
              }}
            >
              <option value={2}>2 spaces</option>
              <option value={4}>4 spaces</option>
            </select>
          </div>
        </section>

        <section className="space-y-4 border-t pt-5" style={{ borderColor: 'var(--hce-border)' }}>
          <h2 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--hce-text-muted)' }}>
            Editor Features & Auto Save
          </h2>

          <div className="flex items-center justify-between gap-4">
            <div>
              <label htmlFor="setting-auto-save" className="text-xs font-medium block">
                Auto Save
              </label>
              <span className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                Automatically save files after delay or focus change
              </span>
            </div>
            <select
              id="setting-auto-save"
              value={settings.autoSave}
              onChange={(e) =>
                onUpdateSettings({
                  autoSave: e.target.value as 'off' | 'afterDelay' | 'onFocusChange',
                })
              }
              className="px-3 py-1 rounded border text-xs font-mono-code"
              style={{
                backgroundColor: 'var(--hce-surface)',
                borderColor: 'var(--hce-border)',
              }}
            >
              <option value="off">Off (Manual Ctrl+S)</option>
              <option value="afterDelay">After Delay (1s)</option>
              <option value="onFocusChange">On Focus Change / Tab Switch</option>
            </select>
          </div>

          {(
            [
              ['wordWrap', 'Word Wrap', 'Wrap long lines inside the viewport width'],
              ['minimap', 'Minimap Overview Rail', 'Display clickable code overview on the right edge'],
              ['lineNumbers', 'Line Numbers', 'Show line numbers in the left editor gutter'],
              ['autoCloseBrackets', 'Auto-Close Brackets & Quotes', 'Automatically insert matching delimiters'],
              [
                'inlineAiCompletion',
                'Inline AI Code Completions',
                'Show inline ghost text suggestions while typing (Tab to accept, Esc to dismiss)',
              ],
            ] as const
          ).map(([key, label, desc]) => (
            <label
              key={key}
              className="flex items-center justify-between gap-4 py-1 cursor-pointer"
            >
              <div>
                <div className="text-xs font-medium">{label}</div>
                <div className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
                  {desc}
                </div>
              </div>
              <input
                type="checkbox"
                checked={settings[key]}
                onChange={(e) => onUpdateSettings({ [key]: e.target.checked })}
                className="w-4 h-4 accent-blue-600"
              />
            </label>
          ))}
        </section>

        <section className="border-t pt-5 flex items-center justify-between" style={{ borderColor: 'var(--hce-border)' }}>
          <div>
            <div className="text-xs font-medium">Close Current Workspace</div>
            <div className="text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
              Closes the active folder and clears cached browser workspace state.
            </div>
          </div>
          <button
            type="button"
            onClick={onCloseWorkspace}
            className="px-3 py-1.5 rounded border text-xs font-medium hover:bg-[var(--hce-surface-hover)]"
            style={{ borderColor: 'var(--hce-border)' }}
          >
            Close Workspace
          </button>
        </section>

        <section className="border-t pt-5 space-y-1" style={{ borderColor: 'var(--hce-border)' }}>
          <div className="text-xs font-medium">About Hafiz Code Editor (HCE)</div>
          <div className="text-[11px] leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
            Hafiz Code Editor was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University.
          </div>
        </section>
      </div>
    </div>
  );
};
