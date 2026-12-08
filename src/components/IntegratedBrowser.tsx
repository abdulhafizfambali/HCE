import React, { useEffect, useState } from 'react';
import { RefreshCw, ArrowLeft, ArrowRight, ExternalLink, Smartphone, Monitor, Tablet, Globe } from 'lucide-react';
import type { WorkspaceFile } from '../types/ide';

export interface PreviewSessionInfo {
  previewId: string;
  previewToken: string;
}

interface IntegratedBrowserProps {
  files: WorkspaceFile[];
  activeFilePath: string | null;
  previewSession?: PreviewSessionInfo | null;
}

function buildIsolatedPreviewUrl(
  filePath: string,
  previewSession?: PreviewSessionInfo | null
): string {
  const clean = filePath.replace(/^\/+/, '').split('?')[0] || 'index.html';
  const encoded = clean
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/') || 'index.html';
  if (previewSession?.previewId && previewSession?.previewToken) {
    return `/api/preview/s/${encodeURIComponent(previewSession.previewId)}/${encoded}?pt=${encodeURIComponent(previewSession.previewToken)}`;
  }
  return `/api/preview/${encoded}`;
}

function extractPreviewSubpath(currentUrl: string): string | null {
  if (currentUrl.startsWith('/api/preview/s/')) {
    const withoutQuery = currentUrl.split('?')[0];
    const rest = withoutQuery.replace(/^\/api\/preview\/s\/[^/]+\/?/, '');
    return decodeURIComponent(rest || 'index.html');
  }
  if (currentUrl.startsWith('/api/preview/')) {
    const withoutQuery = currentUrl.split('?')[0];
    const rest = withoutQuery.replace(/^\/api\/preview\/?/, '');
    return decodeURIComponent(rest || 'index.html');
  }
  return null;
}

