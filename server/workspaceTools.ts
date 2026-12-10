import path from 'node:path';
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
    typeof endLine === 'number' && endLine === -1
      ? allLines.length
      : typeof endLine === 'number' && endLine >= safeStart
        ? Math.min(allLines.length, Math.floor(endLine))
        : Math.min(allLines.length, safeStart + 999);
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

export function editFileLines(
  originalContent: string,
  startLine: number,
  endLine: number,
  replacementContent: string
): { ok: true; updatedContent: string; linesReplaced: number } | { ok: false; error: string } {
  const allLines = originalContent.split('\n');
  const safeStart = Math.max(1, Math.floor(startLine));
  const safeEnd = Math.min(allLines.length, Math.floor(endLine));
  if (safeStart > allLines.length || safeStart > safeEnd) {
    return {
      ok: false,
      error: `Invalid line range ${startLine}..${endLine} for file with ${allLines.length} lines.`,
    };
  }
  const before = allLines.slice(0, safeStart - 1);
  const after = allLines.slice(safeEnd);
  const replacementLines = replacementContent.split('\n');
  const updatedLines = [...before, ...replacementLines, ...after];
  return {
    ok: true,
    updatedContent: updatedLines.join('\n'),
    linesReplaced: safeEnd - safeStart + 1,
  };
}

export function appendFileContent(
  originalContent: string | undefined,
  contentToAppend: string
): { ok: true; updatedContent: string; lineCount: number; appendedLines: number } {
  const existing = originalContent ?? '';
  let updated: string;
  if (!existing) {
    updated = contentToAppend;
  } else if (existing.endsWith('\n')) {
    updated = existing + contentToAppend;
  } else {
    updated = existing + '\n' + contentToAppend;
  }
  return {
    ok: true,
    updatedContent: updated,
    lineCount: updated.split('\n').length,
    appendedLines: contentToAppend.split('\n').length,
  };
}

export interface FileMetadataResult {
  ok: boolean;
  path: string;
  exists: boolean;
  lineCount: number;
  byteSize: number;
  charCount: number;
  extension: string;
  languageGuess: string;
  symbolCount: number;
  topSymbols: Array<{ name: string; kind: string; line: number }>;
  error?: string;
}

export interface SymbolDefinitionMatch {
  path: string;
  line: number;
  kind: 'function' | 'class' | 'interface' | 'type' | 'enum' | 'method' | 'component' | 'variable' | 'route';
  name: string;
  signature: string;
}

export interface SymbolReferenceMatch {
  path: string;
  line: number;
  isDefinition: boolean;
  text: string;
}

export interface ProjectStructureReport {
  totalFiles: number;
  totalFolders: number;
  stacks: string[];
  packageName?: string;
  scripts: Record<string, string>;
  dependencies: string[];
  devDependencies: string[];
  entryPoints: string[];
  testFiles: string[];
  configFiles: string[];
  topLevelFolders: Array<{ folder: string; fileCount: number }>;
}

function guessLanguageFromExtension(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'ts':
      return 'TypeScript';
    case 'tsx':
      return 'TypeScript React';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript';
    case 'jsx':
      return 'JavaScript React';
    case 'py':
      return 'Python';
    case 'html':
    case 'htm':
      return 'HTML';
    case 'css':
    case 'scss':
      return 'CSS';
    case 'json':
      return 'JSON';
    case 'java':
      return 'Java';
    case 'c':
    case 'h':
      return 'C';
    case 'cpp':
    case 'cc':
    case 'hpp':
      return 'C++';
    case 'md':
      return 'Markdown';
    default:
      return ext ? ext.toUpperCase() : 'Plain Text';
  }
}

