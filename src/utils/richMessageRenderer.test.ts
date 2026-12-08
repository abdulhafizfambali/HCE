import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isSafeRichUrl,
  parseInlineMarkdown,
  parseRichAgentMessage,
  renderLatexToSafeHtml,
  sanitizeSvgMarkup,
  tokenizeCodeLine,
} from './richMessageRenderer.ts';

describe('richMessageRenderer', () => {
  it('parses headings, Markdown tables, lists, blockquotes, code blocks, display LaTeX, and SVGs', () => {
    const sample = [
      '# Architecture Overview',
      '',
      'Here is **bold**, *italic*, `inline()`, and inline math $E = mc^2$.',
      '',
      '$$',
      '\\int_0^\\infty e^{-x^2}\\,dx = \\frac{\\sqrt{\\pi}}{2}',
      '$$',
      '',
      '| Service | Status |',
      '| :--- | ---: |',
      '| Gemini | Ready |',
      '',
      '- [x] Plan sub-tasks',
      '- [ ] Verify build',
      '',
      '> Divide and conquer before writing code.',
      '',
      '```ts',
      'const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });',
      '```',
      '',
      '```svg',
      '<svg viewBox="0 0 100 40"><rect width="100" height="40" fill="#3b82f6"/></svg>',
      '```',
    ].join('\n');

    const blocks = parseRichAgentMessage(sample);
    assert.ok(blocks.some((b) => b.type === 'heading' && b.level === 1));
    assert.ok(blocks.some((b) => b.type === 'math_display' && b.tex.includes('\\sqrt{\\pi}')));
    assert.ok(blocks.some((b) => b.type === 'table' && b.headers[0] === 'Service'));
    assert.ok(blocks.some((b) => b.type === 'list' && b.items[0].checked === true));
    assert.ok(blocks.some((b) => b.type === 'blockquote'));
    assert.ok(blocks.some((b) => b.type === 'code' && b.language === 'ts'));
    assert.ok(blocks.some((b) => b.type === 'svg' && b.sanitized.includes('<rect')));
  });

  it('sanitizes dangerous scripts, foreignObject, and event handlers from SVG markup', () => {
    const dirty =
      '<svg viewBox="0 0 50 50" onload="alert(1)"><script>alert(2)</script><foreignObject><div>x</div></foreignObject><circle cx="25" cy="25" r="20" onclick="evil()" fill="red"/><a xlink:href="javascript:alert(3)"><rect width="10" height="10"/></a></svg>';
    const clean = sanitizeSvgMarkup(dirty);
    assert.ok(clean);
    assert.equal(/<script/i.test(clean), false);
    assert.equal(/foreignobject/i.test(clean), false);
    assert.equal(/onload=/i.test(clean), false);
    assert.equal(/onclick=/i.test(clean), false);
    assert.equal(/javascript:/i.test(clean), false);
    assert.ok(clean.includes('<circle'));
  });

  it('parses inline LaTeX while ignoring plain currency amounts and blocking unsafe links', () => {
    const inline = parseInlineMarkdown(
      'Cost is $50 and energy is $\\alpha + \\beta$. [safe](https://example.com) and [bad](javascript:alert(1))'
    );
    const mathSegs = inline.filter((s) => s.type === 'math_inline');
    assert.equal(mathSegs.length, 1);
    assert.equal(mathSegs[0].tex, '\\alpha + \\beta');

    const linkSegs = inline.filter((s) => s.type === 'link');
    assert.equal(linkSegs.length, 1);
    assert.equal(linkSegs[0].href, 'https://example.com');
    assert.equal(isSafeRichUrl('javascript:alert(1)'), false);
    assert.equal(isSafeRichUrl('https://aistudio.google.com'), true);
  });

  it('renders LaTeX to HTML/MathML via KaTeX', () => {
    const html = renderLatexToSafeHtml('\\frac{a}{b}', true);
    assert.ok(html.includes('katex'));
  });

  it('tokenizes syntax tokens for fenced code lines', () => {
    const tokens = tokenizeCodeLine('const x = 42; // comment', 'ts');
    assert.ok(tokens.some((t) => t.kind === 'keyword' && t.text === 'const'));
    assert.ok(tokens.some((t) => t.kind === 'number' && t.text === '42'));
    assert.ok(tokens.some((t) => t.kind === 'comment'));
  });
});
