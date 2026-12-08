import React from 'react';
import type { EditorSettings, ThemeId } from '../types/ide';

interface SettingsTabProps {
  settings: EditorSettings;
  onUpdateSettings: (patch: Partial<EditorSettings>) => void;
  onCloseWorkspace: () => void;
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
  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto p-6"
      style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
    >
      <div className="max-w-2xl space-y-6">
        <div className="border-b pb-4" style={{ borderColor: 'var(--hce-border)' }}>
          <h1 className="text-lg font-semibold">Editor Settings</h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            Configure Hafiz Code Editor appearance, typography, and editing behavior.
          </p>
        </div>

        <section className="space-y-4">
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
                'Show VS Code-style ghost text suggestions while typing (Tab to accept, Esc to dismiss)',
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
      </div>
    </div>
  );
};