export function extractFileSymbols(filePath: string, content: string): SymbolDefinitionMatch[] {
  const symbols: SymbolDefinitionMatch[] = [];
  const lower = filePath.toLowerCase();
  const ext = lower.includes('.') ? lower.split('.').pop() ?? '' : '';
  const lines = content.split('\n');
  const seen = new Set<string>();

  const pushSym = (
    line: number,
    kind: SymbolDefinitionMatch['kind'],
    name: string,
    rawLine: string
  ) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const key = `${line}:${cleanName}`;
    if (seen.has(key)) return;
    seen.add(key);
    symbols.push({
      path: filePath,
      line,
      kind,
      name: cleanName,
      signature: rawLine.trim().slice(0, 140),
    });
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
      continue;
    }

    if (ext === 'py') {
      const pyClass = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (pyClass) {
        pushSym(i + 1, 'class', pyClass[1], raw);
        continue;
      }
      const pyDef = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (pyDef) {
        const isMethod = /^\s+/.test(raw);
        pushSym(i + 1, isMethod ? 'method' : 'function', pyDef[1], raw);
        continue;
      }
      continue;
    }

    if (ext === 'java' || ext === 'c' || ext === 'cpp' || ext === 'cc' || ext === 'h' || ext === 'hpp') {
      const cls = trimmed.match(/^(?:public|private|protected|abstract|final|static|\s)*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (cls) {
        pushSym(i + 1, 'class', cls[1], raw);
        continue;
      }
      const iface = trimmed.match(/^(?:public\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (iface) {
        pushSym(i + 1, 'interface', iface[1], raw);
        continue;
      }
      const fn = trimmed.match(/^(?:public|private|protected|static|final|inline|virtual|extern|const|\s)*[A-Za-z_][A-Za-z0-9_<>:*&\s]*?\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const)?\s*\{?$/);
      if (fn && !['if', 'for', 'while', 'switch', 'catch'].includes(fn[1])) {
        pushSym(i + 1, 'function', fn[1], raw);
        continue;
      }
      continue;
    }

    // JS / TS / JSX / TSX
    const fnMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (fnMatch) {
      const name = fnMatch[1];
      const kind = /^[A-Z]/.test(name) && (ext === 'tsx' || ext === 'jsx') ? 'component' : 'function';
      pushSym(i + 1, kind, name, raw);
      continue;
    }

    const clsMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (clsMatch) {
      pushSym(i + 1, 'class', clsMatch[1], raw);
      continue;
    }

    const ifaceMatch = trimmed.match(/^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (ifaceMatch) {
      pushSym(i + 1, 'interface', ifaceMatch[1], raw);
      continue;
    }

    const typeMatch = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (typeMatch) {
      pushSym(i + 1, 'type', typeMatch[1], raw);
      continue;
    }

    const enumMatch = trimmed.match(/^(?:export\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (enumMatch) {
      pushSym(i + 1, 'enum', enumMatch[1], raw);
      continue;
    }

    const constFnMatch = trimmed.match(
      /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=]+)?\s*=\s*(?:React\.memo|React\.forwardRef|async\s*\(|\(|[A-Za-z_$][A-Za-z0-9_$]*\s*=>|function\b)/
    );
    if (constFnMatch) {
      const name = constFnMatch[1];
      const kind = /^[A-Z]/.test(name) && (ext === 'tsx' || ext === 'jsx') ? 'component' : 'function';
      pushSym(i + 1, kind, name, raw);
      continue;
    }

    const routeMatch = trimmed.match(/^(?:app|router)\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/);
    if (routeMatch) {
      pushSym(i + 1, 'route', `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`, raw);
    }
  }

  return symbols;
}

export function readFileWithChunking(
  fileMap: Map<string, string>,
  targetPath: string,
  startLine = 1,
  maxLines = 400
): {
  ok: boolean;
  path: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  truncated: boolean;
  nextStartLine?: number;
  content: string;
  error?: string;
} {
  const checked = validateWorkspaceRelativePath(targetPath || '');
  if (!checked.ok) {
    return {
      ok: false,
      path: targetPath,
      totalLines: 0,
      startLine: 1,
      endLine: 0,
      truncated: false,
      content: '',
      error: checked.error,
    };
  }
  const clean = checked.path;
  const raw = fileMap.get(clean);
  if (raw === undefined) {
    return {
      ok: false,
      path: clean,
      totalLines: 0,
      startLine: 1,
      endLine: 0,
      truncated: false,
      content: '',
      error: `File not found: ${clean || targetPath}`,
    };
  }
  const allLines = raw.split('\n');
  const safeStart = Math.max(1, Math.floor(startLine || 1));
  const safeWindow = Math.max(1, Math.min(1200, Math.floor(maxLines || 400)));
  const safeEnd = Math.min(allLines.length, safeStart + safeWindow - 1);
  const numbered = allLines
    .slice(safeStart - 1, safeEnd)
    .map((lineText, idx) => `${safeStart + idx}: ${lineText}`)
    .join('\n');
  const truncated = safeEnd < allLines.length;
  return {
    ok: true,
    path: clean,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeEnd,
    truncated,
    nextStartLine: truncated ? safeEnd + 1 : undefined,
    content: numbered,
  };
}

export function getFileMetadata(
  fileMap: Map<string, string>,
  targetPath: string
): FileMetadataResult {
  const checked = validateWorkspaceRelativePath(targetPath || '');
  if (!checked.ok) {
    return {
      ok: false,
      path: targetPath,
      exists: false,
      lineCount: 0,
      byteSize: 0,
      charCount: 0,
      extension: '',
      languageGuess: 'Unknown',
      symbolCount: 0,
      topSymbols: [],
      error: checked.error,
    };
  }
  const clean = checked.path;
  const content = fileMap.get(clean);
  if (content === undefined) {
    return {
      ok: false,
      path: clean,
      exists: false,
      lineCount: 0,
      byteSize: 0,
      charCount: 0,
      extension: '',
      languageGuess: 'Unknown',
      symbolCount: 0,
      topSymbols: [],
      error: `File not found: ${clean}`,
    };
  }
  const ext = clean.includes('.') ? clean.split('.').pop()?.toLowerCase() ?? '' : '';
  const symbols = extractFileSymbols(clean, content);
  return {
    ok: true,
    path: clean,
    exists: true,
    lineCount: content.split('\n').length,
    byteSize: Buffer.byteLength(content, 'utf8'),
    charCount: content.length,
    extension: ext,
    languageGuess: guessLanguageFromExtension(ext),
    symbolCount: symbols.length,
    topSymbols: symbols.slice(0, 30).map((s) => ({ name: s.name, kind: s.kind, line: s.line })),
  };
}

export function searchSymbolsInWorkspace(
  fileMap: Map<string, string>,
  query = '',
  fileExtensionFilter?: string
): { symbols: SymbolDefinitionMatch[]; totalMatched: number } {
  const q = query.trim().toLowerCase();
  const extFilter = (fileExtensionFilter || '')
    .split(',')
    .map((e) => e.trim().toLowerCase().replace(/^\*/, '').replace(/^\./, ''))
    .filter(Boolean);

  const matched: SymbolDefinitionMatch[] = [];
  for (const filePath of Array.from(fileMap.keys()).sort()) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes('.') ? filePath.split('.').pop()?.toLowerCase() ?? '' : '';
      if (!extFilter.includes(ext)) continue;
    }
    const syms = extractFileSymbols(filePath, fileMap.get(filePath) ?? '');
    for (const sym of syms) {
      if (!q || sym.name.toLowerCase().includes(q) || sym.signature.toLowerCase().includes(q)) {
        matched.push(sym);
      }
    }
  }
  return {
    symbols: matched.slice(0, 100),
    totalMatched: matched.length,
  };
}

export function findSymbolReferences(
  fileMap: Map<string, string>,
  symbolName: string,
  fileExtensionFilter?: string
): { references: SymbolReferenceMatch[]; totalMatched: number; error?: string } {
  const cleanSym = symbolName.trim();
  if (!cleanSym) {
    return { references: [], totalMatched: 0, error: 'symbol_name cannot be empty.' };
  }
  const escaped = cleanSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRegex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
  const extFilter = (fileExtensionFilter || '')
    .split(',')
    .map((e) => e.trim().toLowerCase().replace(/^\*/, '').replace(/^\./, ''))
    .filter(Boolean);

  const refs: SymbolReferenceMatch[] = [];
  let total = 0;
  for (const filePath of Array.from(fileMap.keys()).sort()) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes('.') ? filePath.split('.').pop()?.toLowerCase() ?? '' : '';
      if (!extFilter.includes(ext)) continue;
    }
    const content = fileMap.get(filePath) ?? '';
    const defLines = new Set(
      extractFileSymbols(filePath, content)
        .filter((s) => s.name === cleanSym)
        .map((s) => s.line)
    );
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (wordRegex.test(lines[i])) {
        total++;
        if (refs.length < 100) {
          refs.push({
            path: filePath,
            line: i + 1,
            isDefinition: defLines.has(i + 1),
            text: lines[i].trim().slice(0, 220),
          });
        }
      }
    }
  }
  return { references: refs, totalMatched: total };
}

