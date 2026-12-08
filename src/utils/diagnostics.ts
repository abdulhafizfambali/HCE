import type { DiagnosticItem, LanguageId } from '../types/ide';

const BRACE_LANGUAGES = new Set<LanguageId>([
  'typescript',
  'tsx',
  'javascript',
  'jsx',
  'rust',
  'go',
  'cpp',
  'c',
  'java',
  'css',
  'php',
]);

export interface DiagnosticsOptions {
  pythonLinting?: boolean;
}

export function analyzeFileDiagnostics(
  path: string,
  content: string,
  language: LanguageId,
  options?: DiagnosticsOptions
): DiagnosticItem[] {
  const diagnostics: DiagnosticItem[] = [];

  // Skip heavy analysis on massive files (> 12,000 lines) to guarantee sub-millisecond typing
  const lines = content.split('\n');
  if (lines.length > 12000) {
    return diagnostics;
  }

  if (language === 'json') {
    try {
      JSON.parse(content);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Invalid JSON syntax';
      const lineMatch = message.match(/line (\d+)/i);
      const colMatch = message.match(/column (\d+)/i);
      const posMatch = message.match(/position (\d+)/i);
      let line = lineMatch ? Number(lineMatch[1]) : 1;
      let column = colMatch ? Number(colMatch[1]) : 1;

      if (!lineMatch && posMatch) {
        const pos = Number(posMatch[1]);
        const slice = content.slice(0, pos);
        const sliceLines = slice.split('\n');
        line = sliceLines.length;
        column = sliceLines[sliceLines.length - 1].length + 1;
      }

      diagnostics.push({
        id: `${path}:json:${line}:${column}`,
        path,
        line,
        column,
        severity: 'error',
        message,
        source: 'json-validator',
      });
    }
    return diagnostics;
  }

  // Lightweight delimiter balance check for brace languages
  if (BRACE_LANGUAGES.has(language)) {
    const stack: Array<{ ch: string; line: number; col: number }> = [];
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const closingToOpening: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

    let inSingleQuote = false;
    let inDoubleQuote = false;
    let inTemplate = false;
    let inBlockComment = false;

    for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
      const lineText = lines[lineIdx];
      let inLineComment = false;

      for (let colIdx = 0; colIdx < lineText.length; colIdx++) {
        const ch = lineText[colIdx];
        const next = lineText[colIdx + 1];

        if (inLineComment) break;
        if (inBlockComment) {
          if (ch === '*' && next === '/') {
            inBlockComment = false;
            colIdx++;
          }
          continue;
        }

        if (!inSingleQuote && !inDoubleQuote && !inTemplate) {
          if (ch === '/' && next === '/') {
            inLineComment = true;
            continue;
          }
          if (ch === '/' && next === '*') {
            inBlockComment = true;
            colIdx++;
            continue;
          }
        }

        if (ch === '\\' && (inSingleQuote || inDoubleQuote || inTemplate)) {
          colIdx++;
          continue;
        }

        if (ch === "'" && !inDoubleQuote && !inTemplate) {
          if (language === 'rust') {
            // In Rust, 'a / 'static is a lifetime unless closed as a char literal ('x' or '\n')
            const after = lineText.slice(colIdx + 1);
            const charLitMatch = after.match(/^(?:\\.|[^'\\])'/);
            if (!charLitMatch) {
              continue;
            }
            colIdx += charLitMatch[0].length;
            continue;
          }
          inSingleQuote = !inSingleQuote;
          continue;
        }
        if (ch === '"' && !inSingleQuote && !inTemplate) {
          inDoubleQuote = !inDoubleQuote;
          continue;
        }
        if (ch === '`' && !inSingleQuote && !inDoubleQuote) {
          inTemplate = !inTemplate;
          continue;
        }

        if (inSingleQuote || inDoubleQuote || inTemplate) continue;

        if (pairs[ch]) {
          stack.push({ ch, line: lineIdx + 1, col: colIdx + 1 });
        } else if (closingToOpening[ch]) {
          const top = stack[stack.length - 1];
          if (!top || top.ch !== closingToOpening[ch]) {
            diagnostics.push({
              id: `${path}:delim:${lineIdx + 1}:${colIdx + 1}`,
              path,
              line: lineIdx + 1,
              column: colIdx + 1,
              severity: 'error',
              message: `Unexpected closing delimiter '${ch}'`,
              source: 'hce-syntax',
            });
          } else {
            stack.pop();
          }
        }
      }

      // Single/double quotes don't span lines in most brace languages
      inSingleQuote = false;
      inDoubleQuote = false;
    }

    if (stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      diagnostics.push({
        id: `${path}:unclosed:${unclosed.line}:${unclosed.col}`,
        path,
        line: unclosed.line,
        column: unclosed.col,
        severity: 'error',
        message: `Unclosed delimiter '${unclosed.ch}'`,
        source: 'hce-syntax',
      });
    }
  }

  if (language === 'python' && options?.pythonLinting) {
    const pyBlockHeaderRe = /^\s*(?:async\s+def|def|class|if|elif|else|for|while|try|except|finally|with)\b/;
    const stack: Array<{ ch: string; line: number; col: number }> = [];
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const closing: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      const noComment = rawLine.replace(/#.*$/, '');
      const trimmed = noComment.trim();

      if (/^\t+ +|^ +\t+/.test(rawLine)) {
        diagnostics.push({
          id: `${path}:py-indent:${i + 1}`,
          path,
          line: i + 1,
          column: 1,
          severity: 'warning',
          message: 'Mixed tabs and spaces in Python indentation',
          source: 'python-extension',
        });
      }

      if (/^\s*print\s+["'`]/.test(noComment)) {
        diagnostics.push({
          id: `${path}:py-print:${i + 1}`,
          path,
          line: i + 1,
          column: rawLine.indexOf('print') + 1,
          severity: 'warning',
          message: 'Python 3 requires parentheses: print(...)',
          source: 'python-extension',
        });
      }

      // Track bracket balance before colon checks (multi-line signatures may end with '(' or ',')
      const openDepthBefore = stack.length;
      let inSingle = false;
      let inDouble = false;
      for (let colIdx = 0; colIdx < noComment.length; colIdx++) {
        const ch = noComment[colIdx];
        if (ch === '\\') {
          colIdx++;
          continue;
        }
        if (ch === "'" && !inDouble) {
          inSingle = !inSingle;
          continue;
        }
        if (ch === '"' && !inSingle) {
          inDouble = !inDouble;
          continue;
        }
        if (inSingle || inDouble) continue;
        if (pairs[ch]) {
          stack.push({ ch, line: i + 1, col: colIdx + 1 });
        } else if (closing[ch]) {
          const top = stack[stack.length - 1];
          if (!top || top.ch !== closing[ch]) {
            diagnostics.push({
              id: `${path}:py-delim:${i + 1}:${colIdx + 1}`,
              path,
              line: i + 1,
              column: colIdx + 1,
              severity: 'error',
              message: `Unexpected closing delimiter '${ch}'`,
              source: 'python-extension',
            });
          } else {
            stack.pop();
          }
        }
      }

      if (
        trimmed &&
        pyBlockHeaderRe.test(trimmed) &&
        openDepthBefore === 0 &&
        stack.length === 0 &&
        !trimmed.endsWith(':') &&
        !trimmed.endsWith('\\') &&
        !trimmed.endsWith(',')
      ) {
        diagnostics.push({
          id: `${path}:py-colon:${i + 1}`,
          path,
          line: i + 1,
          column: Math.max(1, noComment.trimEnd().length),
          severity: 'error',
          message: "Expected ':' at end of Python block header",
          source: 'python-extension',
        });
      }
    }

    if (stack.length > 0) {
      const unclosed = stack[stack.length - 1];
      diagnostics.push({
        id: `${path}:py-unclosed:${unclosed.line}:${unclosed.col}`,
        path,
        line: unclosed.line,
        column: unclosed.col,
        severity: 'error',
        message: `Unclosed delimiter '${unclosed.ch}'`,
        source: 'python-extension',
      });
    }
  }

  // Extract TODO / FIXME annotations (capped at 8 per file)
  let noticeCount = 0;
  for (let i = 0; i < lines.length && noticeCount < 8; i++) {
    const match = lines[i].match(/\b(TODO|FIXME)\b[:\s-]*(.*)/);
    if (match) {
      noticeCount++;
      diagnostics.push({
        id: `${path}:note:${i + 1}`,
        path,
        line: i + 1,
        column: (match.index ?? 0) + 1,
        severity: match[1] === 'FIXME' ? 'warning' : 'info',
        message: `${match[1]}: ${match[2]?.trim() || 'Marked item'}`,
        source: 'hce-annotations',
      });
    }
  }

  return diagnostics;
}
