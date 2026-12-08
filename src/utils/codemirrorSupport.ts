import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';
import { javascript } from '@codemirror/lang-javascript';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { go } from '@codemirror/lang-go';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { html } from '@codemirror/lang-html';
import { css } from '@codemirror/lang-css';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { sql } from '@codemirror/lang-sql';
import { yaml } from '@codemirror/lang-yaml';
import { xml } from '@codemirror/lang-xml';
import { php } from '@codemirror/lang-php';
import type { LanguageId, ThemeId } from '../types/ide';

export function getLanguageExtension(languageId: LanguageId): Extension {
  switch (languageId) {
    case 'typescript':
      return javascript({ typescript: true, jsx: false });
    case 'tsx':
      return javascript({ typescript: true, jsx: true });
    case 'javascript':
      return javascript({ typescript: false, jsx: false });
    case 'jsx':
      return javascript({ typescript: false, jsx: true });
    case 'python':
      return python();
    case 'rust':
      return rust();
    case 'go':
      return go();
    case 'cpp':
    case 'c':
      return cpp();
    case 'java':
      return java();
    case 'html':
      return html();
    case 'css':
      return css();
    case 'json':
      return json();
    case 'markdown':
      return markdown();
    case 'sql':
      return sql();
    case 'yaml':
      return yaml();
    case 'xml':
      return xml();
    case 'php':
      return php();
    case 'shell':
    case 'plaintext':
    default:
      return [];
  }
}

const darkHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#ff7b72', fontWeight: '500' },
  { tag: [t.name, t.deleted, t.character, t.macroName], color: '#e6edf3' },
  { tag: [t.function(t.variableName), t.labelName], color: '#d2a8ff' },
  { tag: [t.color, t.constant(t.name), t.standard(t.name)], color: '#79c0ff' },
  { tag: [t.definition(t.name), t.separator], color: '#e6edf3' },
  { tag: [t.typeName, t.className, t.number, t.changed, t.annotation, t.modifier, t.self, t.namespace], color: '#ffa657' },
  { tag: [t.operator, t.operatorKeyword, t.url, t.escape, t.regexp, t.link, t.special(t.string)], color: '#79c0ff' },
  { tag: [t.meta, t.comment], color: '#8b949e', fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: '#58a6ff', textDecoration: 'underline' },
  { tag: t.heading, fontWeight: 'bold', color: '#79c0ff' },
  { tag: [t.atom, t.bool, t.special(t.variableName)], color: '#79c0ff' },
  { tag: [t.processingInstruction, t.string, t.inserted], color: '#a5d6ff' },
  { tag: t.invalid, color: '#f85149' },
]);

const tokyoHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#bb9af7', fontWeight: '500' },
  { tag: [t.name, t.deleted, t.character], color: '#c0caf5' },
  { tag: [t.function(t.variableName), t.labelName], color: '#7aa2f7' },
  { tag: [t.typeName, t.className, t.number, t.annotation, t.modifier], color: '#ff9e64' },
  { tag: [t.operator, t.operatorKeyword, t.regexp], color: '#89ddff' },
  { tag: [t.meta, t.comment], color: '#565f89', fontStyle: 'italic' },
  { tag: [t.atom, t.bool, t.constant(t.name)], color: '#ff9e64' },
  { tag: [t.string, t.inserted], color: '#9ece6a' },
  { tag: t.heading, fontWeight: 'bold', color: '#7aa2f7' },
  { tag: t.invalid, color: '#f7768e' },
]);

const lightHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#cf222e', fontWeight: '600' },
  { tag: [t.name, t.deleted, t.character], color: '#1f2328' },
  { tag: [t.function(t.variableName), t.labelName], color: '#6639ba' },
  { tag: [t.typeName, t.className, t.number, t.annotation, t.modifier], color: '#953800' },
  { tag: [t.operator, t.operatorKeyword, t.regexp], color: '#0550ae' },
  { tag: [t.meta, t.comment], color: '#6e7781', fontStyle: 'italic' },
  { tag: [t.atom, t.bool, t.constant(t.name)], color: '#0550ae' },
  { tag: [t.string, t.inserted], color: '#0a3069' },
  { tag: t.heading, fontWeight: 'bold', color: '#0550ae' },
  { tag: t.invalid, color: '#cf222e' },
]);

export const HCE_CODE_FONT_FAMILY =
  "'JetBrains Mono', 'Cascadia Code', 'Fira Code', 'Segoe UI Mono', Consolas, 'Courier New', 'Noto Sans Mono', 'Noto Sans Arabic', 'Noto Sans SC', 'PingFang SC', 'Microsoft YaHei', 'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', monospace";