export function inspectProjectStructure(
  fileMap: Map<string, string>,
  folders: string[]
): ProjectStructureReport {
  const keys = Array.from(fileMap.keys()).filter((k) => !isIgnoredWorkspacePath(k)).sort();
  const folderCounts = new Map<string, number>();
  const stacksSet = new Set<string>();
  const entryPoints: string[] = [];
  const testFiles: string[] = [];
  const configFiles: string[] = [];
  let packageName: string | undefined;
  let scripts: Record<string, string> = {};
  let dependencies: string[] = [];
  let devDependencies: string[] = [];

  for (const k of keys) {
    const top = k.includes('/') ? k.split('/')[0] : '(root)';
    folderCounts.set(top, (folderCounts.get(top) ?? 0) + 1);
    const lower = k.toLowerCase();
    const base = path.posix.basename(lower);
    if (
      /^(index|main|app|server|manage)\.(html|ts|tsx|js|jsx|mjs|py|java|c|cpp)$/.test(base) ||
      /^(src|server|app)\/(index|main|app|server)\.(ts|tsx|js|jsx|py)$/.test(lower)
    ) {
      entryPoints.push(k);
    }
    if (/(?:^|\/)(?:tests?|__tests__)\/|(?:\.test\.|\.spec\.|_test\.py$|test_.*\.py$)/.test(lower)) {
      testFiles.push(k);
    }
    if (
      /^(package\.json|tsconfig\.json|vite\.config\..*|requirements\.txt|pyproject\.toml|pom\.xml|build\.gradle.*|cmakelists\.txt|makefile|\.env\.example|firebase\.json|vercel\.json|netlify\.toml)$/.test(
        base
      )
    ) {
      configFiles.push(k);
    }
    if (lower.endsWith('.ts') || lower.endsWith('.tsx')) stacksSet.add('TypeScript');
    if (lower.endsWith('.py')) stacksSet.add('Python');
    if (lower.endsWith('.java')) stacksSet.add('Java');
    if (/\.(c|cpp|cc|h|hpp)$/.test(lower)) stacksSet.add('C/C++');
    if (lower.endsWith('.html')) stacksSet.add('Web/HTML');
  }

  const pkgRaw = fileMap.get('package.json');
  if (pkgRaw) {
    stacksSet.add('Node.js');
    try {
      const parsed = JSON.parse(pkgRaw) as {
        name?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (typeof parsed.name === 'string') packageName = parsed.name;
      if (parsed.scripts && typeof parsed.scripts === 'object') scripts = parsed.scripts;
      if (parsed.dependencies && typeof parsed.dependencies === 'object') {
        dependencies = Object.keys(parsed.dependencies);
      }
      if (parsed.devDependencies && typeof parsed.devDependencies === 'object') {
        devDependencies = Object.keys(parsed.devDependencies);
      }
      const allDeps = new Set([...dependencies, ...devDependencies]);
      if (allDeps.has('react') || allDeps.has('react-dom')) stacksSet.add('React');
      if (allDeps.has('vite')) stacksSet.add('Vite');
      if (allDeps.has('express')) stacksSet.add('Express');
    } catch {
      // malformed package.json captured elsewhere
    }
  }

  if (fileMap.has('requirements.txt') || fileMap.has('pyproject.toml')) {
    stacksSet.add('Python');
  }

  return {
    totalFiles: keys.length,
    totalFolders: new Set(folders.filter((f) => !isIgnoredWorkspacePath(f))).size,
    stacks: Array.from(stacksSet),
    packageName,
    scripts,
    dependencies,
    devDependencies,
    entryPoints: entryPoints.slice(0, 20),
    testFiles: testFiles.slice(0, 25),
    configFiles: configFiles.slice(0, 20),
    topLevelFolders: Array.from(folderCounts.entries()).map(([folder, fileCount]) => ({
      folder,
      fileCount,
    })),
  };
}

export function insertCodeAtLocation(
  originalContent: string,
  codeToInsert: string,
  options: {
    lineNumber?: number;
    anchorText?: string;
    position?: 'before' | 'after';
  }
): { ok: true; updatedContent: string; insertedAtLine: number } | { ok: false; error: string } {
  const normalizedOrig = originalContent.replace(/\r\n/g, '\n');
  const normalizedInsert = codeToInsert.replace(/\r\n/g, '\n');
  const lines = normalizedOrig.split('\n');
  const pos = options.position ?? 'after';

  if (typeof options.anchorText === 'string' && options.anchorText.length > 0) {
    const anchor = options.anchorText.replace(/\r\n/g, '\n');
    const firstIdx = normalizedOrig.indexOf(anchor);
    if (firstIdx === -1) {
      return {
        ok: false,
        error: 'anchor_text was not found in the file. Read the target region first to supply a unique anchor.',
      };
    }
    const secondIdx = normalizedOrig.indexOf(anchor, firstIdx + 1);
    if (secondIdx !== -1) {
      return {
        ok: false,
        error: 'anchor_text matched multiple locations. Provide a longer, unique anchor.',
      };
    }

    const beforeAnchor = normalizedOrig.slice(0, firstIdx);
    const afterAnchorStart = firstIdx + anchor.length;
    const anchorStartLine = beforeAnchor.split('\n').length;

    let updatedContent: string;
    let insertedAtLine: number;
    if (pos === 'before') {
      const needsTrailingNewline = normalizedInsert && !normalizedInsert.endsWith('\n') ? '\n' : '';
      updatedContent = beforeAnchor + normalizedInsert + needsTrailingNewline + normalizedOrig.slice(firstIdx);
      insertedAtLine = anchorStartLine;
    } else {
      const needsLeadingNewline =
        !normalizedOrig.slice(0, afterAnchorStart).endsWith('\n') &&
        normalizedInsert &&
        !normalizedInsert.startsWith('\n')
          ? '\n'
          : '';
      const afterSlice = normalizedOrig.slice(afterAnchorStart);
      const needsTrailingNewline =
        afterSlice.length > 0 &&
        !afterSlice.startsWith('\n') &&
        !normalizedInsert.endsWith('\n')
          ? '\n'
          : '';
      updatedContent =
        normalizedOrig.slice(0, afterAnchorStart) +
        needsLeadingNewline +
        normalizedInsert +
        needsTrailingNewline +
        afterSlice;
      insertedAtLine = normalizedOrig.slice(0, afterAnchorStart).split('\n').length + (needsLeadingNewline ? 1 : 0);
    }

    return { ok: true, updatedContent, insertedAtLine };
  }

  if (typeof options.lineNumber === 'number' && Number.isFinite(options.lineNumber)) {
    const rawLine = Math.max(1, Math.min(lines.length + 1, Math.floor(options.lineNumber)));
    const insertIdx = pos === 'before' ? rawLine - 1 : Math.min(lines.length, rawLine);
    const insertLines = normalizedInsert.split('\n');
    const updatedLines = [...lines.slice(0, insertIdx), ...insertLines, ...lines.slice(insertIdx)];
    return {
      ok: true,
      updatedContent: updatedLines.join('\n'),
      insertedAtLine: insertIdx + 1,
    };
  }

  return { ok: false, error: 'Provide either anchor_text or line_number to insert_code.' };
}

export function replaceTextScoped(
  originalContent: string,
  oldText: string,
  newText: string,
  replaceAll = false
): { ok: true; updatedContent: string; replacements: number } | { ok: false; error: string } {
  if (!oldText) {
    return { ok: false, error: 'old_text cannot be empty.' };
  }
  const normalizedOrig = originalContent.replace(/\r\n/g, '\n');
  const normalizedOld = oldText.replace(/\r\n/g, '\n');
  const normalizedNew = newText.replace(/\r\n/g, '\n');

  const firstIdx = normalizedOrig.indexOf(normalizedOld);
  if (firstIdx === -1) {
    return {
      ok: false,
      error: 'old_text was not found verbatim in file. Read the section first before replacing.',
    };
  }

  if (!replaceAll) {
    const secondIdx = normalizedOrig.indexOf(normalizedOld, firstIdx + 1);
    if (secondIdx !== -1) {
      return {
        ok: false,
        error: 'old_text appears multiple times. Include surrounding context or pass replace_all: true.',
      };
    }
    return {
      ok: true,
      updatedContent:
        normalizedOrig.slice(0, firstIdx) +
        normalizedNew +
        normalizedOrig.slice(firstIdx + normalizedOld.length),
      replacements: 1,
    };
  }

  const parts = normalizedOrig.split(normalizedOld);
  return {
    ok: true,
    updatedContent: parts.join(normalizedNew),
    replacements: parts.length - 1,
  };
}

export function editSymbolBlock(
  originalContent: string,
  filePath: string,
  symbolName: string,
  replacementCode: string
): {
  ok: true;
  updatedContent: string;
  startLine: number;
  endLine: number;
  linesBefore: number;
  linesAfter: number;
} | { ok: false; error: string } {
  const cleanName = symbolName.trim();
  if (!cleanName) {
    return { ok: false, error: 'symbol_name cannot be empty.' };
  }

  const normalized = originalContent.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const symbols = extractFileSymbols(filePath, normalized);
  const targetSym = symbols.find((s) => s.name === cleanName);
  if (!targetSym) {
    return {
      ok: false,
      error: `Symbol "${cleanName}" definition not found in ${filePath}. Use search_symbols or read_file to inspect available symbols.`,
    };
  }

  const startIdx = targetSym.line - 1;
  const isPython = filePath.toLowerCase().endsWith('.py');
  let endIdx = startIdx;

  if (isPython) {
    const defIndentMatch = lines[startIdx].match(/^(\s*)/);
    const defIndent = defIndentMatch ? defIndentMatch[1].length : 0;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln.trim() || ln.trim().startsWith('#')) {
        continue;
      }
      const indentMatch = ln.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;
      if (indent <= defIndent) {
        break;
      }
      endIdx = i;
    }
  } else {
    let braceDepth = 0;
    let sawOpenBrace = false;
    for (let i = startIdx; i < lines.length; i++) {
      const ln = lines[i];
      let inSingle = false;
      let inDouble = false;
      let inBacktick = false;
      let escaped = false;
      for (let c = 0; c < ln.length; c++) {
        const ch = ln[c];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === '\\') {
          escaped = true;
          continue;
        }
        if (!inDouble && !inBacktick && ch === "'") {
          inSingle = !inSingle;
          continue;
        }
        if (!inSingle && !inBacktick && ch === '"') {
          inDouble = !inDouble;
          continue;
        }
        if (!inSingle && !inDouble && ch === '`') {
          inBacktick = !inBacktick;
          continue;
        }
        if (!inSingle && !inDouble && !inBacktick) {
          if (ch === '/' && ln[c + 1] === '/') break;
          if (ch === '{') {
            braceDepth++;
            sawOpenBrace = true;
          } else if (ch === '}') {
            braceDepth--;
          }
        }
      }
      endIdx = i;
      if (sawOpenBrace && braceDepth <= 0) {
        break;
      }
      if (!sawOpenBrace && ln.trim().endsWith(';')) {
        break;
      }
    }
  }

  const replacementLines = replacementCode.replace(/\r\n/g, '\n').split('\n');
  const nextLines = [...lines.slice(0, startIdx), ...replacementLines, ...lines.slice(endIdx + 1)];
  return {
    ok: true,
    updatedContent: nextLines.join('\n'),
    startLine: startIdx + 1,
    endLine: endIdx + 1,
    linesBefore: lines.length,
    linesAfter: nextLines.length,
  };
}

