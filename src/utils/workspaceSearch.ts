import type { FileTreeNode, SearchMatch, SearchResultGroup, WorkspaceFile } from '../types/ide';

export interface SearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  useRegex?: boolean;
  maxResultsPerFile?: number;
}

export function buildFileTree(
  files: Record<string, WorkspaceFile>,
  extraFolders: string[] = []
): FileTreeNode[] {
  const rootMap = new Map<string, FileTreeNode>();

  const ensureFolder = (folderPath: string): FileTreeNode => {
    if (rootMap.has(folderPath)) {
      return rootMap.get(folderPath)!;
    }
    const parts = folderPath.split('/');
    const name = parts[parts.length - 1];
    const node: FileTreeNode = {
      name,
      path: folderPath,
      type: 'folder',
      children: [],
    };
    rootMap.set(folderPath, node);

    if (parts.length > 1) {
      const parentPath = parts.slice(0, -1).join('/');
      const parent = ensureFolder(parentPath);
      if (!parent.children!.some((c) => c.path === folderPath)) {
        parent.children!.push(node);
      }
    }
    return node;
  };

  for (const folderPath of extraFolders) {
    const clean = folderPath.replace(/^\/+|\/+$/g, '');
    if (clean) ensureFolder(clean);
  }

  for (const file of Object.values(files)) {
    const parts = file.path.split('/');
    const fileNode: FileTreeNode = {
      name: parts[parts.length - 1],
      path: file.path,
      type: 'file',
      language: file.language,
    };
    if (parts.length > 1) {
      const parentPath = parts.slice(0, -1).join('/');
      const parent = ensureFolder(parentPath);
      parent.children!.push(fileNode);
    } else {
      rootMap.set(file.path, fileNode);
    }
  }

  const topLevel: FileTreeNode[] = [];
  for (const [key, node] of rootMap.entries()) {
    if (!key.includes('/')) {
      topLevel.push(node);
    }
  }

  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    for (const node of nodes) {
      if (node.children) sortNodes(node.children);
    }
    return nodes;
  };

  return sortNodes(topLevel);
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function searchWorkspaceFiles(
  files: Record<string, WorkspaceFile>,
  query: string,
  options: SearchOptions = {}
): SearchResultGroup[] {
  const trimmed = query;
  if (!trimmed) return [];

  const {
    caseSensitive = false,
    wholeWord = false,
    useRegex = false,
    maxResultsPerFile = 50,
  } = options;

  let patternSource = useRegex ? trimmed : escapeRegExp(trimmed);
  if (wholeWord) {
    patternSource = `\\b${patternSource}\\b`;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(patternSource, caseSensitive ? 'g' : 'gi');
  } catch {
    return [];
  }

  const results: SearchResultGroup[] = [];
  const sortedPaths = Object.keys(files).sort();

  for (const filePath of sortedPaths) {
    const file = files[filePath];
    const lines = file.content.split('\n');
    const matches: SearchMatch[] = [];

    for (let i = 0; i < lines.length; i++) {
      const lineText = lines[i];
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(lineText)) !== null) {
        matches.push({
          line: i + 1,
          column: match.index + 1,
          length: Math.max(1, match[0].length),
          lineText,
        });
        if (match[0].length === 0) regex.lastIndex++;
        if (matches.length >= maxResultsPerFile) break;
      }
      if (matches.length >= maxResultsPerFile) break;
    }

    if (matches.length > 0) {
      results.push({ path: filePath, matches });
    }
  }

  return results;
}

export function fuzzyFilterPaths(paths: string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...paths].sort();

  const scored: Array<{ path: string; score: number }> = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const base = lower.split('/').pop() ?? lower;
    if (base === q) {
      scored.push({ path: p, score: 1000 });
      continue;
    }
    if (base.startsWith(q)) {
      scored.push({ path: p, score: 800 - base.length });
      continue;
    }
    if (lower.includes(q)) {
      scored.push({ path: p, score: 500 - lower.indexOf(q) });
      continue;
    }
    // Subsequence fuzzy match
    let qi = 0;
    let consecutive = 0;
    let bonus = 0;
    for (let i = 0; i < lower.length && qi < q.length; i++) {
      if (lower[i] === q[qi]) {
        qi++;
        consecutive++;
        bonus += consecutive * 4;
      } else {
        consecutive = 0;
      }
    }
    if (qi === q.length) {
      scored.push({ path: p, score: 100 + bonus - p.length * 0.2 });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
  return scored.map((s) => s.path);
}
