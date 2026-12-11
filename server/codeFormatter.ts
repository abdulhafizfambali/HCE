import path from 'node:path';
import prettier from 'prettier';
import * as esbuild from 'esbuild';

export interface FormatSourceOptions {
  filePath: string;
  content: string;
  workspaceFiles?: ReadonlyMap<string, { content: string } | string>;
  originalContent?: string;
  isSurgicalEdit?: boolean;
}

export interface FormatSourceResult {
  formatted: string;
  changed: boolean;
  formatterUsed: string;
  skippedReason?: string;
}

export interface ResolvedFormatConfig {
  tabWidth: number;
  useTabs: boolean;
  singleQuote: boolean;
  semi: boolean;
  trailingComma: 'none' | 'es5' | 'all';
  printWidth: number;
  endOfLine: 'lf' | 'crlf';
  insertFinalNewline: boolean;
  hasExplicitPrettierConfig: boolean;
  explicitIndentSize?: number;
}

const SKIP_PATH_PATTERNS = [
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)\.venv(\/|$)/i,
  /(^|\/)venv(\/|$)/i,
  /(^|\/)dist(\/|$)/i,
  /(^|\/)dist-server(\/|$)/i,
  /(^|\/)build(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /\.min\.(js|mjs|cjs|css)$/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|bun\.lockb|Cargo\.lock|poetry\.lock)$/i,
  /(^|\/)\.env(\.|$)/i,
];

const PRETTIER_PARSER_BY_EXT: Record<string, string> = {
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  js: 'babel',
  mjs: 'babel',
  cjs: 'babel',
  jsx: 'babel',
  ts: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  tsx: 'typescript',
  json: 'json',
  md: 'markdown',
  mdx: 'markdown',
  yaml: 'yaml',
  yml: 'yaml',
};

const BRACE_LANGUAGE_EXTS = new Set([
  'c',
  'h',
  'cpp',
  'cc',
  'cxx',
  'hpp',
  'hh',
  'java',
  'cs',
  'go',
  'rs',
  'php',
]);

const PYTHON_EXTS = new Set(['py', 'pyw']);

function getWorkspaceFileText(
  workspaceFiles: ReadonlyMap<string, { content: string } | string> | undefined,
  targetPath: string
): string | undefined {
  if (!workspaceFiles) return undefined;
  const direct = workspaceFiles.get(targetPath);
  if (typeof direct === 'string') return direct;
  if (direct && typeof direct.content === 'string') return direct.content;

  // Also check nested project roots if workspace has a single root folder
  const suffix = `/${targetPath}`;
  for (const [key, val] of workspaceFiles.entries()) {
    if (key === targetPath || key.endsWith(suffix)) {
      return typeof val === 'string' ? val : val.content;
    }
  }
  return undefined;
}

function getFileExtension(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/')).toLowerCase();
  const idx = base.lastIndexOf('.');
  return idx !== -1 ? base.slice(idx + 1) : '';
}

function parseEditorConfigForFile(
  editorConfigText: string,
  filePath: string
): Partial<ResolvedFormatConfig> {
  const result: Partial<ResolvedFormatConfig> = {};
  const ext = getFileExtension(filePath);
  const baseName = path.posix.basename(filePath.replace(/\\/g, '/'));
  let activeMatches = false;

  const matchesSection = (pattern: string): boolean => {
    const clean = pattern.trim();
    if (clean === '*') return true;
    if (clean.startsWith('*.{') && clean.endsWith('}')) {
      const exts = clean
        .slice(3, -1)
        .split(',')
        .map((s) => s.trim().toLowerCase());
      return exts.includes(ext);
    }
    if (clean.startsWith('*.')) {
      return ext === clean.slice(2).toLowerCase();
    }
    return baseName === clean;
  };

  for (const rawLine of editorConfigText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      activeMatches = matchesSection(line.slice(1, -1));
      continue;
    }
    if (!activeMatches) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = line.slice(eqIdx + 1).trim().toLowerCase();
    if (key === 'indent_style') {
      result.useTabs = val === 'tab';
    } else if (key === 'indent_size') {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 8) {
        result.tabWidth = n;
        result.explicitIndentSize = n;
      }
    } else if (key === 'end_of_line') {
      if (val === 'crlf') result.endOfLine = 'crlf';
      else if (val === 'lf') result.endOfLine = 'lf';
    } else if (key === 'insert_final_newline') {
      result.insertFinalNewline = val !== 'false';
    } else if (key === 'max_line_length') {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 40 && n <= 200) {
        result.printWidth = n;
      }
    }
  }
  return result;
}

