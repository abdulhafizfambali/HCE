import { validateWorkspaceRelativePath } from './security.ts';

const IGNORED_TREE_SEGMENTS = new Set(['.git', 'build', 'node_modules', '.gradle', '__pycache__', '.venv', 'dist']);

export interface DirectoryTreeEntry {
  path: string;
  type: 'file' | 'folder';
  lines?: number;
}

export function isIgnoredWorkspacePath(relPath: string): boolean {
  const segments = relPath.split('/').filter(Boolean);
  return segments.some((seg) => IGNORED_TREE_SEGMENTS.has(seg));
}

export function listDirectoryTree(
  fileMap: Map<string, string>,
  folders: string[],
  targetPath = '',
  maxDepth = 6
): { entries: DirectoryTreeEntry[]; truncated: boolean } {
  const validatedRoot = validateWorkspaceRelativePath(targetPath || '', {
    allowEmpty: true,
    allowDotDir: true,
  });
  if (!validatedRoot.ok) {
    return { entries: [], truncated: false };
  }
  const cleanRoot = validatedRoot.path;
  const safeMaxDepth = Math.max(1, Math.min(12, Math.floor(maxDepth || 6)));
  const entries: DirectoryTreeEntry[] = [];
  const seenFolders = new Set<string>();

  const withinTarget = (p: string) => {
    if (!cleanRoot) return true;
    return p === cleanRoot || p.startsWith(`${cleanRoot}/`);
  };

  const relativeDepth = (p: string) => {
    const sub = cleanRoot ? (p === cleanRoot ? '' : p.slice(cleanRoot.length + 1)) : p;
    if (!sub) return 0;
    return sub.split('/').filter(Boolean).length;
  };

  const recordFolderChain = (relFilePath: string) => {
    const parts = relFilePath.split('/').filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      if (isIgnoredWorkspacePath(folder) || !withinTarget(folder)) continue;
      if (relativeDepth(folder) <= safeMaxDepth && !seenFolders.has(folder)) {
        seenFolders.add(folder);
        entries.push({ path: folder, type: 'folder' });
      }
    }
  };

  for (const folder of folders) {
    const clean = folder.replace(/^\/+|\/+$/g, '');
    if (!clean || isIgnoredWorkspacePath(clean) || !withinTarget(clean)) continue;
    if (relativeDepth(clean) <= safeMaxDepth && !seenFolders.has(clean)) {
      seenFolders.add(clean);
      entries.push({ path: clean, type: 'folder' });
    }
  }

  for (const [filePath, content] of fileMap.entries()) {
    const clean = filePath.replace(/^\/+/, '');
    if (!clean || isIgnoredWorkspacePath(clean) || !withinTarget(clean)) continue;
    recordFolderChain(clean);
    if (relativeDepth(clean) <= safeMaxDepth) {
      entries.push({
        path: clean,
        type: 'file',
        lines: content.split('\n').length,
      });
    }
  }

  entries.sort((a, b) => a.path.localeCompare(b.path));
  const truncated = entries.length > 300;
  return {
    entries: truncated ? entries.slice(0, 300) : entries,
    truncated,
  };
}

export interface CodebaseSearchMatch {
  path: string;
  line: number;
  text: string;
}

export function searchCodebaseRegex(
  fileMap: Map<string, string>,
  regexPattern: string,
  fileExtensionFilter?: string
): { matches: CodebaseSearchMatch[]; error?: string } {
  const pattern = (regexPattern || '').trim();
  if (!pattern) {
    return { matches: [], error: 'regex_pattern cannot be empty.' };
  }

  let regex: RegExp;
  try {
    regex = new RegExp(pattern, 'i');
  } catch (err) {
    return {
      matches: [],
      error: `Invalid regex pattern "${pattern}": ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const extFilter = (fileExtensionFilter || '')
    .split(',')
    .map((e) => e.trim().toLowerCase().replace(/^\*/, '').replace(/^\./, ''))
    .filter(Boolean);

  const matches: CodebaseSearchMatch[] = [];
  const sortedPaths = Array.from(fileMap.keys()).sort();

  for (const filePath of sortedPaths) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes('.') ? filePath.split('.').pop()?.toLowerCase() ?? '' : '';
      if (!extFilter.includes(ext)) continue;
    }

    const content = fileMap.get(filePath) ?? '';
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        matches.push({
          path: filePath,
          line: i + 1,
          text: lines[i].trim().slice(0, 220),
        });
        if (matches.length >= 80) {
          return { matches };
        }
      }
    }
  }

  return { matches };
}

export function readFileLinesWindow(
  fileMap: Map<string, string>,
  targetPath: string,
  startLine = 1,
  endLine?: number
): {
  ok: true;
  path: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  content: string;
} | {
  ok: false;
  error: string;
} {
  const checked = validateWorkspaceRelativePath(targetPath || '');
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  const clean = checked.path;
  const content = fileMap.get(clean);
  if (content === undefined) {
    return { ok: false, error: `File not found: ${clean || targetPath}` };
  }
  const allLines = content.split('\n');
  const safeStart = Math.max(1, Math.floor(startLine || 1));
  const safeEnd =
    typeof endLine === 'number' && endLine >= safeStart
      ? Math.min(allLines.length, Math.floor(endLine))
      : Math.min(allLines.length, safeStart + 249);
  const numbered = allLines
    .slice(safeStart - 1, safeEnd)
    .map((lineText, idx) => `${safeStart + idx}: ${lineText}`)
    .join('\n');

  return {
    ok: true,
    path: clean,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeEnd,
    content: numbered,
  };
}

export function applyContiguousPatch(
  originalContent: string,
  targetBlock: string,
  replacementBlock: string
): { ok: true; updatedContent: string } | { ok: false; error: string } {
  if (!targetBlock) {
    return { ok: false, error: 'target_block cannot be empty.' };
  }

  const normalizedOrig = originalContent.replace(/\r\n/g, '\n');
  const normalizedTarget = targetBlock.replace(/\r\n/g, '\n');
  const normalizedReplacement = replacementBlock.replace(/\r\n/g, '\n');

  const firstIdx = normalizedOrig.indexOf(normalizedTarget);
  if (firstIdx === -1) {
    return {
      ok: false,
      error: 'target_block was not found verbatim in the file. Call read_file_lines first to copy exact lines.',
    };
  }

  const secondIdx = normalizedOrig.indexOf(normalizedTarget, firstIdx + 1);
  if (secondIdx !== -1) {
    return {
      ok: false,
      error: 'target_block matched multiple locations in the file. Include more surrounding lines so it is unique.',
    };
  }

  const updatedContent =
    normalizedOrig.slice(0, firstIdx) +
    normalizedReplacement +
    normalizedOrig.slice(firstIdx + normalizedTarget.length);

  return { ok: true, updatedContent };
}
