import katex from 'katex';

export type RichBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'code'; language: string; content: string }
  | { type: 'svg'; raw: string; sanitized: string }
  | { type: 'math_display'; tex: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'hr' }
  | { type: 'list'; ordered: boolean; items: Array<{ text: string; checked?: boolean }> }
  | { type: 'table'; headers: string[]; alignments: Array<'left' | 'center' | 'right'>; rows: string[][] };

export type InlineSegment =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: InlineSegment[] }
  | { type: 'italic'; children: InlineSegment[] }
  | { type: 'strike'; children: InlineSegment[] }
  | { type: 'code'; text: string }
  | { type: 'math_inline'; tex: string }
  | { type: 'link'; label: string; href: string };

export interface SyntaxToken {
  text: string;
  kind: 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'type' | 'operator';
}

export function isSafeRichUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#') || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

const DANGEROUS_SVG_TAG_REGEX =
  /<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>|<\s*(script|foreignObject|iframe|object|embed|applet|meta|link|base)\b[^>]*\/?>/gi;
const ON_EVENT_ATTR_REGEX = /\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const UNSAFE_HREF_ATTR_REGEX =
  /\s+(?:xlink:)?(?:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript:|vbscript:|data:text\/html|https?:\/\/|\/\/)[^"]*"|'\s*(?:javascript:|vbscript:|data:text\/html|https?:\/\/|\/\/)[^']*')/gi;

/**
 * Strictly sanitizes raw SVG markup so untrusted scripts, foreignObject HTML,
 * inline event handlers, and external URLs cannot execute inside the chat UI.
 */
export function sanitizeSvgMarkup(rawSvg: string): string | null {
  const trimmed = rawSvg.trim();
  const svgMatch = trimmed.match(/<svg\b[\s\S]*<\/svg>/i);
  if (!svgMatch) return null;

  let candidate = svgMatch[0];

  if (typeof DOMParser !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(candidate, 'image/svg+xml');
      const parserErr = doc.querySelector('parsererror');
      const root = doc.documentElement;
      if (!parserErr && root && root.tagName.toLowerCase() === 'svg') {
        const forbiddenTags = new Set([
          'script',
          'foreignobject',
          'iframe',
          'object',
          'embed',
          'applet',
          'meta',
          'link',
          'base',
        ]);
        const walk = (el: Element) => {
          const children = Array.from(el.children);
          for (const child of children) {
            if (forbiddenTags.has(child.tagName.toLowerCase())) {
              child.remove();
            } else {
              walk(child);
            }
          }
          for (const attr of Array.from(el.attributes)) {
            const nameLower = attr.name.toLowerCase();
            const valLower = attr.value.trim().toLowerCase();
            if (nameLower.startsWith('on')) {
              el.removeAttribute(attr.name);
              continue;
            }
            if (
              (nameLower === 'href' || nameLower === 'xlink:href' || nameLower === 'src') &&
              !valLower.startsWith('#')
            ) {
              el.removeAttribute(attr.name);
              continue;
            }
            if (
              valLower.includes('javascript:') ||
              valLower.includes('vbscript:') ||
              valLower.includes('data:text/html')
            ) {
              el.removeAttribute(attr.name);
            }
          }
        };
        walk(root);
        if (!root.getAttribute('role')) {
          root.setAttribute('role', 'img');
        }
        return new XMLSerializer().serializeToString(root);
      }
    } catch {
      // fall through to regex sanitizer
    }
  }

  candidate = candidate
    .replace(DANGEROUS_SVG_TAG_REGEX, '')
    .replace(ON_EVENT_ATTR_REGEX, '')
    .replace(UNSAFE_HREF_ATTR_REGEX, '');

  return /<svg\b[\s\S]*<\/svg>/i.test(candidate) ? candidate : null;
}

export function renderLatexToSafeHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
      output: 'htmlAndMathml',
    });
  } catch {
    return '';
  }
}

function isSvgSnippet(language: string, content: string): boolean {
  const cleanLang = language.trim().toLowerCase();
  const trimmed = content.trim();
  if (!/<svg\b[\s\S]*<\/svg>\s*$/i.test(trimmed)) return false;
  return cleanLang === 'svg' || cleanLang === 'xml' || cleanLang === 'html' || cleanLang === '';
}