function inferStyleFromExistingContent(
  originalContent: string,
  ext: string
): Partial<ResolvedFormatConfig> {
  const inferred: Partial<ResolvedFormatConfig> = {};
  const lines = originalContent.split(/\r?\n/);

  let twoSpaceHits = 0;
  let fourSpaceHits = 0;
  let tabHits = 0;
  let singleQuotes = 0;
  let doubleQuotes = 0;
  let semiEnds = 0;
  let nonSemiJsEnds = 0;

  for (const line of lines.slice(0, 250)) {
    if (/^\t+\S/.test(line)) tabHits++;
    else if (/^ {4}\S/.test(line)) fourSpaceHits++;
    else if (/^ {2}\S/.test(line)) twoSpaceHits++;

    if (ext === 'js' || ext === 'jsx' || ext === 'ts' || ext === 'tsx' || ext === 'mjs' || ext === 'cjs') {
      const sq = (line.match(/'[^'\n]*'/g) ?? []).length;
      const dq = (line.match(/"[^"\n]*"/g) ?? []).length;
      singleQuotes += sq;
      doubleQuotes += dq;
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('/*')) {
        if (trimmed.endsWith(';')) semiEnds++;
        else if (/^(import |export |const |let |var |return )/.test(trimmed) && !/[{([,]$/.test(trimmed)) {
          nonSemiJsEnds++;
        }
      }
    }
  }

  if (tabHits > twoSpaceHits + fourSpaceHits && tabHits >= 2) {
    inferred.useTabs = true;
  } else if (fourSpaceHits > twoSpaceHits * 2 && fourSpaceHits >= 3) {
    inferred.tabWidth = 4;
  } else if (twoSpaceHits >= 2) {
    inferred.tabWidth = 2;
  }

  if (singleQuotes + doubleQuotes >= 3) {
    inferred.singleQuote = singleQuotes >= doubleQuotes;
  }
  if (semiEnds + nonSemiJsEnds >= 3) {
    inferred.semi = semiEnds >= nonSemiJsEnds;
  }

  return inferred;
}

export function detectProjectFormattingConfig(
  filePath: string,
  workspaceFiles?: ReadonlyMap<string, { content: string } | string>,
  originalContent?: string
): ResolvedFormatConfig {
  const ext = getFileExtension(filePath);
  const isFourSpaceDefault = PYTHON_EXTS.has(ext) || BRACE_LANGUAGE_EXTS.has(ext);
  const config: ResolvedFormatConfig = {
    tabWidth: isFourSpaceDefault ? 4 : 2,
    useTabs: false,
    singleQuote: ext !== 'css' && ext !== 'scss' && ext !== 'less' && ext !== 'html' && ext !== 'htm' && ext !== 'json',
    semi: true,
    trailingComma: 'es5',
    printWidth: 100,
    endOfLine: 'lf',
    insertFinalNewline: true,
    hasExplicitPrettierConfig: false,
  };

  // 1. Apply .editorconfig if present
  const editorConfigText = getWorkspaceFileText(workspaceFiles, '.editorconfig');
  if (editorConfigText) {
    Object.assign(config, parseEditorConfigForFile(editorConfigText, filePath));
  }

  // 2. Apply pyproject.toml [tool.black] / [tool.ruff] if present
  const pyprojectText = getWorkspaceFileText(workspaceFiles, 'pyproject.toml');
  if (pyprojectText && PYTHON_EXTS.has(ext)) {
    const lineLenMatch = pyprojectText.match(/line-length\s*=\s*(\d+)/i);
    if (lineLenMatch) {
      const n = Number.parseInt(lineLenMatch[1], 10);
      if (Number.isFinite(n) && n >= 60 && n <= 160) config.printWidth = n;
    }
    const indentWidthMatch = pyprojectText.match(/indent-width\s*=\s*(\d+)/i);
    if (indentWidthMatch) {
      const n = Number.parseInt(indentWidthMatch[1], 10);
      if (Number.isFinite(n) && n >= 2 && n <= 8) {
        config.tabWidth = n;
        config.explicitIndentSize = n;
      }
    }
  }

  // 3. Apply .clang-format IndentWidth if present
  const clangFormatText = getWorkspaceFileText(workspaceFiles, '.clang-format');
  if (clangFormatText && BRACE_LANGUAGE_EXTS.has(ext)) {
    const indentMatch = clangFormatText.match(/IndentWidth:\s*(\d+)/i);
    if (indentMatch) {
      const n = Number.parseInt(indentMatch[1], 10);
      if (Number.isFinite(n) && n >= 2 && n <= 8) {
        config.tabWidth = n;
        config.explicitIndentSize = n;
      }
    }
  }

  // 4. Apply Prettier config (.prettierrc, .prettierrc.json, or package.json#prettier)
  const applyPrettierObj = (raw: Record<string, unknown>) => {
    config.hasExplicitPrettierConfig = true;
    if (typeof raw.tabWidth === 'number' && raw.tabWidth >= 1 && raw.tabWidth <= 8) {
      config.tabWidth = raw.tabWidth;
      config.explicitIndentSize = raw.tabWidth;
    }
    if (typeof raw.useTabs === 'boolean') config.useTabs = raw.useTabs;
    if (typeof raw.singleQuote === 'boolean') config.singleQuote = raw.singleQuote;
    if (typeof raw.semi === 'boolean') config.semi = raw.semi;
    if (raw.trailingComma === 'none' || raw.trailingComma === 'es5' || raw.trailingComma === 'all') {
      config.trailingComma = raw.trailingComma;
    }
    if (typeof raw.printWidth === 'number' && raw.printWidth >= 40 && raw.printWidth <= 200) {
      config.printWidth = raw.printWidth;
    }
    if (raw.endOfLine === 'crlf' || raw.endOfLine === 'lf') {
      config.endOfLine = raw.endOfLine;
    }
  };

  const prettierrcText =
    getWorkspaceFileText(workspaceFiles, '.prettierrc.json') ??
    getWorkspaceFileText(workspaceFiles, '.prettierrc');
  if (prettierrcText) {
    try {
      const parsed = JSON.parse(prettierrcText) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        applyPrettierObj(parsed as Record<string, unknown>);
      }
    } catch {
      // Ignore non-JSON .prettierrc formats cleanly
    }
  }

  if (!config.hasExplicitPrettierConfig) {
    const pkgText = getWorkspaceFileText(workspaceFiles, 'package.json');
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText) as { prettier?: unknown };
        if (pkg?.prettier && typeof pkg.prettier === 'object' && !Array.isArray(pkg.prettier)) {
          applyPrettierObj(pkg.prettier as Record<string, unknown>);
        }
      } catch {
        // ignore invalid package.json
      }
    }
  }

  // 5. If editing an existing file with no explicit Prettier config, respect its predominant style
  if (!config.hasExplicitPrettierConfig && originalContent && originalContent.split('\n').length >= 10) {
    Object.assign(config, inferStyleFromExistingContent(originalContent, ext));
  }

  return config;
}

