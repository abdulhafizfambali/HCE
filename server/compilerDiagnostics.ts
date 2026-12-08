export interface CompilerDiagnosticItem {
  file_path: string;
  line_number: number;
  column_number?: number;
  error_code: string;
  error_message: string;
  severity: 'error' | 'warning';
  toolchain: 'gradle-kotlin' | 'typescript' | 'esbuild-vite' | 'python' | 'node' | 'generic';
}

export function parseCompilerDiagnostics(logText: string): CompilerDiagnosticItem[] {
  if (!logText || !logText.trim()) return [];

  const diagnostics: CompilerDiagnosticItem[] = [];
  const seen = new Set<string>();

  const pushUnique = (item: CompilerDiagnosticItem) => {
    const key = `${item.file_path}:${item.line_number}:${item.error_code}:${item.error_message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(item);
  };

  const lines = logText.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;

    // Kotlin / Gradle compiler format: e: file:///.../MainActivity.kt:42:15 Unresolved reference: foo
    const kotlinMatch =
      /^(e|w):\s+(?:file:\/\/)?(.+?):(\d+)(?::(\d+))?:?\s+(.+)$/i.exec(line);
    if (kotlinMatch) {
      const [, level, filePath, lineStr, colStr, message] = kotlinMatch;
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        column_number: colStr ? Number(colStr) : undefined,
        error_code: level.toLowerCase() === 'w' ? 'KOTLIN_WARN' : 'KOTLIN_ERR',
        error_message: message.trim(),
        severity: level.toLowerCase() === 'w' ? 'warning' : 'error',
        toolchain: 'gradle-kotlin',
      });
      continue;
    }

    // TypeScript tsc format: src/App.tsx(12,5): error TS2304: Cannot find name 'foo'.
    const tscParenMatch =
      /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/i.exec(line);
    if (tscParenMatch) {
      const [, filePath, lineStr, colStr, sev, code, message] = tscParenMatch;
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        column_number: Number(colStr) || 1,
        error_code: code.toUpperCase(),
        error_message: message.trim(),
        severity: sev.toLowerCase() === 'warning' ? 'warning' : 'error',
        toolchain: 'typescript',
      });
      continue;
    }

    // TypeScript colon / esbuild / Vite format: src/app.ts:14:9: error: Unexpected token
    const colonErrorMatch =
      /^([^\s][^:]*\.[a-zA-Z0-9]+):(\d+)(?::(\d+))?:\s*(?:(error|warning)\s*(TS\d+)?:)?\s*(.+)$/i.exec(
        line
      );
    if (colonErrorMatch) {
      const [, filePath, lineStr, colStr, sev, code, message] = colonErrorMatch;
      if (
        !filePath.startsWith('http') &&
        (sev || /syntax|error|unexpected|cannot|failed|expected/i.test(message))
      ) {
        pushUnique({
          file_path: filePath.trim(),
          line_number: Number(lineStr) || 1,
          column_number: colStr ? Number(colStr) : undefined,
          error_code: code ? code.toUpperCase() : 'BUILD_ERR',
          error_message: message.trim(),
          severity: sev?.toLowerCase() === 'warning' ? 'warning' : 'error',
          toolchain: code ? 'typescript' : 'esbuild-vite',
        });
        continue;
      }
    }

    // Python traceback: File "main.py", line 18, in <module>
    const pyFileMatch = /^File\s+"([^"]+)",\s+line\s+(\d+)/i.exec(line);
    if (pyFileMatch) {
      const [, filePath, lineStr] = pyFileMatch;
      let errMsg = 'Python error';
      let errCode = 'PYTHON_ERR';
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        const nextLine = lines[j].trim();
        const pyExc = /^([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception)):\s*(.+)$/.exec(nextLine);
        if (pyExc) {
          errCode = pyExc[1];
          errMsg = `${pyExc[1]}: ${pyExc[2]}`;
          break;
        }
      }
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        error_code: errCode,
        error_message: errMsg,
        severity: 'error',
        toolchain: 'python',
      });
      continue;
    }

    // HCE projectVerifier format: path/file.ts: Syntax error — ...
    const verifierMatch =
      /^([^\s:]+\.[a-zA-Z0-9]+)(?:\s+\([^)]+\))?:\s+(Syntax error|Invalid JSON|Referenced local asset.+|Python compile error)\s*[—-]?\s*(.*)$/i.exec(
        line
      );
    if (verifierMatch) {
      const [, filePath, kind, rest] = verifierMatch;
      const lineExtract = /:(\d+):(\d+)/.exec(rest);
      pushUnique({
        file_path: filePath.trim(),
        line_number: lineExtract ? Number(lineExtract[1]) : 1,
        column_number: lineExtract ? Number(lineExtract[2]) : undefined,
        error_code: kind.toUpperCase().replace(/[^A-Z0-9]+/g, '_'),
        error_message: rest ? `${kind}: ${rest}`.trim() : kind,
        severity: 'error',
        toolchain: 'generic',
      });
    }
  }

  // Fallback for general Gradle/Build failure lines when no file-specific error was captured
  if (diagnostics.length === 0) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^(?:FAILURE:|ERROR:|SyntaxError:|TypeError:|ReferenceError:|ModuleNotFoundError:|ImportError:)/i.test(line)) {
        pushUnique({
          file_path: 'workspace',
          line_number: 1,
          error_code: 'COMPILER_ERROR',
          error_message: line,
          severity: 'error',
          toolchain: 'generic',
        });
      }
    }
  }

  return diagnostics;
}
