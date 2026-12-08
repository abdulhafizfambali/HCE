import React, { useState } from 'react';
import { Package, X, Loader2, Download, CheckCircle2, ShieldAlert } from 'lucide-react';
import type { DeliverableTarget, BuildDeliverable } from '../types/ide';

interface BuildAppModalProps {
  isOpen: boolean;
  defaultAppName?: string;
  onClose: () => void;
  onBuild: (params: { target: DeliverableTarget; appName: string; packageId: string }) => Promise<BuildDeliverable | undefined>;
}

export const BuildAppModal: React.FC<BuildAppModalProps> = ({
  isOpen,
  defaultAppName = 'HCE App',
  onClose,
  onBuild,
}) => {
  const [target, setTarget] = useState<DeliverableTarget>('android-apk');
  const [appName, setAppName] = useState(defaultAppName);
  const [packageId, setPackageId] = useState('com.hce.app');
  const [isBuilding, setIsBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastDeliverable, setLastDeliverable] = useState<BuildDeliverable | null>(null);

  if (!isOpen) return null;

  const handleRunBuild = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsBuilding(true);
    setLastDeliverable(null);
    try {
      const result = await onBuild({
        target,
        appName: appName.trim() || 'HCE App',
        packageId: packageId.trim() || 'com.hce.app',
      });
      if (result) {
        setLastDeliverable(result);
      } else {
        setError('Build completed but no deliverable metadata was returned.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Build packaging failed.');
    } finally {
      setIsBuilding(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="build-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isBuilding) onClose();
      }}
    >
      <div
        className="w-full max-w-lg rounded-lg border shadow-2xl overflow-hidden text-xs flex flex-col"
        style={{
          backgroundColor: 'var(--hce-surface)',
          borderColor: 'var(--hce-border)',
          color: 'var(--hce-text)',
        }}
      >
        <div
          className="px-4 py-3 border-b flex items-center justify-between"
          style={{ backgroundColor: 'var(--hce-chrome)', borderColor: 'var(--hce-border)' }}
        >
          <div className="flex items-center gap-2 font-semibold text-sm">
            <Package className="w-4 h-4" style={{ color: 'var(--hce-accent)' }} />
            <span id="build-modal-title">App Build & Packaging Center</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isBuilding}
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleRunBuild} className="p-4 space-y-4">
          {error && (
            <div
              className="p-3 rounded border text-xs flex items-start gap-2"
              style={{
                backgroundColor: 'var(--hce-diff-del-bg)',
                borderColor: 'var(--hce-danger)',
                color: 'var(--hce-danger)',
              }}
            >
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 break-words">{error}</div>
            </div>
          )}

          {lastDeliverable && (
            <div
              className="p-3 rounded border text-xs space-y-2"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-success)',
              }}
            >
              <div className="flex items-center gap-1.5 font-semibold" style={{ color: 'var(--hce-success)' }}>
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>Build Package Ready: {lastDeliverable.filename}</span>
              </div>
              <p style={{ color: 'var(--hce-text-muted)' }}>{lastDeliverable.summary}</p>
              {lastDeliverable.instructions && (
                <p className="font-mono-code text-[11px]" style={{ color: 'var(--hce-text)' }}>
                  {lastDeliverable.instructions}
                </p>
              )}
              <div className="pt-1">
                <a
                  href={lastDeliverable.url}
                  download={lastDeliverable.filename}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-white font-medium hover:opacity-90"
                  style={{ backgroundColor: 'var(--hce-accent)' }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download {lastDeliverable.filename}</span>
                </a>
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label className="block font-medium" style={{ color: 'var(--hce-text-muted)' }}>
              Target Platform & Distribution Kit
            </label>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value as DeliverableTarget)}
              className="w-full px-3 py-2 rounded border text-xs outline-none"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            >
              <option value="android-apk">Android Application (.apk / Gradle Build Kit)</option>
              <option value="windows-exe">Windows Desktop Application (.exe / Inno Setup Kit)</option>
              <option value="macos-dmg">macOS Desktop Application (.dmg / PyInstaller Kit)</option>
              <option value="linux-appimage">Linux Desktop Application (AppImage / Standalone Kit)</option>
              <option value="desktop-python">Python Desktop Application (webview launcher & shortcut kit)</option>
              <option value="source-zip">Complete Project Source Archive (.zip)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="block font-medium" style={{ color: 'var(--hce-text-muted)' }}>
              Application Display Name
            </label>
            <input
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              placeholder="e.g. Student Management App"
              required
              className="w-full px-3 py-2 rounded border text-xs outline-none"
              style={{
                backgroundColor: 'var(--hce-bg)',
                borderColor: 'var(--hce-border)',
                color: 'var(--hce-text)',
              }}
            />
          </div>

          {target === 'android-apk' && (
            <div className="space-y-1.5">
              <label className="block font-medium" style={{ color: 'var(--hce-text-muted)' }}>
                Android Package ID (Namespace / Application ID)
              </label>
              <input
                type="text"
                value={packageId}
                onChange={(e) => setPackageId(e.target.value)}
                placeholder="com.example.app"
                className="w-full px-3 py-2 rounded border text-xs outline-none font-mono-code"
                style={{
                  backgroundColor: 'var(--hce-bg)',
                  borderColor: 'var(--hce-border)',
                  color: 'var(--hce-text)',
                }}
              />
            </div>
          )}

          <div
            className="p-3 rounded border text-[11px] space-y-1"
            style={{
              backgroundColor: 'var(--hce-chrome)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text-muted)',
            }}
          >
            <div className="font-semibold" style={{ color: 'var(--hce-text)' }}>Build Architecture Note</div>
            <div>
              HCE packages your workspace files into production-ready build kits for Android, Windows, macOS, Linux, and Python. Compiled debug APKs are generated automatically when Gradle is available on the host container.
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--hce-border)' }}>
            <button
              type="button"
              onClick={onClose}
              disabled={isBuilding}
              className="px-3 py-1.5 rounded border hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
              style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text-muted)' }}
            >
              Close
            </button>
            <button
              type="submit"
              disabled={isBuilding}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded text-white font-medium disabled:opacity-40 hover:opacity-90 transition-opacity"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              {isBuilding ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Packaging &amp; Building...</span>
                </>
              ) : (
                <>
                  <Package className="w-3.5 h-3.5" />
                  <span>Build &amp; Package App</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