export function shouldSkipFormatting(filePath: string, content: string): string | null {
  if (!content || !content.trim()) return 'empty_content';
  if (content.length > 300_000) return 'file_too_large';
  const normalized = filePath.replace(/\\/g, '/').replace(/^\/+/, '');
  for (const pat of SKIP_PATH_PATTERNS) {
    if (pat.test(normalized)) return 'excluded_asset_or_lockfile';
  }
  return null;
}

function stripAllWhitespace(text: string): string {
  return text.replace(/\s+/g, '');
}

async function validateJsTsSyntax(code: string, ext: string): Promise<boolean> {
  const loaderMap: Record<string, esbuild.Loader> = {
    js: 'js',
    mjs: 'js',
    cjs: 'js',
    jsx: 'jsx',
    ts: 'ts',
    mts: 'ts',
    cts: 'ts',
    tsx: 'tsx',
  };
  const loader = loaderMap[ext];
  if (!loader) return true;
  try {
    await esbuild.transform(code, {
      loader,
      target: 'esnext',
      format: 'esm',
    });
    return true;
  } catch {
    return false;
  }
}

function hasBalancedBracesAndStrings(code: string): boolean {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;

  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];

    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) return false;
    }
  }

  return depth === 0 && quote === null && !inBlockComment;
}