export function renameSymbolAcrossWorkspace(
  fileMap: Map<string, string>,
  symbolName: string,
  newName: string,
  targetPaths?: string[]
): {
  ok: boolean;
  updates: Array<{ path: string; updatedContent: string; replacements: number }>;
  totalReplacements: number;
  error?: string;
} {
  const oldSym = symbolName.trim();
  const nextSym = newName.trim();
  if (!oldSym || !nextSym) {
    return { ok: false, updates: [], totalReplacements: 0, error: 'Both symbol_name and new_name are required.' };
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nextSym)) {
    return {
      ok: false,
      updates: [],
      totalReplacements: 0,
      error: `Invalid target identifier "${nextSym}".`,
    };
  }
  if (oldSym === nextSym) {
    return { ok: true, updates: [], totalReplacements: 0 };
  }

  const escaped = oldSym.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, 'g');
  const allowedTargets = targetPaths && targetPaths.length > 0 ? new Set(targetPaths.map((p) => p.replace(/^\/+/, ''))) : null;

  const updates: Array<{ path: string; updatedContent: string; replacements: number }> = [];
  let totalReplacements = 0;

  for (const [filePath, content] of Array.from(fileMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (allowedTargets && !allowedTargets.has(filePath)) continue;
    let count = 0;
    const updatedContent = content.replace(regex, () => {
      count++;
      return nextSym;
    });
    if (count > 0) {
      updates.push({ path: filePath, updatedContent, replacements: count });
      totalReplacements += count;
    }
  }

  return {
    ok: true,
    updates,
    totalReplacements,
  };
}