export function isDarkTheme(themeId: ThemeId): boolean {
  return (
    themeId === 'obsidian' ||
    themeId === 'tokyo-night' ||
    themeId === 'dracula' ||
    themeId === 'github-dark' ||
    themeId === 'one-dark-pro'
  );
}

export function getCodeMirrorThemeExtensions(themeId: ThemeId, fontSize: number): Extension[] {
  const isDark = isDarkTheme(themeId);

  const bg =
    themeId === 'obsidian' || themeId === 'github-dark'
      ? '#0d1117'
      : themeId === 'tokyo-night'
        ? '#13151f'
        : themeId === 'dracula'
          ? '#282a36'
          : themeId === 'one-dark-pro'
            ? '#282c34'
            : themeId === 'nordic-light'
              ? '#ffffff'
              : '#faf9f6';

  const gutterBg = bg;
  const fg =
    themeId === 'dracula'
      ? '#f8f8f2'
      : themeId === 'one-dark-pro'
        ? '#abb2bf'
        : isDark
          ? '#e6edf3'
          : '#1f2328';
  const muted = isDark ? '#6e7681' : '#8c959f';
  const activeLine =
    themeId === 'obsidian' || themeId === 'github-dark'
      ? 'rgba(56, 139, 253, 0.08)'
      : themeId === 'tokyo-night'
        ? 'rgba(122, 162, 247, 0.09)'
        : themeId === 'dracula'
          ? 'rgba(189, 147, 249, 0.09)'
          : themeId === 'one-dark-pro'
            ? 'rgba(97, 175, 239, 0.08)'
            : 'rgba(15, 23, 42, 0.04)';
  const selection =
    themeId === 'obsidian' || themeId === 'github-dark'
      ? 'rgba(59, 130, 246, 0.28)'
      : themeId === 'tokyo-night'
        ? 'rgba(122, 162, 247, 0.26)'
        : themeId === 'dracula'
          ? 'rgba(189, 147, 249, 0.26)'
          : themeId === 'one-dark-pro'
            ? 'rgba(97, 175, 239, 0.26)'
            : 'rgba(37, 99, 235, 0.18)';

  const baseTheme = EditorView.theme(
    {
      '&': {
        backgroundColor: bg,
        color: fg,
        height: '100%',
        fontSize: `${fontSize}px`,
        fontFamily: HCE_CODE_FONT_FAMILY,
      },
      '.cm-scroller': {
        fontFamily: HCE_CODE_FONT_FAMILY,
        lineHeight: '1.6',
      },
      '.cm-content': {
        caretColor: isDark ? '#60a5fa' : '#2563eb',
        padding: '12px 0',
      },
      '.cm-line': {
        unicodeBidi: 'plaintext',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: isDark ? '#60a5fa' : '#2563eb',
        borderLeftWidth: '2px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: `${selection} !important`,
      },
      '.cm-activeLine': {
        backgroundColor: activeLine,
      },
      '.cm-gutters': {
        backgroundColor: gutterBg,
        color: muted,
        border: 'none',
        paddingRight: '8px',
        userSelect: 'none',
      },
      '.cm-activeLineGutter': {
        backgroundColor: activeLine,
        color: fg,
      },
      '.cm-lineNumbers .cm-gutterElement': {
        minWidth: '42px',
        padding: '0 8px 0 12px',
        fontVariantNumeric: 'tabular-nums',
      },
      '.cm-foldGutter .cm-gutterElement': {
        padding: '0 4px',
        cursor: 'pointer',
      },
      '.cm-matchingBracket': {
        backgroundColor: isDark ? 'rgba(59, 130, 246, 0.28)' : 'rgba(37, 99, 235, 0.16)',
        outline: isDark ? '1px solid rgba(96, 165, 250, 0.6)' : '1px solid rgba(37, 99, 235, 0.45)',
      },
      '.cm-panels': {
        backgroundColor: isDark ? '#161b22' : '#f1f5f9',
        color: fg,
        borderTop: `1px solid ${isDark ? '#21262d' : '#cbd5e1'}`,
      },
      '.cm-searchMatch': {
        backgroundColor: 'rgba(234, 179, 8, 0.28)',
        outline: '1px solid rgba(234, 179, 8, 0.65)',
      },
      '.cm-searchMatch.cm-searchMatch-selected': {
        backgroundColor: 'rgba(59, 130, 246, 0.4)',
      },
    },
    { dark: isDark }
  );

  const highlight =
    themeId === 'tokyo-night' || themeId === 'dracula'
      ? syntaxHighlighting(tokyoHighlight)
      : isDark
        ? syntaxHighlighting(darkHighlight)
        : syntaxHighlighting(lightHighlight);

  return [baseTheme, highlight];
}