function formatBraceLanguageSource(
  source: string,
  config: ResolvedFormatConfig
): string {
  const indentUnit = config.useTabs ? '\t' : ' '.repeat(config.tabWidth);
  const normalized = source.replace(/\r\n/g, '\n');

  // Tokenize carefully while preserving strings, chars, comments, and preprocessor directives
  const outLines: string[] = [];
  let currentLine = '';
  let indentLevel = 0;
  let parenDepth = 0;
  let i = 0;

  const pushCurrentLine = () => {
    const trimmed = currentLine.trim();
    if (trimmed.length > 0) {
      outLines.push(`${indentUnit.repeat(Math.max(0, indentLevel))}${trimmed}`);
    }
    currentLine = '';
  };

  // Detect whether brace block ahead (starting at `openIdx`) is a short inline initializer (e.g., `= {1, 2, 3}`)
  const findShortInlineBraceEnd = (openIdx: number): number | null => {
    const prevTrimmed = currentLine.trimEnd();
    const looksLikeInitializer = /(?:=|\breturn\b|\[|\(|,|->|:)\s*$/.test(prevTrimmed);
    if (!looksLikeInitializer) return null;

    let depth = 0;
    let q: '"' | "'" | null = null;
    let esc = false;
    for (let j = openIdx; j < normalized.length && j - openIdx <= 90; j++) {
      const c = normalized[j];
      if (q) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "'") {
        q = c;
        continue;
      }
      if (c === '\n' || c === ';') return null;
      if (c === '{') depth++;
      else if (c === '}') {
        depth--;
        if (depth === 0) return j;
      }
    }
    return null;
  };

  while (i < normalized.length) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    // Preserve preprocessor directive lines in C/C++ (#include, #define, etc.) verbatim
    if (ch === '#' && currentLine.trim() === '') {
      const endOfLine = normalized.indexOf('\n', i);
      let end = endOfLine === -1 ? normalized.length : endOfLine;
      // Handle line continuation `\` in #define macros
      while (end < normalized.length && normalized[end - 1] === '\\') {
        const nextNl = normalized.indexOf('\n', end + 1);
        end = nextNl === -1 ? normalized.length : nextNl;
      }
      const directive = normalized.slice(i, end).trimEnd();
      outLines.push(directive);
      i = end;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      const endOfLine = normalized.indexOf('\n', i);
      const end = endOfLine === -1 ? normalized.length : endOfLine;
      const comment = normalized.slice(i, end).trimEnd();
      if (currentLine.trim().length > 0) {
        currentLine = `${currentLine.trimEnd()} ${comment}`;
        pushCurrentLine();
      } else {
        outLines.push(`${indentUnit.repeat(Math.max(0, indentLevel))}${comment}`);
      }
      i = end;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      const closeIdx = normalized.indexOf('*/', i + 2);
      const end = closeIdx === -1 ? normalized.length : closeIdx + 2;
      const block = normalized.slice(i, end);
      if (block.includes('\n')) {
        pushCurrentLine();
        const blockLines = block.split('\n').map((l) => l.trim());
        blockLines.forEach((bl, idx) => {
          const prefix = indentUnit.repeat(Math.max(0, indentLevel));
          outLines.push(idx > 0 && bl.startsWith('*') ? `${prefix} ${bl}` : `${prefix}${bl}`);
        });
      } else {
        currentLine += (currentLine && !/\s$/.test(currentLine) ? ' ' : '') + block;
      }
      i = end;
      continue;
    }

    // String or char literals
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let esc = false;
      while (j < normalized.length) {
        const c = normalized[j];
        if (esc) {
          esc = false;
        } else if (c === '\\') {
          esc = true;
        } else if (c === quote) {
          j++;
          break;
        }
        j++;
      }
      currentLine += normalized.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '(') {
      parenDepth++;
      currentLine += ch;
      i++;
      continue;
    }

    if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      currentLine += ch;
      i++;
      continue;
    }

    if (ch === '{') {
      const inlineEnd = findShortInlineBraceEnd(i);
      if (inlineEnd !== null) {
        const inlineSnippet = normalized
          .slice(i, inlineEnd + 1)
          .replace(/\s+/g, ' ')
          .replace(/\{\s+/g, '{')
          .replace(/\s+\}/g, '}');
        currentLine += (currentLine && !/\s$/.test(currentLine) ? ' ' : '') + inlineSnippet;
        i = inlineEnd + 1;
        continue;
      }

      const head = currentLine.trimEnd();
      currentLine = head ? `${head} {` : '{';
      pushCurrentLine();
      indentLevel++;
      i++;
      continue;
    }

    if (ch === '}') {
      pushCurrentLine();
      indentLevel = Math.max(0, indentLevel - 1);
      // Look ahead for else / while / catch / ; / , right after `}`
      let k = i + 1;
      while (k < normalized.length && (normalized[k] === ' ' || normalized[k] === '\t')) k++;
      if (normalized[k] === ';' || normalized[k] === ',') {
        currentLine = `}${normalized[k]}`;
        pushCurrentLine();
        i = k + 1;
        continue;
      }
      const rest = normalized.slice(k);
      if (/^(else|catch|finally|while)\b/.test(rest)) {
        currentLine = '} ';
        i = k;
        continue;
      }
      outLines.push(`${indentUnit.repeat(indentLevel)}}`);
      i++;
      continue;
    }

    if (ch === ';' && parenDepth === 0) {
      currentLine = `${currentLine.trimEnd()};`;
      pushCurrentLine();
      i++;
      continue;
    }

    if (ch === '\n') {
      if (currentLine.trim().length > 0) {
        pushCurrentLine();
      } else if (outLines.length > 0 && outLines[outLines.length - 1] !== '') {
        // Preserve up to a single intentional blank line
        const nextNonSpace = normalized.slice(i + 1).search(/\S/);
        if (nextNonSpace !== -1 && normalized.slice(i + 1, i + 1 + nextNonSpace).includes('\n')) {
          outLines.push('');
        }
      }
      i++;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      if (currentLine.length > 0 && !currentLine.endsWith(' ')) {
        currentLine += ' ';
      }
      i++;
      continue;
    }

    currentLine += ch;
    i++;
  }

  pushCurrentLine();

  const collapsed = outLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  if (!collapsed) return source;
  const finalOut = config.insertFinalNewline ? `${collapsed}\n` : collapsed;

  // Strict semantic invariant: never add/remove/modify any non-whitespace character
  if (stripAllWhitespace(finalOut) !== stripAllWhitespace(source)) {
    return source;
  }
  return finalOut;
}