function splitParagraphAndInlineSvgs(text: string): RichBlock[] {
  const out: RichBlock[] = [];
  const svgRegex = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = svgRegex.exec(text)) !== null) {
    const before = text.slice(lastIdx, match.index).trim();
    if (before) {
      out.push(...parseMarkdownSegment(before));
    }
    const sanitized = sanitizeSvgMarkup(match[0]);
    if (sanitized) {
      out.push({ type: 'svg', raw: match[0], sanitized });
    } else {
      out.push({ type: 'code', language: 'svg', content: match[0] });
    }
    lastIdx = svgRegex.lastIndex;
  }

  const tail = text.slice(lastIdx).trim();
  if (tail) {
    out.push(...parseMarkdownSegment(tail));
  }
  return out;
}

function parseTableRow(line: string): string[] {
  let clean = line.trim();
  if (clean.startsWith('|')) clean = clean.slice(1);
  if (clean.endsWith('|')) clean = clean.slice(0, -1);
  return clean.split('|').map((cell) => cell.trim());
}

function parseTableSeparator(line: string): Array<'left' | 'center' | 'right'> | null {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return null;
  const cells = parseTableRow(trimmed);
  if (cells.length === 0) return null;
  const alignments: Array<'left' | 'center' | 'right'> = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    if (cell.startsWith(':') && cell.endsWith(':')) alignments.push('center');
    else if (cell.endsWith(':')) alignments.push('right');
    else alignments.push('left');
  }
  return alignments;
}

function parseMarkdownSegment(rawSegment: string): RichBlock[] {
  const blocks: RichBlock[] = [];
  const lines = rawSegment.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let paraBuffer: string[] = [];

  const flushPara = () => {
    if (paraBuffer.length > 0) {
      const joined = paraBuffer.join('\n').trim();
      if (joined) blocks.push({ type: 'paragraph', text: joined });
      paraBuffer = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      flushPara();
      i++;
      continue;
    }

    // Display math blocks: $$ ... $$ or \[ ... \]
    if (trimmed.startsWith('$$') || trimmed.startsWith('\\[')) {
      const isBracket = trimmed.startsWith('\\[');
      const closeToken = isBracket ? '\\]' : '$$';
      const openLen = 2;
      const sameLineClose = trimmed.indexOf(closeToken, openLen);
      if (sameLineClose !== -1) {
        flushPara();
        const tex = trimmed.slice(openLen, sameLineClose).trim();
        if (tex) blocks.push({ type: 'math_display', tex });
        i++;
        continue;
      }
      let j = i + 1;
      const mathLines = [trimmed.slice(openLen)];
      let foundClose = false;
      while (j < lines.length) {
        const cur = lines[j];
        const closeIdx = cur.indexOf(closeToken);
        if (closeIdx !== -1) {
          mathLines.push(cur.slice(0, closeIdx));
          foundClose = true;
          break;
        }
        mathLines.push(cur);
        j++;
      }
      if (foundClose) {
        flushPara();
        const tex = mathLines.join('\n').trim();
        if (tex) blocks.push({ type: 'math_display', tex });
        i = j + 1;
        continue;
      }
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushPara();
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/);
    if (headingMatch) {
      flushPara();
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length as 1 | 2 | 3 | 4 | 5 | 6,
        text: headingMatch[2],
      });
      i++;
      continue;
    }

    // Table
    if (trimmed.includes('|') && i + 1 < lines.length) {
      const alignments = parseTableSeparator(lines[i + 1]);
      if (alignments) {
        flushPara();
        const headers = parseTableRow(line);
        const rows: string[][] = [];
        i += 2;
        while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
          rows.push(parseTableRow(lines[i]));
          i++;
        }
        blocks.push({ type: 'table', headers, alignments, rows });
        continue;
      }
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      flushPara();
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Ordered or Unordered list
    const ulMatch = line.match(/^\s*(?:[-*+])\s+(.*)$/);
    const olMatch = line.match(/^\s*\d+\.\s+(.*)$/);
    if (ulMatch || olMatch) {
      flushPara();
      const ordered = Boolean(olMatch);
      const items: Array<{ text: string; checked?: boolean }> = [];
      while (i < lines.length) {
        const curLine = lines[i];
        const curMatch = ordered
          ? curLine.match(/^\s*\d+\.\s+(.*)$/)
          : curLine.match(/^\s*(?:[-*+])\s+(.*)$/);
        if (!curMatch) break;
        let itemText = curMatch[1];
        let checked: boolean | undefined;
        const taskMatch = itemText.match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          checked = taskMatch[1].toLowerCase() === 'x';
          itemText = taskMatch[2];
        }
        items.push({ text: itemText, checked });
        i++;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    paraBuffer.push(line);
    i++;
  }

  flushPara();
  return blocks;
}

