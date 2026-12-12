import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  PlugZap,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { EditorSettings, ThemeId } from '../types/ide';
import { hceFetch } from '../utils/apiClient';

interface SettingsTabProps {
  settings: EditorSettings;
  onUpdateSettings: (patch: Partial<EditorSettings>) => void;
  onCloseWorkspace: () => void;
}

type AiProviderId = 'openrouter' | 'groq' | 'gemini';

interface AiCredentialFieldStatus {
  envVar: string;
  fieldKey: 'apiKey' | 'apiToken' | 'accountId';
  label: string;
  configured: boolean;
  source: 'environment' | 'dotenv' | 'none';
}

interface AiProviderConfigStatus {
  providerId: AiProviderId;
  name: string;
  description: string;
  configured: boolean;
  partiallyConfigured: boolean;
  source: 'environment' | 'dotenv' | 'mixed' | 'none';
  envPath: string;
  fields: AiCredentialFieldStatus[];
}

interface PersistenceEnvironmentInfo {
  persistenceMode: 'desktop-userdata' | 'local-dotenv' | 'ephemeral-container' | 'read-only';
  persistentAcrossRestarts: boolean;
  envPath: string;
  summary: string;
  warning?: string;
}

type ProviderConnectionState =
  | 'connected'
  | 'authentication_failed'
  | 'invalid_configuration'
  | 'provider_unavailable'
  | 'rate_limited';

interface ProviderConnectionTestResult {
  providerId: AiProviderId;
  status: ProviderConnectionState;
  statusLabel:
    | 'Connected'
    | 'Authentication failed'
    | 'Invalid configuration'
    | 'Provider unavailable'
    | 'Rate limited';
  ok: boolean;
  message: string;
  httpStatus?: number;
  checkedAt: number;
}

