import type { WorkspaceFile } from '../types/ide';

export interface TerminalCommandResult {
  output: string[];
  newCwd?: string;
  clear?: boolean;
  createdFile?: { path: string; content: string };
  deletedPath?: string;
  createdFolder?: string;
  isError?: boolean;
}

function resolvePath(cwd: string, target: string): string {
  if (!target || target === '.') return cwd;
  const combined = target.startsWith('/')
    ? target.slice(1)
    : cwd
      ? `${cwd}/${target}`
      : target;
  const parts: string[] = [];
  for (const seg of combined.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      parts.pop();
    } else {
      parts.push(seg);
    }
  }
  return parts.join('/');
}

export function executeTerminalCommand(
  rawInput: string,
  cwd: string,
  files: Record<string, WorkspaceFile>,
  folders: string[] = []
): TerminalCommandResult {
  const input = rawInput.trim();
  if (!input) return { output: [] };

  const tokens = input.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const args = tokens.map((t) => t.replace(/^["']|["']$/g, ''));
  const rawCmd = args[0];
  const aliasMap: Record<string, string> = {
    dir: 'ls',
    cls: 'clear',
    type: 'cat',
    del: 'rm',
    erase: 'rm',
    md: 'mkdir',
    'Get-ChildItem': 'ls',
    'Get-Content': 'cat',
    'Clear-Host': 'clear',
    'Get-Location': 'pwd',
    'Set-Location': 'cd',
  };
  const cmd = aliasMap[rawCmd] ?? rawCmd;

  switch (cmd) {
    case 'help':
      return {
        output: [
          'Hafiz Code Editor (HCE) Integrated Shell',
          'Commands:',
          '  ls / dir [dir]      List files and directories',
          '  tree                Display project folder structure',
          '  pwd                 Print current working directory',
          '  cd <dir>            Change working directory',
          '  cat / type <file>   Print file contents',
          '  wc <file>           Count lines, words, and bytes',
          '  grep <term>         Search across workspace files',
          '  touch <file>        Create an empty file',
          '  mkdir / md <dir>    Create a directory',
          '  rm / del <file>     Remove a file from workspace',
          '  node <file.js>      Run a JavaScript file in sandbox',
          '  git status          Show modified & untracked workspace files',
          '  clear / cls         Clear terminal output',
        ],
      };

    case 'clear':
      return { output: [], clear: true };

    case 'pwd':
      return { output: [`/${cwd}`] };

    case 'echo':
      return { output: [args.slice(1).join(' ')] };

    case 'cd': {
      const target = args[1] ?? '';
      if (!target || target === '~' || target === '/') {
        return { output: [], newCwd: '' };
      }
      const next = resolvePath(cwd, target);
      if (next === '') return { output: [], newCwd: '' };
      const prefix = `${next}/`;
      const exists =
        Object.keys(files).some((p) => p.startsWith(prefix)) ||
        folders.some((f) => f === next || f.startsWith(prefix));
      if (!exists) {
        return { output: [`cd: ${target}: No such directory`], isError: true };
      }
      return { output: [], newCwd: next };
    }

    case 'ls': {
      const targetDir = args[1] ? resolvePath(cwd, args[1]) : cwd;
      const prefix = targetDir ? `${targetDir}/` : '';
      const entries = new Set<string>();

      for (const path of Object.keys(files)) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        const firstSeg = rest.split('/')[0];
        if (rest.includes('/')) {
          entries.add(`${firstSeg}/`);
        } else if (firstSeg) {
          entries.add(firstSeg);
        }
      }
      for (const f of folders) {
        if (!f.startsWith(prefix)) continue;
        const rest = f.slice(prefix.length);
        const firstSeg = rest.split('/')[0];
        if (firstSeg) entries.add(`${firstSeg}/`);
      }

      const sorted = Array.from(entries).sort((a, b) => {
        const aDir = a.endsWith('/');
        const bDir = b.endsWith('/');
        if (aDir !== bDir) return aDir ? -1 : 1;
        return a.localeCompare(b);
      });

      if (sorted.length === 0) {
        return { output: targetDir ? [`ls: ${args[1]}: No matching entries`] : ['(empty)'] };
      }
      return { output: [sorted.join('   ')] };
    }

    case 'tree': {
      const allPaths = Object.keys(files).sort();
      return {
        output: [
          '.',
          ...allPaths.map((p, idx) => `${idx === allPaths.length - 1 ? '└──' : '├──'} ${p}`),
        ],
      };
    }

    case 'cat': {
      const target = args[1];
      if (!target) return { output: ['cat: missing file operand'], isError: true };
      const resolved = resolvePath(cwd, target);
      const file = files[resolved];
      if (!file) return { output: [`cat: ${target}: No such file`], isError: true };
      const lines = file.content.split('\n');
      if (lines.length > 200) {
        return {
          output: [
            ...lines.slice(0, 200),
            `... (${lines.length - 200} more lines truncated in terminal)`,
          ],
        };
      }
      return { output: lines };
    }

    case 'wc': {
      const target = args[1];
      if (!target) return { output: ['wc: missing file operand'], isError: true };
      const resolved = resolvePath(cwd, target);
      const file = files[resolved];
      if (!file) return { output: [`wc: ${target}: No such file`], isError: true };
      const lineCount = file.content.split('\n').length;
      const wordCount = file.content.trim() ? file.content.trim().split(/\s+/).length : 0;
      const byteCount = file.content.length;
      return { output: [`  ${lineCount} lines  ${wordCount} words  ${byteCount} bytes  ${resolved}`] };
    }

    case 'grep': {
      const query = args[1];
      if (!query) return { output: ['grep: missing search pattern'], isError: true };
      const matches: string[] = [];
      const lowerQ = query.toLowerCase();
      for (const p of Object.keys(files).sort()) {
        const lines = files[p].content.split('\n');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(lowerQ)) {
            matches.push(`${p}:${i + 1}: ${lines[i].trim()}`);
            if (matches.length >= 40) break;
          }
        }
        if (matches.length >= 40) break;
      }
      return { output: matches.length ? matches : [`No matches for "${query}"`] };
    }

    case 'touch': {
      const target = args[1];
      if (!target) return { output: ['touch: missing file operand'], isError: true };
      const resolved = resolvePath(cwd, target);
      if (files[resolved]) return { output: [] };
      return {
        output: [`Created ${resolved}`],
        createdFile: { path: resolved, content: '' },
      };
    }

    case 'mkdir': {
      const target = args[1];
      if (!target) return { output: ['mkdir: missing directory operand'], isError: true };
      const resolved = resolvePath(cwd, target);
      return {
        output: [`Created directory ${resolved}/`],
        createdFolder: resolved,
      };
    }

    case 'rm': {
      const target = args[1];
      if (!target) return { output: ['rm: missing file operand'], isError: true };
      const resolved = resolvePath(cwd, target);
      if (!files[resolved]) return { output: [`rm: ${target}: No such file`], isError: true };
      return {
        output: [`Removed ${resolved}`],
        deletedPath: resolved,
      };
    }

    case 'git': {
      const sub = args[1];
      if (sub === 'status') {
        const modified = Object.values(files).filter((f) => f.content !== f.originalContent);
        if (modified.length === 0) {
          return { output: ['On branch main', 'nothing to commit, working tree clean'] };
        }
        return {
          output: [
            'On branch main',
            'Changes not staged for commit:',
            ...modified.map((f) => `  modified:   ${f.path}`),
          ],
        };
      }
      return { output: [`git: '${sub ?? ''}' — try 'git status'`] };
    }

    case 'node': {
      const target = args[1];
      if (!target) return { output: ['node: specify a .js/.mjs file, e.g. node scripts/benchmark.js'], isError: true };
      const resolved = resolvePath(cwd, target);
      const file = files[resolved];
      if (!file) return { output: [`node: cannot find module '${target}'`], isError: true };
      if (!resolved.endsWith('.js') && !resolved.endsWith('.mjs')) {
        return { output: [`node: direct sandbox execution supports .js files (${resolved})`], isError: true };
      }

      const logs: string[] = [];
      const mockConsole = {
        log: (...items: unknown[]) => logs.push(items.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(' ')),
        warn: (...items: unknown[]) => logs.push(`[warn] ${items.map(String).join(' ')}`),
        error: (...items: unknown[]) => logs.push(`[error] ${items.map(String).join(' ')}`),
      };
      try {
        const fn = new Function('console', file.content);
        const result = fn(mockConsole);
        if (result !== undefined) logs.push(String(result));
        return { output: logs.length ? logs : ['(process exited with code 0)'] };
      } catch (err) {
        return {
          output: [
            ...logs,
            `RuntimeError: ${err instanceof Error ? err.message : String(err)}`,
          ],
          isError: true,
        };
      }
    }

    default:
      return {
        output: [`hce-sh: command not found: ${cmd}. Type 'help' for available commands.`],
        isError: true,
      };
  }
}