function formatPythonSource(
  source: string,
  config: ResolvedFormatConfig
): string {
  const indentUnit = config.useTabs ? '\t' : ' '.repeat(config.explicitIndentSize ?? 4);
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const outLines: string[] = [];

  let inTripleQuote: '"""' | "'''" | null = null;

  const findClosingTripleQuote = (line: string, startIdx: number, delim: '"""' | "'''"): number => {
    let idx = startIdx;
    while (idx < line.length) {
      const found = line.indexOf(delim, idx);
      if (found === -1) return -1;
      let backslashes = 0;
      for (let k = found - 1; k >= 0 && line[k] === '\\'; k--) backslashes++;
      if (backslashes % 2 === 0) return found;
      idx = found + 3;
    }
    return -1;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];

    if (inTripleQuote) {
      outLines.push(rawLine);
      const closeIdx = findClosingTripleQuote(rawLine, 0, inTripleQuote);
      if (closeIdx !== -1) {
        inTripleQuote = null;
      }
      continue;
    }

    // Track if line opens an unclosed triple-quoted string outside comments/other strings
    let scanQuote: '"' | "'" | null = null;
    let scanTriple: '"""' | "'''" | null = null;
    let esc = false;
    for (let j = 0; j < rawLine.length; j++) {
      const c = rawLine[j];
      if (scanTriple) {
        if (rawLine.startsWith(scanTriple, j)) {
          scanTriple = null;
          j += 2;
        }
        continue;
      }
      if (scanQuote) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === scanQuote) scanQuote = null;
        continue;
      }
      if (c === '#') break;
      if (rawLine.startsWith('"""', j) || rawLine.startsWith("'''", j)) {
        scanTriple = rawLine.slice(j, j + 3) as '"""' | "'''";
        j += 2;
        continue;
      }
      if (c === '"' || c === "'") {
        scanQuote = c;
      }
    }

    const strippedRight = rawLine.replace(/[ \t]+$/g, '');
    const indentNormalized = strippedRight.replace(/^\t+/, (tabs) => indentUnit.repeat(tabs.length));

    if (scanTriple) {
      inTripleQuote = scanTriple;
      outLines.push(indentNormalized);
      continue;
    }

    // Expand unambiguous single-line Python def/class headers like `def add(a, b): return a + b`
    const defMatch = indentNormalized.match(
      /^([ \t]*)((?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^()]*\)\s*(?:->\s*[^:#]+)?):\s+(.+)$/
    );
    const classMatch = !defMatch
      ? indentNormalized.match(/^([ \t]*)(class\s+[A-Za-z_][A-Za-z0-9_]*(?:\([^()]*\))?):\s+(.+)$/)
      : null;

    const match = defMatch ?? classMatch;
    if (match) {
      const [, leadingIndent, header, body] = match;
      const trimmedBody = body.trim();
      if (trimmedBody && !trimmedBody.startsWith('#')) {
        // Ensure 2 blank lines before top-level def/class when following code
        if (leadingIndent === '' && outLines.length > 0) {
          let trailingEmpty = 0;
          for (let k = outLines.length - 1; k >= 0 && outLines[k] === ''; k--) trailingEmpty++;
          const lastCodeLine = outLines.slice().reverse().find((l) => l.trim() !== '');
          if (lastCodeLine && !lastCodeLine.startsWith('@') && !lastCodeLine.startsWith('#')) {
            while (trailingEmpty < 2) {
              outLines.push('');
              trailingEmpty++;
            }
          }
        }
        outLines.push(`${leadingIndent}${header}:`);
        outLines.push(`${leadingIndent}${indentUnit}${trimmedBody}`);
        continue;
      }
    }

    // Normalize PEP8 blank lines before top-level `def` / `async def` / `class`
    if (/^(?:async\s+)?def\s+|^class\s+/.test(indentNormalized) && outLines.length > 0) {
      let trailingEmpty = 0;
      for (let k = outLines.length - 1; k >= 0 && outLines[k] === ''; k--) trailingEmpty++;
      const lastNonEmpty = outLines.slice().reverse().find((l) => l.trim() !== '');
      if (lastNonEmpty && !lastNonEmpty.startsWith('@') && !lastNonEmpty.startsWith('#')) {
        while (trailingEmpty < 2) {
          outLines.push('');
          trailingEmpty++;
        }
      }
    }

    outLines.push(indentNormalized);
  }

  // Collapse 3+ consecutive blank lines outside triple quotes gently, trim leading/trailing blank lines
  const collapsed = outLines
    .join('\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .replace(/^\n+/, '')
    .replace(/\n+$/, '');

  if (!collapsed) return source;
  return config.insertFinalNewline ? `${collapsed}\n` : collapsed;
}

export async function formatSourceCode(
  options: FormatSourceOptions
): Promise<FormatSourceResult> {
  const { filePath, content, workspaceFiles, originalContent, isSurgicalEdit } = options;
  const skipReason = shouldSkipFormatting(filePath, content);
  if (skipReason) {
    return { formatted: content, changed: false, formatterUsed: 'none', skippedReason: skipReason };
  }

  const ext = getFileExtension(filePath);
  const config = detectProjectFormattingConfig(filePath, workspaceFiles, originalContent);
  const prettierParser = PRETTIER_PARSER_BY_EXT[ext];

  const runCoreFormat = async (
    targetText: string
  ): Promise<{ formatted: string; formatterUsed: string; skippedReason?: string }> => {
    if (prettierParser) {
      try {
        if (prettierParser === 'json') {
          JSON.parse(targetText);
        } else if (prettierParser === 'babel' || prettierParser === 'typescript') {
          const inputValid = await validateJsTsSyntax(targetText, ext);
          if (!inputValid) {
            return {
              formatted: targetText,
              formatterUsed: 'prettier-skipped-invalid-syntax',
              skippedReason: 'input_syntax_error',
            };
          }
        } else if (prettierParser === 'css' || prettierParser === 'scss' || prettierParser === 'less') {
          if (!hasBalancedBracesAndStrings(targetText)) {
            return {
              formatted: targetText,
              formatterUsed: 'prettier-skipped-unbalanced-css',
              skippedReason: 'input_syntax_error',
            };
          }
        }

        const formatted = await prettier.format(targetText, {
          filepath: filePath,
          parser: prettierParser,
          tabWidth: config.tabWidth,
          useTabs: config.useTabs,
          singleQuote:
            prettierParser === 'css' ||
            prettierParser === 'scss' ||
            prettierParser === 'less' ||
            prettierParser === 'html' ||
            prettierParser === 'json'
              ? false
              : config.singleQuote,
          semi: config.semi,
          trailingComma: prettierParser === 'json' ? 'none' : config.trailingComma,
          printWidth: config.printWidth,
          endOfLine: config.endOfLine,
        });

        if (prettierParser === 'json') {
          JSON.parse(formatted);
        } else if (prettierParser === 'babel' || prettierParser === 'typescript') {
          const outputValid = await validateJsTsSyntax(formatted, ext);
          if (!outputValid) {
            return {
              formatted: targetText,
              formatterUsed: 'prettier-reverted',
              skippedReason: 'output_syntax_check_failed',
            };
          }
        } else if (prettierParser === 'css' || prettierParser === 'scss' || prettierParser === 'less') {
          if (!hasBalancedBracesAndStrings(formatted)) {
            return {
              formatted: targetText,
              formatterUsed: 'prettier-reverted',
              skippedReason: 'output_syntax_check_failed',
            };
          }
        }

        return {
          formatted,
          formatterUsed: `prettier:${prettierParser}`,
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: 'prettier-fallback',
          skippedReason: 'prettier_parse_error',
        };
      }
    }

    if (PYTHON_EXTS.has(ext)) {
      try {
        const formatted = formatPythonSource(targetText, config);
        return {
          formatted,
          formatterUsed: 'python-pep8-formatter',
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: 'python-fallback',
          skippedReason: 'formatter_error',
        };
      }
    }

    if (BRACE_LANGUAGE_EXTS.has(ext)) {
      try {
        if (!hasBalancedBracesAndStrings(targetText)) {
          return {
            formatted: targetText,
            formatterUsed: 'brace-skipped-unbalanced',
            skippedReason: 'unbalanced_braces',
          };
        }
        const formatted = formatBraceLanguageSource(targetText, config);
        return {
          formatted,
          formatterUsed: `brace-formatter:${ext}`,
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: 'brace-fallback',
          skippedReason: 'formatter_error',
        };
      }
    }

    const cleanLines = targetText
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => line.replace(/[ \t]+$/g, ''));
    const normalized = cleanLines.join('\n').replace(/\n{4,}$/g, '\n\n\n');
    const finalNormalized = config.insertFinalNewline
      ? normalized.endsWith('\n')
        ? normalized
        : `${normalized}\n`
      : normalized;
    return {
      formatted: finalNormalized,
      formatterUsed: 'whitespace-normalizer',
    };
  };

  // When performing a surgical edit on a pre-existing large file with divergent formatting,
  // avoid reformatting dozens of unrelated lines outside the edited hunk.
  if (isSurgicalEdit && originalContent && originalContent !== content) {
    const origLines = originalContent.replace(/\r\n/g, '\n').split('\n');
    const nextLines = content.replace(/\r\n/g, '\n').split('\n');
    if (origLines.length >= 40) {
      let prefixLen = 0;
      const minLen = Math.min(origLines.length, nextLines.length);
      while (prefixLen < minLen && origLines[prefixLen] === nextLines[prefixLen]) {
        prefixLen++;
      }
      let suffixLen = 0;
      while (
        suffixLen < minLen - prefixLen &&
        origLines[origLines.length - 1 - suffixLen] === nextLines[nextLines.length - 1 - suffixLen]
      ) {
        suffixLen++;
      }
      const unchangedCount = prefixLen + suffixLen;
      if (unchangedCount >= Math.floor(origLines.length * 0.6)) {
        const origCheck = await runCoreFormat(originalContent);
        const origCheckLines = origCheck.formatted.replace(/\r\n/g, '\n').split('\n');
        let origDiffLines = 0;
        const cmpLen = Math.max(origLines.length, origCheckLines.length);
        for (let idx = 0; idx < cmpLen; idx++) {
          if (origLines[idx] !== origCheckLines[idx]) origDiffLines++;
        }
        if (origDiffLines > 15) {
          const middleRaw = nextLines.slice(prefixLen, nextLines.length - suffixLen).join('\n');
          if (middleRaw.trim()) {
            const middleRes = await runCoreFormat(middleRaw);
            if (!middleRes.skippedReason && middleRes.formatted !== middleRaw) {
              const middleFormattedLines = middleRes.formatted.replace(/\n$/, '').split('\n');
              const stitched = [
                ...origLines.slice(0, prefixLen),
                ...middleFormattedLines,
                ...origLines.slice(origLines.length - suffixLen),
              ].join('\n');
              const finalStitched =
                originalContent.endsWith('\n') && !stitched.endsWith('\n') ? `${stitched}\n` : stitched;
              return {
                formatted: finalStitched,
                changed: finalStitched !== content,
                formatterUsed: `${middleRes.formatterUsed}:surgical`,
              };
            }
          }
          return {
            formatted: content,
            changed: false,
            formatterUsed: 'surgical-preserved',
          };
        }
      }
    }
  }

  const res = await runCoreFormat(content);
  return {
    formatted: res.formatted,
    changed: res.formatted !== content,
    formatterUsed: res.formatterUsed,
    skippedReason: res.skippedReason,
  };
}
