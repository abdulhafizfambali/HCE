import JSZip from 'jszip';
import type { WorkspaceFile } from '../types/ide';
import { detectLanguageFromPath } from './languageRegistry';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'target',
  '__pycache__',
  '.venv',
]);

const TEXT_EXTENSIONS = new Set([
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rs', 'go', 'cpp', 'cc', 'c', 'h', 'hpp',
  'java', 'html', 'htm', 'css', 'scss', 'less', 'json', 'jsonc', 'md', 'mdx', 'sql',
  'yaml', 'yml', 'xml', 'svg', 'php', 'sh', 'bash', 'zsh', 'txt', 'toml', 'env', 'gitignore',
  'lock', 'ini', 'conf',
]);

function isLikelyTextFile(name: string): boolean {
  const lower = name.toLowerCase();
  if (
    lower === 'dockerfile' ||
    lower === 'makefile' ||
    lower === 'license' ||
    lower === 'readme' ||
    lower.startsWith('.env')
  ) {
    return true;
  }
  const ext = lower.includes('.') ? lower.split('.').pop() ?? '' : '';
  return TEXT_EXTENSIONS.has(ext);
}

export interface LocalFolderHandle {
  name: string;
  dirHandle: FileSystemDirectoryHandle;
  fileHandles: Map<string, FileSystemFileHandle>;
}

export function supportsFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && 'showDirectoryPicker' in window;
}

export async function openLocalDirectory(): Promise<{
  workspaceName: string;
  files: Record<string, WorkspaceFile>;
  folders: string[];
  handle: LocalFolderHandle;
}> {
  const picker = (window as unknown as {
    showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;

  const dirHandle = await picker({ mode: 'readwrite' });
  const files: Record<string, WorkspaceFile> = {};
  const folders: string[] = [];
  const fileHandles = new Map<string, FileSystemFileHandle>();
  const maxFiles = 250;
  let loadedCount = 0;

  async function walk(currentDir: FileSystemDirectoryHandle, prefix: string) {
    if (loadedCount >= maxFiles) return;
    const entries = (currentDir as unknown as {
      values: () => AsyncIterable<FileSystemHandle>;
    }).values();

    for await (const entry of entries) {
      if (loadedCount >= maxFiles) break;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (IGNORED_DIRS.has(entry.name)) continue;
        folders.push(relPath);
        await walk(entry as FileSystemDirectoryHandle, relPath);
      } else if (entry.kind === 'file') {
        if (!isLikelyTextFile(entry.name)) continue;
        const fh = entry as FileSystemFileHandle;
        const fileObj = await fh.getFile();
        if (fileObj.size > 2_000_000) continue; // skip >2MB files on initial scan
        const content = await fileObj.text();
        files[relPath] = {
          path: relPath,
          content,
          originalContent: content,
          language: detectLanguageFromPath(relPath),
          lastModified: fileObj.lastModified || Date.now(),
        };
        fileHandles.set(relPath, fh);
        loadedCount++;
      }
    }
  }

  await walk(dirHandle, '');

  return {
    workspaceName: dirHandle.name,
    files,
    folders,
    handle: {
      name: dirHandle.name,
      dirHandle,
      fileHandles,
    },
  };
}

export async function writeLocalFile(
  localHandle: LocalFolderHandle,
  relPath: string,
  content: string
): Promise<void> {
  let fileHandle = localHandle.fileHandles.get(relPath);
  if (!fileHandle) {
    const segments = relPath.split('/');
    let currentDir = localHandle.dirHandle;
    for (let i = 0; i < segments.length - 1; i++) {
      currentDir = await currentDir.getDirectoryHandle(segments[i], { create: true });
    }
    fileHandle = await currentDir.getFileHandle(segments[segments.length - 1], { create: true });
    localHandle.fileHandles.set(relPath, fileHandle);
  }
  const writable = await fileHandle.createWritable();
  await writable.write(content);
  await writable.close();
}

export async function deleteLocalFile(
  localHandle: LocalFolderHandle,
  relPath: string
): Promise<void> {
  const segments = relPath.split('/');
  let currentDir = localHandle.dirHandle;
  for (let i = 0; i < segments.length - 1; i++) {
    currentDir = await currentDir.getDirectoryHandle(segments[i]);
  }
  await currentDir.removeEntry(segments[segments.length - 1]);
  localHandle.fileHandles.delete(relPath);
}

export async function pickParentDirectoryHandle(): Promise<FileSystemDirectoryHandle> {
  const picker = (window as unknown as {
    showDirectoryPicker: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  return picker({ mode: 'readwrite' });
}

export async function materializeClonedRepoInDirectory(
  parentDirHandle: FileSystemDirectoryHandle,
  repoFolderName: string,
  files: Record<string, WorkspaceFile>,
  folders: string[]
): Promise<LocalFolderHandle> {
  const cleanRepoFolder = repoFolderName.replace(/[\\/:*?"<>|]/g, '_') || 'cloned-repo';
  const repoDirHandle = await parentDirHandle.getDirectoryHandle(cleanRepoFolder, { create: true });
  const fileHandles = new Map<string, FileSystemFileHandle>();

  const dirCache = new Map<string, FileSystemDirectoryHandle>([['', repoDirHandle]]);

  const ensureDir = async (relFolder: string): Promise<FileSystemDirectoryHandle> => {
    const clean = relFolder.replace(/^\/+|\/+$/g, '');
    if (!clean) return repoDirHandle;
    const cached = dirCache.get(clean);
    if (cached) return cached;

    const segments = clean.split('/').filter(Boolean);
    let current = repoDirHandle;
    let built = '';
    for (const seg of segments) {
      built = built ? `${built}/${seg}` : seg;
      const hit = dirCache.get(built);
      if (hit) {
        current = hit;
      } else {
        current = await current.getDirectoryHandle(seg, { create: true });
        dirCache.set(built, current);
      }
    }
    return current;
  };

  for (const folderPath of folders) {
    await ensureDir(folderPath);
  }

  for (const [relPath, file] of Object.entries(files)) {
    const cleanPath = relPath.replace(/^\/+/, '');
    if (!cleanPath) continue;
    const segments = cleanPath.split('/').filter(Boolean);
    if (segments.length === 0) continue;
    const parentRel = segments.slice(0, -1).join('/');
    const parentDir = await ensureDir(parentRel);
    const fileHandle = await parentDir.getFileHandle(segments[segments.length - 1], { create: true });
    const writable = await fileHandle.createWritable();
    await writable.write(file.content);
    await writable.close();
    fileHandles.set(cleanPath, fileHandle);
  }

  return {
    name: cleanRepoFolder,
    dirHandle: repoDirHandle,
    fileHandles,
  };
}

export async function exportWorkspaceAsZip(
  workspaceName: string,
  files: Record<string, WorkspaceFile>
): Promise<void> {
  const fileEntries = Object.values(files);
  if (fileEntries.length === 0) {
    throw new Error('Workspace has no files to export.');
  }
  const zip = new JSZip();
  for (const file of fileEntries) {
    const normalizedPath = file.path.replace(/\\/g, '/');
    const segments = normalizedPath.split('/');
    if (segments.length > 1) {
      zip.folder(segments.slice(0, -1).join('/'));
    }
    zip.file(normalizedPath, file.content, {
      createFolders: true,
      date: new Date(),
    });
  }
  const blob = await zip.generateAsync({
    type: 'blob',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
    platform: 'DOS',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  const cleanName =
    (workspaceName || 'hce-workspace').toLowerCase().replace(/[^a-z0-9-_]+/g, '-') ||
    'hce-workspace';
  a.download = `${cleanName}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
