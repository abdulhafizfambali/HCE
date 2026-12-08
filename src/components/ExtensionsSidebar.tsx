import React, { useEffect, useMemo, useState } from 'react';
import { Loader2, Search, Store } from 'lucide-react';
import type { ExtensionItem, ThemeId } from '../types/ide';

interface ExtensionsSidebarProps {
  extensions: ExtensionItem[];
  activeTheme: ThemeId;
  onToggleInstall: (id: string) => void;
  onInstallMarketplaceExtension: (ext: ExtensionItem) => void;
  onToggleEnable: (id: string) => void;
  onApplyTheme: (themeId: ThemeId) => void;
}

export const ExtensionsSidebar: React.FC<ExtensionsSidebarProps> = ({
  extensions,
  activeTheme,
  onToggleInstall,
  onInstallMarketplaceExtension,
  onToggleEnable,
  onApplyTheme,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<string>('All');
  const [viewTab, setViewTab] = useState<'all' | 'marketplace' | 'installed'>('all');
  const [marketplaceResults, setMarketplaceResults] = useState<ExtensionItem[]>([]);
  const [isSearching, setIsSearching] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setIsSearching(true);
      try {
        const params = new URLSearchParams();
        if (query.trim()) params.set('q', query.trim());
        if (category !== 'All') params.set('category', category);
        const res = await fetch(`/api/extensions/search?${params.toString()}`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as { extensions?: ExtensionItem[] };
        if (Array.isArray(data.extensions)) {
          setMarketplaceResults(data.extensions);
        }
      } catch {
        // ignore abort or offline fallback
      } finally {
        setIsSearching(false);
      }
    }, 280);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, category]);

  const installedById = useMemo(() => {
    const map = new Map<string, ExtensionItem>();
    for (const ext of extensions) {
      map.set(ext.id.toLowerCase(), ext);
    }
    return map;
  }, [extensions]);

  const displayedExtensions = useMemo(() => {
    const q = query.trim().toLowerCase();
    const localFiltered = extensions.filter((ext) => {
      if (viewTab === 'installed' && !ext.installed) return false;
      if (viewTab === 'marketplace' && ext.source !== 'vscode-marketplace') return false;
      if (category !== 'All' && ext.category !== category) return false;
      if (!q) return true;
      return (
        ext.name.toLowerCase().includes(q) ||
        ext.id.toLowerCase().includes(q) ||
        ext.publisher.toLowerCase().includes(q) ||
        ext.description.toLowerCase().includes(q)
      );
    });

    if (viewTab === 'installed') return localFiltered;

    const merged = [...localFiltered];
    const seen = new Set(merged.map((e) => e.id.toLowerCase()));
    for (const remote of marketplaceResults) {
      if (seen.has(remote.id.toLowerCase())) continue;
      seen.add(remote.id.toLowerCase());
      const existingState = installedById.get(remote.id.toLowerCase());
      merged.push(existingState ? { ...remote, ...existingState } : remote);
    }
    return merged;
  }, [extensions, marketplaceResults, installedById, query, category, viewTab]);

  const categories = ['All', 'Themes', 'Languages', 'Formatters & Linters', 'Productivity'];

  return (
    <div className="h-full flex flex-col select-none">
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--hce-text-muted)' }}>
          Extensions
        </span>
        <span className="font-mono-code text-[11px]" style={{ color: 'var(--hce-text-muted)' }}>
          {extensions.filter((e) => e.installed).length} installed
        </span>
      </div>

      <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: 'var(--hce-border)' }}>
        <div
          className="flex items-center gap-1.5 px-2 py-1 rounded border"
          style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
        >
          <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search VS Code Marketplace..."
            aria-label="Search VS Code Extensions Marketplace"
            className="w-full bg-transparent text-xs outline-none"
            style={{ color: 'var(--hce-text)' }}
          />
          {isSearching && <Loader2 className="w-3 h-3 animate-spin shrink-0" style={{ color: 'var(--hce-accent)' }} />}
        </div>

        <div className="flex items-center gap-1 text-[11px]">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'marketplace', label: 'VS Code Registry' },
              { id: 'installed', label: 'Installed' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setViewTab(t.id)}
              className="px-2 py-0.5 rounded font-medium transition-colors"
              style={{
                backgroundColor: viewTab === t.id ? 'var(--hce-accent)' : 'var(--hce-bg)',
                color: viewTab === t.id ? '#ffffff' : 'var(--hce-text-muted)',
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1">
          {categories.map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className="px-2 py-0.5 rounded text-[11px] font-medium transition-colors whitespace-nowrap"
                style={{
                  backgroundColor: active ? 'var(--hce-accent-soft)' : 'var(--hce-bg)',
                  color: active ? 'var(--hce-accent)' : 'var(--hce-text-muted)',
                }}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y" style={{ borderColor: 'var(--hce-border)' }}>
        {displayedExtensions.length === 0 ? (
          <div className="p-4 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            No matching VS Code extensions found.
          </div>
        ) : (
          displayedExtensions.map((ext) => {
            const installedEntry = installedById.get(ext.id.toLowerCase());
            const isInstalled = Boolean(installedEntry?.installed);
            const isEnabled = Boolean(installedEntry?.enabled);
            const isCurrentTheme = ext.themeId && activeTheme === ext.themeId;
            return (
              <div key={ext.id} className="p-3 space-y-1.5" style={{ borderColor: 'var(--hce-border)' }}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold truncate">{ext.name}</span>
                      {ext.source === 'vscode-marketplace' && (
                        <span title="VS Code Marketplace / Open VSX" className="inline-flex shrink-0">
                          <Store
                            className="w-3 h-3"
                            style={{ color: 'var(--hce-accent)' }}
                          />
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] truncate" style={{ color: 'var(--hce-text-muted)' }}>
                      {ext.publisher} · v{ext.version} · {ext.category}
                    </div>
                  </div>
                </div>
                <p className="text-xs leading-snug line-clamp-2" style={{ color: 'var(--hce-text-muted)' }}>
                  {ext.description}
                </p>
                <div className="pt-1 flex items-center gap-2 flex-wrap">
                  <button
                    type="button"
                    onClick={() => {
                      if (installedEntry) {
                        onToggleInstall(installedEntry.id);
                      } else {
                        onInstallMarketplaceExtension(ext);
                      }
                    }}
                    className="px-2.5 py-1 rounded text-[11px] font-medium transition-colors"
                    style={{
                      backgroundColor: isInstalled ? 'var(--hce-bg)' : 'var(--hce-accent)',
                      color: isInstalled ? 'var(--hce-text-muted)' : '#ffffff',
                      border: isInstalled ? '1px solid var(--hce-border)' : 'none',
                    }}
                  >
                    {isInstalled ? 'Uninstall' : 'Install'}
                  </button>

                  {isInstalled && ext.themeId && (
                    <button
                      type="button"
                      onClick={() => onApplyTheme(ext.themeId!)}
                      className="px-2.5 py-1 rounded text-[11px] font-medium transition-colors"
                      style={{
                        backgroundColor: isCurrentTheme ? 'var(--hce-accent-soft)' : 'var(--hce-accent)',
                        color: isCurrentTheme ? 'var(--hce-accent)' : '#ffffff',
                      }}
                    >
                      {isCurrentTheme ? 'Active Theme' : 'Set Color Theme'}
                    </button>
                  )}

                  {isInstalled && !ext.themeId && installedEntry && (
                    <button
                      type="button"
                      onClick={() => onToggleEnable(installedEntry.id)}
                      className="px-2.5 py-1 rounded text-[11px] font-medium border transition-colors"
                      style={{
                        borderColor: 'var(--hce-border)',
                        color: isEnabled ? 'var(--hce-success)' : 'var(--hce-text-muted)',
                      }}
                    >
                      {isEnabled ? 'Enabled' : 'Disabled'}
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
