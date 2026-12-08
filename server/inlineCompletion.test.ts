import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildInlineCompletionPrompt,
  cleanInlineCompletionOutput,
} from './inlineCompletion.ts';

describe('buildInlineCompletionPrompt', () => {
  it('constructs a focused completion prompt with file metadata, prefix, and suffix', () => {
    const { systemInstruction, userPrompt } = buildInlineCompletionPrompt({
      filePath: 'src/math.ts',
      language: 'typescript',
      prefix: 'export function add(a: number, b: number) {\n  return ',
      suffix: '\n}',
    });
    assert.match(systemInstruction, /ONLY raw code/);
    assert.match(userPrompt, /File: src\/math\.ts \(language: typescript\)/);
    assert.match(userPrompt, /<<<CURSOR>>>/);
  });
});

describe('cleanInlineCompletionOutput', () => {
  it('strips markdown fences and prefix/suffix overlap cleanly', () => {
    const raw = '```ts\n  return a + b;\n}\n```';
    const cleaned = cleanInlineCompletionOutput(
      raw,
      'export function add(a: number, b: number) {\n  return ',
      '\n}'
    );
    assert.equal(cleaned, 'a + b;');
  });

  it('caps overly long completions to 12 lines and removes empty whitespace results', () => {
    assert.equal(cleanInlineCompletionOutput('   \n  ', 'const x = ', ''), '');
    const fifteenLines = Array.from({ length: 15 }, (_, i) => `line${i}`).join('\n');
    const capped = cleanInlineCompletionOutput(fifteenLines, '', '');
    assert.equal(capped.split('\n').length, 12);
  });
});