export type FreeHostingProvider =
  | 'hce-live-preview'
  | 'github-pages'
  | 'vercel'
  | 'netlify'
  | 'cloudflare-pages'
  | 'firebase-hosting'
  | 'render'
  | 'surge';

export interface FreeHostingResult {
  ok: boolean;
  provider: FreeHostingProvider;
  liveUrl: string;
  previewUrl?: string;
  filesToCreate: Array<{ path: string; content: string; rationale: string }>;
  instructions: string[];
  message: string;
}

export function stageFreeHostingDeployment(params: {
  provider: FreeHostingProvider;
  projectName?: string;
  repoUrl?: string;
  entryHtmlPath?: string;
  buildOutputDir?: string;
}): FreeHostingResult {
  const cleanName = (params.projectName || 'my-app').toLowerCase().replace(/[^a-z0-9_-]/g, '-');
  const filesToCreate: Array<{ path: string; content: string; rationale: string }> = [];
  const instructions: string[] = [];
  let liveUrl = '';

  switch (params.provider) {
    case 'hce-live-preview': {
      liveUrl = `/api/preview/${cleanName}/index.html`;
      instructions.push(
        'Your application is immediately hosted on the HCE Live Server.',
        `Access URL: ${liveUrl}`,
        'Supports live hot reload, client-side routing, and integrated AI gateway endpoints.'
      );
      break;
    }
    case 'github-pages': {
      let owner = 'username';
      if (params.repoUrl) {
        const match = params.repoUrl.match(/github\.com[/:]([^/]+)\/([^/.]+)/);
        if (match) owner = match[1];
      }
      liveUrl = `https://${owner}.github.io/${cleanName}/`;
      filesToCreate.push({
        path: '.github/workflows/deploy.yml',
        content: `name: Deploy to GitHub Pages

on:
  push:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Setup Pages
        uses: actions/configure-pages@v4
      - name: Upload artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: '${params.buildOutputDir || '.'}'
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
`,
        rationale: 'Configure automated free GitHub Pages deployment workflow.',
      });
      instructions.push(
        '1. Commit and push code to your GitHub repository main branch.',
        '2. In GitHub, navigate to Settings -> Pages -> Build and deployment -> Source: GitHub Actions.',
        `3. Your website will be live at: ${liveUrl}`
      );
      break;
    }
    case 'vercel': {
      liveUrl = `https://${cleanName}.vercel.app`;
      filesToCreate.push({
        path: 'vercel.json',
        content: JSON.stringify(
          {
            version: 2,
            rewrites: [{ source: '/(.*)', destination: '/index.html' }],
          },
          null,
          2
        ),
        rationale: 'Configure free static SPA hosting and routing on Vercel.',
      });
      instructions.push(
        '1. Connect your repository at https://vercel.com/new or run `npx vercel` in the terminal.',
        `2. Free deployment is automatic and published at: ${liveUrl}`
      );
      break;
    }
    case 'netlify': {
      liveUrl = `https://${cleanName}.netlify.app`;
      filesToCreate.push({
        path: 'netlify.toml',
        content: `[build]
  publish = "${params.buildOutputDir || '.'}"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`,
        rationale: 'Configure Netlify free hosting build and SPA routing rules.',
      });
      instructions.push(
        '1. Deploy via Netlify Drop (drag & drop folder at https://app.netlify.com/drop) or run `npx netlify deploy --prod`.',
        `2. Your website will be live at: ${liveUrl}`
      );
      break;
    }
    case 'cloudflare-pages': {
      liveUrl = `https://${cleanName}.pages.dev`;
      filesToCreate.push({
        path: 'wrangler.toml',
        content: `name = "${cleanName}"
compatibility_date = "2024-01-01"
pages_build_output_dir = "${params.buildOutputDir || '.'}"
`,
        rationale: 'Configure Cloudflare Pages free static deployment configuration.',
      });
      instructions.push(
        '1. Connect GitHub repository at Cloudflare Pages dashboard (https://dash.cloudflare.com) or run `npx wrangler pages deploy`.',
        `2. Your website will be live with free global CDN at: ${liveUrl}`
      );
      break;
    }
    case 'firebase-hosting': {
      liveUrl = `https://${cleanName}.web.app`;
      filesToCreate.push({
        path: 'firebase.json',
        content: JSON.stringify(
          {
            hosting: {
              public: params.buildOutputDir || '.',
              ignore: ['firebase.json', '**/.*', '**/node_modules/**'],
              rewrites: [{ source: '**', destination: '/index.html' }],
            },
          },
          null,
          2
        ),
        rationale: 'Configure Firebase Hosting free tier deployment.',
      });
      instructions.push(
        '1. Run `npx firebase-tools login` and `npx firebase-tools deploy --only hosting` in the terminal.',
        `2. Your website will be published live at: ${liveUrl}`
      );
      break;
    }
    case 'surge': {
      liveUrl = `https://${cleanName}.surge.sh`;
      instructions.push(
        `1. Run \`npx surge ${params.buildOutputDir || '.'} ${cleanName}.surge.sh\` in the terminal.`,
        `2. Instant free static hosting live at: ${liveUrl}`
      );
      break;
    }
    case 'render': {
      liveUrl = `https://${cleanName}.onrender.com`;
      filesToCreate.push({
        path: 'render.yaml',
        content: `services:
  - type: web
    name: ${cleanName}
    env: static
    staticPublishPath: ${params.buildOutputDir || '.'}
`,
        rationale: 'Configure free static site deployment on Render.',
      });
      instructions.push(
        '1. Connect your repository at https://dashboard.render.com.',
        `2. Automatic deployment will publish your site at: ${liveUrl}`
      );
      break;
    }
  }

  return {
    ok: true,
    provider: params.provider,
    liveUrl,
    previewUrl: `/api/preview/${cleanName}/index.html`,
    filesToCreate,
    instructions,
    message: `Free hosting configured for ${params.provider}. Live website link: ${liveUrl}`,
  };
}