/**
 * Parses an assistant message into structured Markdown, syntax-highlighted code,
 * LaTeX math (display + inline), and sanitized SVG diagram blocks.
 */
export function parseRichAgentMessage(raw: string): RichBlock[] {
  if (!raw) return [];
  const blocks: RichBlock[] = [];
  const fenceRegex = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const before = raw.slice(lastIndex, match.index).trim();
      if (before) {
        blocks.push(...splitParagraphAndInlineSvgs(before));
      }
    }

    const language = (match[1] ?? '').trim().toLowerCase();
    const content = (match[2] ?? '').replace(/\n$/, '');

    if (isSvgSnippet(language, content)) {
      const sanitized = sanitizeSvgMarkup(content);
      if (sanitized) {
        blocks.push({ type: 'svg', raw: content, sanitized });
      } else {
        blocks.push({ type: 'code', language: language || 'svg', content });
      }
    } else {
      blocks.push({ type: 'code', language, content });
    }

    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < raw.length) {
    const remaining = raw.slice(lastIndex).trim();
    if (remaining) {
      blocks.push(...splitParagraphAndInlineSvgs(remaining));
    }
  }

  return blocks.length > 0 ? blocks : [{ type: 'paragraph', text: raw }];
}

/**
 * Parses inline markdown, inline LaTeX ($...$, \(...\)), inline code, links,
 * bold, italic, and strikethrough safely into AST segments.
 */
