import type { LanguageId } from '../types/ide';

export interface LanguageMeta {
  id: LanguageId;
  label: string;
  shortTag: string;
  color: string;
  lineComment: string;
}

const LANGUAGE_META: Record<LanguageId, LanguageMeta> = {
  typescript: {
    id: 'typescript',
    label: 'TypeScript',
    shortTag: 'TS',
    color: '#3178c6',
    lineComment: '//',
  },
  tsx: {
    id: 'tsx',
    label: 'TypeScript React',
    shortTag: 'TSX',
    color: '#38bdf8',
    lineComment: '//',
  },
  javascript: {
    id: 'javascript',
    label: 'JavaScript',
    shortTag: 'JS',
    color: '#eab308',
    lineComment: '//',
  },
  jsx: {
    id: 'jsx',
    label: 'JavaScript React',
    shortTag: 'JSX',
    color: '#facc15',
    lineComment: '//',
  },
  python: {
    id: 'python',
    label: 'Python',
    shortTag: 'PY',
    color: '#3b82f6',
    lineComment: '#',
  },
  rust: {
    id: 'rust',
    label: 'Rust',
    shortTag: 'RS',
    color: '#f97316',
    lineComment: '//',
  },
  go: {
    id: 'go',
    label: 'Go',
    shortTag: 'GO',
    color: '#06b6d4',
    lineComment: '//',
  },
  cpp: {
    id: 'cpp',
    label: 'C++',
    shortTag: 'C++',
    color: '#a855f7',
    lineComment: '//',
  },
  c: {
    id: 'c',
    label: 'C',
    shortTag: 'C',
    color: '#8b5cf6',
    lineComment: '//',
  },
  java: {
    id: 'java',
    label: 'Java',
    shortTag: 'JAVA',
    color: '#ef4444',
    lineComment: '//',
  },
  html: {
    id: 'html',
    label: 'HTML',
    shortTag: 'HTML',
    color: '#f97316',
    lineComment: '<!--',
  },
  css: {
    id: 'css',
    label: 'CSS',
    shortTag: 'CSS',
    color: '#38bdf8',
    lineComment: '/*',
  },
  json: {
    id: 'json',
    label: 'JSON',
    shortTag: 'JSON',
    color: '#f59e0b',
    lineComment: '',
  },
  markdown: {
    id: 'markdown',
    label: 'Markdown',
    shortTag: 'MD',
    color: '#94a3b8',
    lineComment: '',
  },
  sql: {
    id: 'sql',
    label: 'SQL',
    shortTag: 'SQL',
    color: '#10b981',
    lineComment: '--',
  },
  yaml: {
    id: 'yaml',
    label: 'YAML',
    shortTag: 'YML',
    color: '#ec4899',
    lineComment: '#',
  },
  xml: {
    id: 'xml',
    label: 'XML',
    shortTag: 'XML',
    color: '#fb923c',
    lineComment: '<!--',
  },
  php: {
    id: 'php',
    label: 'PHP',
    shortTag: 'PHP',
    color: '#818cf8',
    lineComment: '//',
  },
  shell: {
    id: 'shell',
    label: 'Shell Script',
    shortTag: 'SH',
    color: '#22c55e',
    lineComment: '#',
  },
  plaintext: {
    id: 'plaintext',
    label: 'Plain Text',
    shortTag: 'TXT',
    color: '#64748b',
    lineComment: '',
  },
};

export const ALL_LANGUAGES: LanguageMeta[] = Object.values(LANGUAGE_META);

export function detectLanguageFromPath(filePath: string): LanguageId {
  const normalized = filePath.toLowerCase();
  const baseName = normalized.split('/').pop() ?? normalized;

  if (baseName === 'dockerfile' || baseName.startsWith('dockerfile.')) return 'shell';
  if (baseName === 'makefile') return 'shell';
  if (baseName === 'cargo.toml' || baseName.endsWith('.toml')) return 'yaml';
  if (baseName.startsWith('.env')) return 'shell';

  const ext = baseName.includes('.') ? baseName.split('.').pop() ?? '' : '';
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript';
    case 'tsx':
      return 'tsx';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'jsx':
      return 'jsx';
    case 'py':
    case 'pyw':
      return 'python';
    case 'rs':
      return 'rust';
    case 'go':
      return 'go';
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
      return 'cpp';
    case 'c':
    case 'h':
      return 'c';
    case 'java':
      return 'java';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
    case 'scss':
    case 'less':
      return 'css';
    case 'json':
    case 'jsonc':
      return 'json';
    case 'md':
    case 'mdx':
      return 'markdown';
    case 'sql':
      return 'sql';
    case 'yaml':
    case 'yml':
      return 'yaml';
    case 'xml':
    case 'svg':
      return 'xml';
    case 'php':
      return 'php';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'shell';
    default:
      return 'plaintext';
  }
}

export function getLanguageMeta(languageId: LanguageId): LanguageMeta {
  return LANGUAGE_META[languageId] ?? LANGUAGE_META.plaintext;
}

export function formatCodeContent(content: string, languageId: LanguageId, tabSize = 2): string {
  if (languageId === 'json') {
    try {
      const parsed = JSON.parse(content);
      return JSON.stringify(parsed, null, tabSize) + '\n';
    } catch {
      return content;
    }
  }

  // Clean trailing whitespace and normalize trailing newline without corrupting syntax
  const lines = content.split('\n').map((line) => line.replace(/[ \t]+$/g, ''));
  const normalized = lines.join('\n').replace(/\n{3,}$/g, '\n\n');
  return normalized.endsWith('\n') ? normalized : `${normalized}\n`;
}