export const IntegratedBrowser: React.FC<IntegratedBrowserProps> = ({
  files,
  activeFilePath,
  previewSession,
}) => {
  const defaultHtmlFile = files.find((f) => f.path.endsWith('.html'))?.path || activeFilePath || 'index.html';
  const [url, setUrl] = useState<string>(
    defaultHtmlFile.startsWith('http://') || defaultHtmlFile.startsWith('https://')
      ? defaultHtmlFile
      : buildIsolatedPreviewUrl(defaultHtmlFile, previewSession)
  );
  const [inputUrl, setInputUrl] = useState<string>(url);
  const [deviceMode, setDeviceMode] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [key, setKey] = useState<number>(0);

  useEffect(() => {
    if (!previewSession?.previewId || !previewSession?.previewToken) return;
    setUrl((prevUrl) => {
      const sub = extractPreviewSubpath(prevUrl);
      if (sub === null) return prevUrl;
      const nextUrl = buildIsolatedPreviewUrl(sub, previewSession);
      if (nextUrl === prevUrl) return prevUrl;
      setInputUrl(nextUrl);
      setKey((prev) => prev + 1);
      return nextUrl;
    });
  }, [previewSession]);

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    let target = inputUrl.trim();
    if (!target) return;
    if (/^(?:javascript|data|vbscript|file):/i.test(target)) {
      return;
    }
    if (target.startsWith('http://') || target.startsWith('https://')) {
      setUrl(target);
      setInputUrl(target);
      setKey((prev) => prev + 1);
      return;
    }
    if (!target.startsWith('/api/preview')) {
      target = buildIsolatedPreviewUrl(target, previewSession);
    } else if (previewSession && !target.startsWith('/api/preview/s/')) {
      const sub = extractPreviewSubpath(target) || 'index.html';
      target = buildIsolatedPreviewUrl(sub, previewSession);
    }
    setUrl(target);
    setInputUrl(target);
    setKey((prev) => prev + 1);
  };

  const handleRefresh = () => {
    setKey((prev) => prev + 1);
  };

  const handleQuickSelect = (path: string) => {
    const previewUrl = buildIsolatedPreviewUrl(path, previewSession);
    setUrl(previewUrl);
    setInputUrl(previewUrl);
    setKey((prev) => prev + 1);
  };

  const htmlFiles = files.filter((f) => f.path.endsWith('.html') || f.path.endsWith('.htm') || f.path.endsWith('.svg'));

  return (
    <div
      className="flex-1 min-h-0 flex flex-col h-full"
      style={{ backgroundColor: 'var(--hce-bg)', color: 'var(--hce-text)' }}
    >
      {/* Browser Toolbar */}
      <div
        className="flex items-center gap-2 px-3 py-2 border-b select-none flex-wrap"
        style={{ backgroundColor: 'var(--hce-surface)', borderColor: 'var(--hce-border)' }}
      >
        <div className="flex items-center gap-1">
          <button
            type="button"
            title="Go Back"
            onClick={handleRefresh}
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] text-xs opacity-60 hover:opacity-100"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Go Forward"
            onClick={handleRefresh}
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] text-xs opacity-60 hover:opacity-100"
          >
            <ArrowRight className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Reload Frame"
            onClick={handleRefresh}
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)] text-xs"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleNavigate} className="flex-1 flex items-center min-w-[220px]">
          <div
            className="flex items-center w-full px-2.5 py-1 rounded border gap-2 font-mono-code text-xs"
            style={{ backgroundColor: 'var(--hce-bg)', borderColor: 'var(--hce-border)' }}
          >
            <Globe className="w-3.5 h-3.5 opacity-50 shrink-0" />
            <input
              type="text"
              value={inputUrl}
              onChange={(e) => setInputUrl(e.target.value)}
              className="bg-transparent border-none outline-none w-full text-xs"
              placeholder="Enter URL or file path (e.g. index.html)"
            />
          </div>
        </form>

        <div className="flex items-center gap-1 border-l pl-2" style={{ borderColor: 'var(--hce-border)' }}>
          <button
            type="button"
            title="Desktop View"
            onClick={() => setDeviceMode('desktop')}
            className={`p-1.5 rounded text-xs ${deviceMode === 'desktop' ? 'bg-[var(--hce-accent-soft)] text-[var(--hce-accent)]' : 'opacity-60 hover:opacity-100'}`}
          >
            <Monitor className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Tablet View"
            onClick={() => setDeviceMode('tablet')}
            className={`p-1.5 rounded text-xs ${deviceMode === 'tablet' ? 'bg-[var(--hce-accent-soft)] text-[var(--hce-accent)]' : 'opacity-60 hover:opacity-100'}`}
          >
            <Tablet className="w-4 h-4" />
          </button>
          <button
            type="button"
            title="Mobile View"
            onClick={() => setDeviceMode('mobile')}
            className={`p-1.5 rounded text-xs ${deviceMode === 'mobile' ? 'bg-[var(--hce-accent-soft)] text-[var(--hce-accent)]' : 'opacity-60 hover:opacity-100'}`}
          >
            <Smartphone className="w-4 h-4" />
          </button>

          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            title="Open in New Tab"
            className="p-1.5 rounded hover:bg-[var(--hce-surface-hover)] opacity-70 hover:opacity-100 ml-1"
          >
            <ExternalLink className="w-4 h-4" />
          </a>
        </div>
      </div>

      {/* Quick HTML files selector if any */}
      {htmlFiles.length > 0 && (
        <div
          className="flex items-center gap-2 px-3 py-1.5 border-b text-[11px] overflow-x-auto"
          style={{ backgroundColor: 'var(--hce-surface)', borderColor: 'var(--hce-border)' }}
        >
          <span className="font-semibold opacity-70 shrink-0">Live Pages:</span>
          {htmlFiles.map((hf) => (
            <button
              key={hf.path}
              type="button"
              onClick={() => handleQuickSelect(hf.path)}
              className="px-2 py-0.5 rounded border hover:bg-[var(--hce-surface-hover)] font-mono-code shrink-0"
              style={{ borderColor: 'var(--hce-border)' }}
            >
              {hf.path}
            </button>
          ))}
        </div>
      )}

      {/* Browser Viewport */}
      <div className="flex-1 min-h-0 flex items-center justify-center p-2 sm:p-4 bg-[var(--hce-bg)] overflow-auto">
        <div
          className={`h-full w-full bg-white rounded-lg shadow-xl overflow-hidden transition-all duration-300 flex flex-col ${
            deviceMode === 'mobile'
              ? 'max-w-[390px] max-h-[844px] border-8 border-gray-800 rounded-3xl'
              : deviceMode === 'tablet'
                ? 'max-w-[768px] max-h-[1024px] border-8 border-gray-800 rounded-2xl'
                : 'w-full h-full'
          }`}
        >
          <iframe
            key={key}
            src={url}
            title="HCE Live Preview"
            className="w-full flex-1 border-none bg-white"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        </div>
      </div>
    </div>
  );
};