export function parseInlineMarkdown(text: string): InlineSegment[] {
  if (!text) return [];
  const segments: InlineSegment[] = [];
  let i = 0;
  let plainBuf = '';

  const flushPlain = () => {
    if (plainBuf) {
      segments.push({ type: 'text', text: plainBuf });
      plainBuf = '';
    }
  };

  while (i < text.length) {
    // Escaped character
    if (text[i] === '\\' && i + 1 < text.length) {
      if (text[i + 1] === '(') {
        const closeIdx = text.indexOf('\\)', i + 2);
        if (closeIdx !== -1) {
          flushPlain();
          const tex = text.slice(i + 2, closeIdx).trim();
          if (tex) segments.push({ type: 'math_inline', tex });
          i = closeIdx + 2;
          continue;
        }
      }
      if (text[i + 1] === '$') {
        plainBuf += '$';
        i += 2;
        continue;
      }
    }

    // Inline code `...`
    if (text[i] === '`') {
      const closeIdx = text.indexOf('`', i + 1);
      if (closeIdx !== -1) {
        flushPlain();
        segments.push({ type: 'code', text: text.slice(i + 1, closeIdx) });
        i = closeIdx + 1;
        continue;
      }
    }

    // Inline LaTeX $...$ (guard against standalone currency like $50 or $100)
    if (text[i] === '$' && text[i + 1] !== '$' && text[i + 1] !== ' ') {
      const closeIdx = text.indexOf('$', i + 1);
      if (closeIdx !== -1 && text[closeIdx - 1] !== ' ' && text[closeIdx + 1] !== '$') {
        const texCandidate = text.slice(i + 1, closeIdx);
        if (!texCandidate.includes('\n') && texCandidate.length <= 200) {
          const looksLikeCurrencyOnly = /^\d+(?:[.,]\d+)?$/.test(texCandidate.trim()) && !/\\[a-zA-Z]/.test(texCandidate);
          if (!looksLikeCurrencyOnly) {
            flushPlain();
            segments.push({ type: 'math_inline', tex: texCandidate });
            i = closeIdx + 1;
            continue;
          }
        }
      }
    }

    // Markdown link [label](href)
    if (text[i] === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen !== -1) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (label && isSafeRichUrl(href)) {
            flushPlain();
            segments.push({ type: 'link', label, href });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Bold **...** or __...__
    if ((text[i] === '*' && text[i + 1] === '*') || (text[i] === '_' && text[i + 1] === '_')) {
      const marker = text.slice(i, i + 2);
      const closeIdx = text.indexOf(marker, i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        flushPlain();
        segments.push({ type: 'bold', children: parseInlineMarkdown(text.slice(i + 2, closeIdx)) });
        i = closeIdx + 2;
        continue;
      }
    }

    // Strikethrough ~~...~~
    if (text[i] === '~' && text[i + 1] === '~') {
      const closeIdx = text.indexOf('~~', i + 2);
      if (closeIdx !== -1 && closeIdx > i + 2) {
        flushPlain();
        segments.push({ type: 'strike', children: parseInlineMarkdown(text.slice(i + 2, closeIdx)) });
        i = closeIdx + 2;
        continue;
      }
    }

    // Italic *...*
    if (text[i] === '*' && text[i + 1] !== '*' && text[i + 1] !== ' ') {
      const closeIdx = text.indexOf('*', i + 1);
      if (closeIdx !== -1 && closeIdx > i + 1 && text[closeIdx - 1] !== ' ') {
        flushPlain();
        segments.push({ type: 'italic', children: parseInlineMarkdown(text.slice(i + 1, closeIdx)) });
        i = closeIdx + 1;
        continue;
      }
    }

    plainBuf += text[i];
    i++;
  }

  flushPlain();
  return segments;
}

const KEYWORD_SET = new Set([
  'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function', 'async', 'await',
  'return', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch',
  'finally', 'throw', 'new', 'class', 'extends', 'implements', 'interface', 'type', 'enum',
  'public', 'private', 'protected', 'readonly', 'true', 'false', 'null', 'undefined', 'void',
  'def', 'elif', 'pass', 'raise', 'with', 'as', 'lambda', 'yield', 'None', 'True', 'False',
  'match', 'rules_version', 'service', 'allow', 'read', 'write', 'create', 'update', 'delete',
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE', 'JOIN', 'ORDER', 'BY', 'CREATE',
  'fun', 'val', 'object', 'package', 'fn', 'pub', 'struct', 'impl', 'use', 'mod',
]);

const TYPE_SET = new Set([
  'string', 'number', 'boolean', 'Promise', 'Record', 'Array', 'Map', 'Set', 'Error', 'Response',
  'Request', 'GoogleGenAI', 'ThinkingLevel', 'Firestore', 'Auth', 'React', 'FC', 'str', 'int',
  'float', 'bool', 'dict', 'list', 'Optional', 'String', 'Int', 'Boolean',
]);

export function tokenizeCodeLine(line: string, _language: string): SyntaxToken[] {
  if (!line) return [{ text: '', kind: 'plain' }];
  const tokens: SyntaxToken[] = [];
  const regex = /(\/\/.*$|#.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b|[=<>!+\-*/%&|^~?:;,.{}()[\]]+)/gm;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index), kind: 'plain' });
    }
    const raw = match[0];
    let kind: SyntaxToken['kind'] = 'plain';
    if (raw.startsWith('//') || raw.startsWith('#')) {
      kind = 'comment';
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith('`')) {
      kind = 'string';
    } else if (/^\d/.test(raw)) {
      kind = 'number';
    } else if (KEYWORD_SET.has(raw)) {
      kind = 'keyword';
    } else if (TYPE_SET.has(raw)) {
      kind = 'type';
    } else if (/^[=<>!+\-*/%&|^~?:;,.{}()[\]]+$/.test(raw)) {
      kind = 'operator';
    }
    tokens.push({ text: raw, kind });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), kind: 'plain' });
  }
  return tokens;
}
