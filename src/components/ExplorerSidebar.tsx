import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FilePlus,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Globe,
  Pencil,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { FileTreeNode, WorkspaceFile } from '../types/ide';
import { buildFileTree } from '../utils/workspaceSearch';
import { getLanguageMeta } from '../utils/languageRegistry';

interface ExplorerSidebarProps {
  workspaceName: string;
  isLocalFolder: boolean;
  files: Record<string, WorkspaceFile>;
  folders: string[];
  activeFilePath: string | null;
  onOpenFile: (path: string) => void;
  onCreateFile: (path: string) => void;
  onCreateFolder: (path: string) => void;
  onRenameFile: (oldPath: string, newPath: string) => void;
  onDeleteFile: (path: string) => void;
  onOpenLocalFolder: () => void;
  onCloneRepo: () => void;
  hasGitRemote?: boolean;
  isPulling?: boolean;
  onPullRepo?: () => void;
  onOpenLiveServer?: (path: string) => void;
}

export const ExplorerSidebar: React.FC<ExplorerSidebarProps> = ({
  workspaceName,
  isLocalFolder,
  files,
  folders,
  activeFilePath,
  onOpenFile,
  onCreateFile,
  onCreateFolder,
  onRenameFile,
  onDeleteFile,
  onOpenLocalFolder,
  onCloneRepo,
  hasGitRemote = false,
  isPulling = false,
  onPullRepo,
  onOpenLiveServer,
}) => {
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({
    src: true,
    'src/app': true,
    'src/utils': true,
    services: true,
    crates: true,
    cmd: true,
    scripts: true,
  });
  const [creatingMode, setCreatingMode] = useState<'file' | 'folder' | null>(null);
  const [createValue, setCreateValue] = useState('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    node: FileTreeNode;
  } | null>(null);

  useEffect(() => {
    const onClick = () => setContextMenu(null);
    window.addEventListener('click', onClick);
    return () => window.removeEventListener('click', onClick);
  }, []);

  const initializedWsRef = React.useRef<string>('');
  useEffect(() => {
    if (!workspaceName) {
      initializedWsRef.current = '';
      return;
    }
    const wsKey = `${workspaceName}:${folders.slice(0, 5).join(',')}`;
    if (initializedWsRef.current === wsKey) return;
    initializedWsRef.current = wsKey;
    setExpandedFolders((prev) => {
      const next = { ...prev };
      for (const f of folders) {
        if (!f.includes('/')) {
          next[f] = true;
        }
      }
      return next;
    });
  }, [workspaceName, folders]);

  const tree = useMemo(() => buildFileTree(files, folders), [files, folders]);
  const totalFiles = Object.keys(files).length;

  const toggleFolder = (folderPath: string) => {
    setExpandedFolders((prev) => ({
      ...prev,
      [folderPath]: !prev[folderPath],
    }));
  };

  const handleCreateSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = createValue.trim().replace(/^\/+|\/+$/g, '');
    if (!cleaned) {
      setCreatingMode(null);
      return;
    }
    if (creatingMode === 'file') {
      onCreateFile(cleaned);
    } else if (creatingMode === 'folder') {
      onCreateFolder(cleaned);
      setExpandedFolders((prev) => ({ ...prev, [cleaned]: true }));
    }
    setCreateValue('');
    setCreatingMode(null);
  };

  const handleRenameSubmit = (e: React.FormEvent, oldPath: string) => {
    e.preventDefault();
    const cleaned = renameValue.trim().replace(/^\/+|\/+$/g, '');
    if (cleaned && cleaned !== oldPath) {
      onRenameFile(oldPath, cleaned);
    }
    setRenamingPath(null);
    setRenameValue('');
  };

  const renderNode = (node: FileTreeNode, depth: number) => {
    if (node.type === 'folder') {
      const isExpanded = Boolean(expandedFolders[node.path]);
      const childCount = node.children?.length ?? 0;
      const guideLeftPx = depth * 14 + 15;
      return (
        <div key={node.path}>
          <button
            type="button"
            onClick={() => toggleFolder(node.path)}
            aria-expanded={isExpanded}
            className="w-full h-7 pr-2 flex items-center gap-1.5 text-left text-xs hover:bg-[var(--hce-surface-hover)] transition-colors"
            style={{
              paddingLeft: `${depth * 14 + 8}px`,
              color: 'var(--hce-text)',
            }}
          >
            {isExpanded ? (
              <ChevronDown className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--hce-text-muted)' }} />
            )}
            <span className="truncate font-medium flex-1">{node.name}</span>
          </button>
          {isExpanded && (
            <div className="relative" data-folder-guide={node.path}>
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 w-px z-[1]"
                style={{
                  left: `${guideLeftPx}px`,
                  backgroundColor: 'var(--hce-border)',
                }}
              />
              {childCount > 0 ? (
                node.children!.map((child) => renderNode(child, depth + 1))
              ) : (
                <div
                  className="h-6 flex items-center text-[11px] italic"
                  style={{
                    paddingLeft: `${(depth + 1) * 14 + 14}px`,
                    color: 'var(--hce-text-muted)',
                  }}
                >
                  (empty folder)
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    const file = files[node.path];
    const isDirty = file ? file.content !== file.originalContent : false;
    const isActive = activeFilePath === node.path;
    const meta = getLanguageMeta(node.language ?? 'plaintext');

    if (renamingPath === node.path) {
      return (
        <form
          key={node.path}
          onSubmit={(e) => handleRenameSubmit(e, node.path)}
          className="px-2 py-0.5"
          style={{ paddingLeft: `${depth * 14 + 10}px` }}
        >
          <input
            autoFocus
            type="text"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onBlur={() => setRenamingPath(null)}
            aria-label={`Rename ${node.name}`}
            className="w-full px-1.5 py-0.5 text-xs rounded border outline-none font-mono-code"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-accent)',
              color: 'var(--hce-text)',
            }}
          />
        </form>
      );
    }

    return (
      <div
        key={node.path}
        onContextMenu={(e) => {
          e.preventDefault();
          setContextMenu({ x: e.clientX, y: e.clientY, node });
        }}
        className="group relative flex items-center h-7 pr-1.5 transition-colors"
        style={{
          backgroundColor: isActive ? 'var(--hce-accent-soft)' : 'transparent',
        }}
      >
        <button
          type="button"
          onClick={() => onOpenFile(node.path)}
          className="flex-1 min-w-0 h-full flex items-center gap-2 text-left text-xs hover:bg-[var(--hce-surface-hover)]"
          style={{
            paddingLeft: `${depth * 14 + 10}px`,
            color: isActive ? 'var(--hce-text)' : 'var(--hce-text-muted)',
          }}
        >
          <span
            className="font-mono-code text-[9px] font-semibold w-6 shrink-0 text-center"
            style={{ color: meta.color }}
          >
            {meta.shortTag}
          </span>
          <span
            className="truncate"
            style={{ color: isActive ? 'var(--hce-text)' : undefined }}
          >
            {node.name}
          </span>
          {isDirty && (
            <span
              className="text-[11px] font-semibold shrink-0"
              style={{ color: 'var(--hce-warning)' }}
              title="Modified"
            >
              M
            </span>
          )}
        </button>

        <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setRenamingPath(node.path);
              setRenameValue(node.path);
            }}
            aria-label={`Rename ${node.path}`}
            title="Rename file"
            className="p-1 rounded hover:bg-[var(--hce-surface)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={() => onDeleteFile(node.path)}
            aria-label={`Delete ${node.path}`}
            title="Delete file"
            className="p-1 rounded hover:bg-[var(--hce-surface)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>

        {contextMenu && contextMenu.node.path === node.path && (
          <div
            className="fixed z-50 py-1 rounded-md shadow-xl border text-xs min-w-[190px]"
            style={{
              top: `${Math.min(contextMenu.y, window.innerHeight - 180)}px`,
              left: `${Math.min(contextMenu.x, window.innerWidth - 210)}px`,
              backgroundColor: 'var(--hce-surface)',
              borderColor: 'var(--hce-border)',
              color: 'var(--hce-text)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {(node.path.endsWith('.html') || node.path.endsWith('.htm')) && (
              <button
                type="button"
                onClick={() => {
                  const p = contextMenu.node.path;
                  setContextMenu(null);
                  onOpenLiveServer?.(p);
                }}
                className="w-full px-3 py-2 text-left flex items-center gap-2 hover:bg-[var(--hce-surface-hover)] font-semibold text-[var(--hce-accent)]"
              >
                <Globe className="w-4 h-4" />
                <span>Open with Live Server</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onOpenFile(contextMenu.node.path);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[var(--hce-surface-hover)]"
            >
              <span>Open File</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setRenamingPath(contextMenu.node.path);
                setRenameValue(contextMenu.node.path);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[var(--hce-surface-hover)]"
            >
              <Pencil className="w-3.5 h-3.5 opacity-70" />
              <span>Rename</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onDeleteFile(contextMenu.node.path);
                setContextMenu(null);
              }}
              className="w-full px-3 py-1.5 text-left flex items-center gap-2 hover:bg-[var(--hce-surface-hover)] text-red-500"
            >
              <Trash2 className="w-3.5 h-3.5 opacity-70" />
              <span>Delete</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="h-full flex flex-col select-none">
      <div
        className="h-9 px-3 flex items-center justify-between border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)' }}
      >
        <span className="text-[11px] font-semibold tracking-wider uppercase" style={{ color: 'var(--hce-text-muted)' }}>
          Explorer
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setCreatingMode('file');
              setCreateValue('');
            }}
            aria-label="New File"
            title="New File"
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <FilePlus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setCreatingMode('folder');
              setCreateValue('');
            }}
            aria-label="New Folder"
            title="New Folder"
            className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
            style={{ color: 'var(--hce-text-muted)' }}
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
          {!workspaceName && totalFiles === 0 && (
            <>
              <button
                type="button"
                onClick={onOpenLocalFolder}
                aria-label="Open Local Folder"
                title="Mount Local Desktop Folder"
                className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
                style={{ color: 'var(--hce-text-muted)' }}
              >
                <FolderOpen className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={onCloneRepo}
                aria-label="Clone GitHub Repository"
                title="Clone GitHub Repository"
                className="p-1 rounded hover:bg-[var(--hce-surface-hover)]"
                style={{ color: 'var(--hce-text-muted)' }}
              >
                <GitBranch className="w-3.5 h-3.5" />
              </button>
            </>
          )}
          {hasGitRemote && onPullRepo && (
            <button
              type="button"
              onClick={onPullRepo}
              disabled={isPulling}
              aria-label="Pull Latest from GitHub"
              title="Pull Latest from GitHub"
              className="p-1 rounded hover:bg-[var(--hce-surface-hover)] disabled:opacity-40"
              style={{ color: 'var(--hce-accent)' }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isPulling ? 'animate-spin' : ''}`} />
            </button>
          )}
        </div>
      </div>

      {/* Workspace Root Header */}
      <div
        className="px-3 py-1.5 flex items-center justify-between text-xs border-b shrink-0"
        style={{ borderColor: 'var(--hce-border)', backgroundColor: 'var(--hce-bg)' }}
      >
        <span className="font-semibold truncate">
          {workspaceName || 'No Folder Opened'}
        </span>
        {totalFiles > 0 && (
          <span className="font-mono-code text-[11px] shrink-0" style={{ color: 'var(--hce-text-muted)' }}>
            {totalFiles} files {isLocalFolder ? '· Disk' : ''}
          </span>
        )}
      </div>

      {creatingMode && (
        <form onSubmit={handleCreateSubmit} className="p-2 border-b" style={{ borderColor: 'var(--hce-border)' }}>
          <input
            autoFocus
            type="text"
            value={createValue}
            onChange={(e) => setCreateValue(e.target.value)}
            placeholder={
              creatingMode === 'file'
                ? 'e.g. src/utils/helper.ts'
                : 'e.g. src/components'
            }
            aria-label={creatingMode === 'file' ? 'New file path' : 'New folder path'}
            className="w-full px-2 py-1 text-xs rounded border outline-none font-mono-code"
            style={{
              backgroundColor: 'var(--hce-bg)',
              borderColor: 'var(--hce-accent)',
              color: 'var(--hce-text)',
            }}
          />
          <div className="mt-1.5 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setCreatingMode(null)}
              className="px-2 py-0.5 text-[11px] rounded hover:bg-[var(--hce-surface-hover)]"
              style={{ color: 'var(--hce-text-muted)' }}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-2 py-0.5 text-[11px] rounded text-white"
              style={{ backgroundColor: 'var(--hce-accent)' }}
            >
              Create
            </button>
          </div>
        </form>
      )}

      {/* Scrollable File Tree */}
      <div className="flex-1 overflow-y-auto py-1">
        {tree.length === 0 ? (
          <div className="p-4 space-y-3 text-xs" style={{ color: 'var(--hce-text-muted)' }}>
            <p className="leading-relaxed">
              You have not yet opened a folder. Open a local folder from disk, clone a GitHub repository, or create a new file.
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={onOpenLocalFolder}
                className="w-full px-3 py-1.5 rounded text-xs font-medium text-white transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--hce-accent)' }}
              >
                Open Folder
              </button>
              <button
                type="button"
                onClick={onCloneRepo}
                className="w-full px-3 py-1.5 rounded border text-xs font-medium hover:bg-[var(--hce-surface-hover)] transition-colors"
                style={{ borderColor: 'var(--hce-border)', color: 'var(--hce-text)' }}
              >
                Clone Repository
              </button>
            </div>
          </div>
        ) : (
          tree.map((node) => renderNode(node, 0))
        )}
      </div>
    </div>
  );
};