const PROVIDER_ORDER: readonly AiProviderId[] = [
  'openrouter',
  'groq',
  'gemini',
] as const;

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
  const [providers, setProviders] = useState<Record<AiProviderId, AiProviderConfigStatus> | null>(
    null
  );
  const [persistence, setPersistence] = useState<PersistenceEnvironmentInfo | null>(null);
  const [routingConfig, setRoutingConfig] = useState<{
    priorityOrder: AiProviderId[];
    selectedProvider: 'auto' | AiProviderId;
    selectedModels: Partial<Record<AiProviderId, string>>;
  } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Ephemeral write-only inputs keyed by exact envVar (cleared immediately after save)
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [revealedFields, setRevealedFields] = useState<Record<string, boolean>>({});
  const [savingProvider, setSavingProvider] = useState<Record<string, boolean>>({});
  const [testingProvider, setTestingProvider] = useState<Record<string, boolean>>({});
  const [providerNotices, setProviderNotices] = useState<
    Record<string, { kind: 'success' | 'error'; text: string } | undefined>
  >({});
  const [connectionResults, setConnectionResults] = useState<
    Record<string, ProviderConnectionTestResult | undefined>
  >({});

  const loadProviderStatuses = useCallback(async () => {
    try {
      setLoadError(null);
      const [provRes, routRes] = await Promise.all([
        hceFetch('/api/config/providers'),
        hceFetch('/api/config/routing').catch(() => null),
      ]);
      if (!provRes.ok) {
        const errBody = (await provRes.json().catch(() => ({}))) as { error?: string };
        setLoadError(errBody.error || 'Unable to load AI provider credential status.');
        return;
      }
      const data = (await provRes.json()) as {
        providers?: Record<AiProviderId, AiProviderConfigStatus>;
        persistence?: PersistenceEnvironmentInfo;
      };
      if (data.providers) setProviders(data.providers);
      if (data.persistence) setPersistence(data.persistence);

      if (routRes && routRes.ok) {
        const routData = (await routRes.json().catch(() => ({}))) as {
          routing?: {
            priorityOrder: AiProviderId[];
            selectedProvider: 'auto' | AiProviderId;
            selectedModels: Partial<Record<AiProviderId, string>>;
          };
        };
        if (routData.routing) setRoutingConfig(routData.routing);
      }
    } catch (err) {
      setLoadError(
        err instanceof Error ? err.message : 'Unable to reach backend credential service.'
      );
    }
  }, []);

  useEffect(() => {
    void loadProviderStatuses();
  }, [loadProviderStatuses]);

  const handleInputChange = (envVar: string, value: string) => {
    setInputs((prev) => ({ ...prev, [envVar]: value }));
  };

  const toggleRevealField = (envVar: string) => {
    setRevealedFields((prev) => ({ ...prev, [envVar]: !prev[envVar] }));
  };

  const handleSaveProvider = async (
    e: React.FormEvent,
    provider: AiProviderConfigStatus
  ) => {
    e.preventDefault();
    const payload: Record<string, string> = {};
    let hasSubmittedValue = false;

    for (const field of provider.fields) {
      const val = (inputs[field.envVar] ?? '').trim();
      if (val) {
        payload[field.envVar] = val;
        hasSubmittedValue = true;
      }
    }

    if (!hasSubmittedValue) {
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'error',
          text: `Enter at least one ${provider.name} credential value before saving.`,
        },
      }));
      return;
    }

    setSavingProvider((prev) => ({ ...prev, [provider.providerId]: true }));
    setProviderNotices((prev) => ({ ...prev, [provider.providerId]: undefined }));

    try {
      const res = await hceFetch(`/api/config/providers/${provider.providerId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        providers?: Record<AiProviderId, AiProviderConfigStatus>;
        persistence?: PersistenceEnvironmentInfo;
      };

      if (!res.ok) {
        setProviderNotices((prev) => ({
          ...prev,
          [provider.providerId]: {
            kind: 'error',
            text: data.error || `Failed to save ${provider.name} credentials.`,
          },
        }));
        return;
      }

      // Clear sensitive values from React state & re-mask immediately after saving
      setInputs((prev) => {
        const next = { ...prev };
        for (const field of provider.fields) {
          delete next[field.envVar];
        }
        return next;
      });
      setRevealedFields((prev) => {
        const next = { ...prev };
        for (const field of provider.fields) {
          delete next[field.envVar];
        }
        return next;
      });

      if (data.providers) setProviders(data.providers);
      if (data.persistence) setPersistence(data.persistence);
      // Clear stale test status since credentials changed
      setConnectionResults((prev) => ({ ...prev, [provider.providerId]: undefined }));

      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'success',
          text: `${provider.name} credentials saved securely on the backend server.`,
        },
      }));
    } catch (err) {
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'error',
          text: err instanceof Error ? err.message : `Unable to save ${provider.name} credentials.`,
        },
      }));
    } finally {
      setSavingProvider((prev) => ({ ...prev, [provider.providerId]: false }));
    }
  };

  const handleTestConnection = async (provider: AiProviderConfigStatus) => {
    const hasUnsavedDraft = provider.fields.some((f) => Boolean((inputs[f.envVar] ?? '').trim()));
    if (hasUnsavedDraft) {
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'error',
          text: 'Save your updated credential value(s) first so the server tests the stored configuration.',
        },
      }));
      return;
    }

    setTestingProvider((prev) => ({ ...prev, [provider.providerId]: true }));
    setProviderNotices((prev) => ({ ...prev, [provider.providerId]: undefined }));

    try {
      const res = await hceFetch(`/api/config/providers/${provider.providerId}/test`, {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        result?: ProviderConnectionTestResult;
      };
      if (!res.ok || !data.result) {
        setProviderNotices((prev) => ({
          ...prev,
          [provider.providerId]: {
            kind: 'error',
            text: data.error || `Connection test failed for ${provider.name}.`,
          },
        }));
        return;
      }

      setConnectionResults((prev) => ({ ...prev, [provider.providerId]: data.result }));
    } catch (err) {
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'error',
          text: err instanceof Error ? err.message : `Unable to test ${provider.name} connection.`,
        },
      }));
    } finally {
      setTestingProvider((prev) => ({ ...prev, [provider.providerId]: false }));
    }
  };

  const handleClearProvider = async (provider: AiProviderConfigStatus) => {
    setSavingProvider((prev) => ({ ...prev, [provider.providerId]: true }));
    setProviderNotices((prev) => ({ ...prev, [provider.providerId]: undefined }));
    try {
      const res = await hceFetch(`/api/config/providers/${provider.providerId}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        providers?: Record<AiProviderId, AiProviderConfigStatus>;
        persistence?: PersistenceEnvironmentInfo;
      };
      if (!res.ok) {
        setProviderNotices((prev) => ({
          ...prev,
          [provider.providerId]: {
            kind: 'error',
            text: data.error || `Unable to clear ${provider.name} credentials.`,
          },
        }));
        return;
      }
      setInputs((prev) => {
        const next = { ...prev };
        for (const field of provider.fields) {
          delete next[field.envVar];
        }
        return next;
      });
      if (data.providers) setProviders(data.providers);
      if (data.persistence) setPersistence(data.persistence);
      setConnectionResults((prev) => ({ ...prev, [provider.providerId]: undefined }));
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'success',
          text: `Cleared ${provider.fields.map((f) => f.envVar).join(' & ')} from server configuration.`,
        },
      }));
    } catch (err) {
      setProviderNotices((prev) => ({
        ...prev,
        [provider.providerId]: {
          kind: 'error',
          text: err instanceof Error ? err.message : `Unable to clear ${provider.name} credentials.`,
        },
      }));
    } finally {
      setSavingProvider((prev) => ({ ...prev, [provider.providerId]: false }));
    }
  };

  const renderConnectionBadge = (result: ProviderConnectionTestResult | undefined) => {
    if (!result) {
      return (
        <span
          className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border"
          style={{
            borderColor: 'var(--hce-border)',
            color: 'var(--hce-text-muted)',
          }}
        >
          Not tested
        </span>
      );
    }

    const colorMap: Record<ProviderConnectionState, { border: string; bg: string; text: string }> = {
      connected: { border: '#10b98155', bg: '#10b98118', text: '#34d399' },
      authentication_failed: { border: '#ef444455', bg: '#ef444418', text: '#f87171' },
      invalid_configuration: { border: '#f59e0b55', bg: '#f59e0b18', text: '#fbbf24' },
      provider_unavailable: { border: '#ef444455', bg: '#ef444418', text: '#f87171' },
      rate_limited: { border: '#f59e0b55', bg: '#f59e0b18', text: '#fbbf24' },
    };
    const palette = colorMap[result.status];

    return (
      <span
        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border"
        style={{
          borderColor: palette.border,
          backgroundColor: palette.bg,
          color: palette.text,
        }}
      >
        {result.ok ? (
          <CheckCircle2 className="w-3 h-3" />
        ) : (
          <XCircle className="w-3 h-3" />
        )}
        {result.statusLabel}
      </span>
    );
  };

  const handleMovePriority = async (pid: AiProviderId, direction: 'up' | 'down') => {
    const currentOrder = routingConfig?.priorityOrder ?? [...PROVIDER_ORDER];
    const idx = currentOrder.indexOf(pid);
    if (idx === -1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= currentOrder.length) return;
    const nextOrder = [...currentOrder];
    const temp = nextOrder[idx];
    nextOrder[idx] = nextOrder[targetIdx];
    nextOrder[targetIdx] = temp;

    try {
      const res = await hceFetch('/api/config/routing', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ priorityOrder: nextOrder }),
      });
      const data = await res.json();
      if (res.ok && data.routing) {
        setRoutingConfig(data.routing);
      }
    } catch {
      // ignore
    }
  };

  const activeOrder = routingConfig?.priorityOrder ?? [...PROVIDER_ORDER];

  return (
    <div
      className="flex-1 min-h-0 overflow-y-auto p-6"
      style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
    >
      <div className="max-w-3xl space-y-6">
        <div className="border-b pb-4" style={{ borderColor: 'var(--hce-border)' }}>
          <h1 className="text-lg font-semibold">Editor Settings</h1>
          <p className="mt-1 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            Configure AI provider credentials on the backend server, priority fallback order, appearance, and editing behavior.
          </p>
        </div>

        <section
          className="space-y-4 p-4 rounded-md border"
          style={{
            backgroundColor: 'var(--hce-surface)',
            borderColor: 'var(--hce-border)',
          }}
        >
          <div className="flex items-start justify-between gap-3 flex-wrap">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                <h2 className="text-xs font-semibold uppercase tracking-wider">
                  AI Provider Configuration & Priority Fallback
                </h2>
              </div>
              <p className="text-xs leading-relaxed" style={{ color: 'var(--hce-text-muted)' }}>
                OpenRouter is primary, Groq secondary, and Gemini last fallback. Automatic failover handles rate limits (429), 5xx errors, and timeouts.
              </p>
            </div>
            <span
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded border"
              style={{
                borderColor: '#10b98144',
                backgroundColor: '#10b98114',
                color: '#34d399',
              }}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              Server-Side Only
            </span>
          </div>

          {loadError && (
            <div
              className="text-xs px-3 py-2 rounded border"
              style={{
                borderColor: '#ef444444',
                backgroundColor: '#ef444414',
                color: 'var(--hce-danger)',
              }}
            >
              {loadError}
            </div>
          )}

          {persistence && (
            <div
              className="text-[11px] leading-relaxed p-3 rounded border space-y-1"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: persistence.warning ? '#f59e0b55' : 'var(--hce-border)',
                color: 'var(--hce-text-muted)',
              }}
            >
              <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--hce-text)' }}>
                {persistence.warning ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                ) : (
                  <Info className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-accent)' }} />
                )}
                <span>
                  Storage Mode:{' '}
                  {persistence.persistenceMode === 'desktop-userdata'
                    ? 'Desktop Persistent User Data'
                    : persistence.persistenceMode === 'local-dotenv'
                      ? 'Local Persistent Server .env'
                      : persistence.persistenceMode === 'ephemeral-container'
                        ? 'Cloud Container (Instance-Local .env)'
                        : 'Read-Only Environment'}
                </span>
              </div>
              <div>{persistence.summary}</div>
              {persistence.warning && (
                <div className="text-amber-300">{persistence.warning}</div>
              )}
              <div>
                Server env file path:{' '}
                <code className="font-mono-code break-all">{persistence.envPath}</code>
              </div>
            </div>
          )}

          <div className="space-y-3">
            {activeOrder.map((pid, idx) => {
              const provider = providers?.[pid];
              if (!provider) return null;
              const isSaving = Boolean(savingProvider[pid]);
              const isTesting = Boolean(testingProvider[pid]);
              const notice = providerNotices[pid];
              const connResult = connectionResults[pid];
              const hasAnyConfiguredField = provider.fields.some((f) => f.configured);
              const hasDraftInput = provider.fields.some((f) =>
                Boolean((inputs[f.envVar] ?? '').trim())
              );
              const priorityLabels = ['#1 Primary', '#2 Secondary', '#3 Fallback'];

              return (
                <form
                  key={pid}
                  onSubmit={(e) => void handleSaveProvider(e, provider)}
                  className="p-3.5 rounded-md border space-y-3"
                  style={{
                    backgroundColor: 'var(--hce-bg)',
                    borderColor: 'var(--hce-border)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className="px-1.5 py-0.5 rounded text-[10px] font-mono-code font-semibold"
                          style={{
                            backgroundColor: 'var(--hce-accent-soft)',
                            color: 'var(--hce-accent)',
                          }}
                        >
                          {priorityLabels[idx] || `#${idx + 1}`}
                        </span>
                        <div className="text-xs font-semibold">{provider.name}</div>
                      </div>
                      <div className="text-[11px] mt-0.5" style={{ color: 'var(--hce-text-muted)' }}>
                        {provider.description}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      <div className="flex items-center gap-0.5 mr-1">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => void handleMovePriority(pid, 'up')}
                          className="px-1.5 py-0.5 rounded border text-[10px] disabled:opacity-30 hover:bg-[var(--hce-surface-hover)]"
                          style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
                          title="Move priority up"
                        >
                          ▲
                        </button>
                        <button
                          type="button"
                          disabled={idx === activeOrder.length - 1}
                          onClick={() => void handleMovePriority(pid, 'down')}
                          className="px-1.5 py-0.5 rounded border text-[10px] disabled:opacity-30 hover:bg-[var(--hce-surface-hover)]"
                          style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
                          title="Move priority down"
                        >
                          ▼
                        </button>
                      </div>
                      <span
                        className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded border"
                        style={{
                          borderColor: provider.configured
                            ? '#10b98155'
                            : provider.partiallyConfigured
                              ? '#f59e0b55'
                              : 'var(--hce-border)',
                          backgroundColor: provider.configured
                            ? '#10b98118'
                            : provider.partiallyConfigured
                              ? '#f59e0b18'
                              : 'transparent',
                          color: provider.configured
                            ? '#34d399'
                            : provider.partiallyConfigured
                              ? '#fbbf24'
                              : 'var(--hce-text-muted)',
                        }}
                      >
                        {provider.configured
                          ? `Configured (${provider.source})`
                          : provider.partiallyConfigured
                            ? 'Partially Configured'
                            : 'Not Configured'}
                      </span>
                      {renderConnectionBadge(connResult)}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {provider.fields.map((field) => {
                      const isRevealed = Boolean(revealedFields[field.envVar]);
                      const fieldVal = inputs[field.envVar] ?? '';
                      return (
                        <div key={field.envVar} className="space-y-1">
                          <div className="flex items-center justify-between gap-2 text-[11px]">
                            <label
                              htmlFor={`cred-${field.envVar}`}
                              className="font-medium flex items-center gap-1.5"
                            >
                              <span>{field.label}</span>
                              <code
                                className="font-mono-code px-1 py-0.5 rounded text-[10px]"
                                style={{
                                  backgroundColor: 'var(--hce-surface)',
                                  color: 'var(--hce-text-muted)',
                                }}
                              >
                                {field.envVar}
                              </code>
                            </label>
                            <span
                              style={{
                                color: field.configured ? '#34d399' : 'var(--hce-text-muted)',
                              }}
                            >
                              {field.configured
                                ? `Saved (${field.source})`
                                : 'Not set'}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            <input
                              id={`cred-${field.envVar}`}
                              type={isRevealed ? 'text' : 'password'}
                              value={fieldVal}
                              onChange={(e) => handleInputChange(field.envVar, e.target.value)}
                              autoComplete="off"
                              spellCheck={false}
                              disabled={isSaving}
                              placeholder={
                                field.configured
                                  ? `Configured on server — enter new ${field.envVar} to update`
                                  : `Enter ${field.envVar} (write-only)...`
                              }
                              aria-label={field.label}
                              className="flex-1 min-w-[200px] px-3 py-1.5 rounded border text-xs font-mono-code outline-none"
                              style={{
                                backgroundColor: 'var(--hce-surface)',
                                borderColor: 'var(--hce-border)',
                                color: 'var(--hce-text)',
                              }}
                            />
                            <button
                              type="button"
                              onClick={() => toggleRevealField(field.envVar)}
                              aria-label={
                                isRevealed
                                  ? `Hide ${field.label}`
                                  : `Show ${field.label}`
                              }
                              title={isRevealed ? 'Hide value' : 'Show value'}
                              className="px-2 py-1.5 rounded border hover:bg-[var(--hce-surface-hover)]"
                              style={{
                                borderColor: 'var(--hce-border)',
                                color: 'var(--hce-text-muted)',
                              }}
                            >
                              {isRevealed ? (
                                <EyeOff className="w-3.5 h-3.5" />
                              ) : (
                                <Eye className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    <button
                      type="submit"
                      disabled={isSaving || !hasDraftInput}
                      className="px-3 py-1.5 rounded text-xs font-medium text-white disabled:opacity-50"
                      style={{ backgroundColor: 'var(--hce-accent)' }}
                    >
                      {isSaving
                        ? 'Saving...'
                        : hasAnyConfiguredField
                          ? 'Update Credentials'
                          : 'Save Credentials'}
                    </button>

                    <button
                      type="button"
                      disabled={isSaving || isTesting}
                      onClick={() => void handleTestConnection(provider)}
                      className="px-3 py-1.5 rounded border text-xs font-medium inline-flex items-center gap-1.5 hover:bg-[var(--hce-surface-hover)] disabled:opacity-50"
                      style={{
                        borderColor: 'var(--hce-border)',
                        color: 'var(--hce-text)',
                      }}
                    >
                      {isTesting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <PlugZap className="w-3.5 h-3.5" />
                      )}
                      <span>{isTesting ? 'Testing...' : 'Test Connection'}</span>
                    </button>

                    {hasAnyConfiguredField && (
                      <button
                        type="button"
                        disabled={isSaving || isTesting}
                        onClick={() => void handleClearProvider(provider)}
                        className="px-2.5 py-1.5 rounded border text-xs inline-flex items-center gap-1 hover:bg-[var(--hce-surface-hover)] disabled:opacity-50 ml-auto"
                        style={{
                          borderColor: 'var(--hce-border)',
                          color: 'var(--hce-danger)',
                        }}
                        title={`Remove ${provider.name} credentials`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Clear</span>
                      </button>
                    )}
                  </div>

                  {connResult && (
                    <div
                      className="text-xs px-2.5 py-1.5 rounded border"
                      style={{
                        borderColor: connResult.ok ? '#10b98144' : '#ef444444',
                        backgroundColor: connResult.ok ? '#10b98114' : '#ef444414',
                        color: connResult.ok ? '#34d399' : '#f87171',
                      }}
                    >
                      <span className="font-semibold">{connResult.statusLabel}:</span>{' '}
                      {connResult.message}
                    </div>
                  )}

                  {notice && (
                    <div
                      className="text-xs px-2.5 py-1.5 rounded border"
                      style={{
                        borderColor: notice.kind === 'success' ? '#10b98144' : '#ef444444',
                        backgroundColor: notice.kind === 'success' ? '#10b98114' : '#ef444414',
                        color: notice.kind === 'success' ? '#34d399' : 'var(--hce-danger)',
                      }}
                    >
                      {notice.text}
                    </div>
                  )}
                </form>
              );
            })}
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
            Hafiz Code Editor was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University.
          </div>
        </section>
      </div>
    </div>
  );
};
