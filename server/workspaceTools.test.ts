import test from 'node:test';
import assert from 'node:assert/strict';
import {
  editSymbolBlock,
  findSymbolReferences,
  getFileMetadata,
  insertCodeAtLocation,
  inspectProjectStructure,
  readFileWithChunking,
  renameSymbolAcrossWorkspace,
  replaceTextScoped,
  searchSymbolsInWorkspace,
} from './workspaceTools.ts';

function buildMassiveSourceFile(totalPaddingLines = 2000): string {
  const lines: string[] = [];
  for (let i = 1; i <= Math.floor(totalPaddingLines / 2); i++) {
    lines.push(`export const helperValue${i} = ${i};`);
  }
  lines.push(
    'export function computeInvoiceTotal(items: Array<{ price: number; qty: number }>): number {',
    '  let sum = 0;',
    '  for (const item of items) {',
    '    sum += item.price * item.qty;',
    '  }',
    '  return sum;',
    '}'
  );
  for (let i = Math.floor(totalPaddingLines / 2) + 1; i <= totalPaddingLines; i++) {
    lines.push(`export const helperValue${i} = ${i};`);
  }
  return lines.join('\n');
}

test('Test A: readFileWithChunking and editSymbolBlock preserve ~2,000 unrelated lines', () => {
  const bigFile = buildMassiveSourceFile(2000);
  const fileMap = new Map<string, string>([['src/billing.ts', bigFile]]);

  const meta = getFileMetadata(fileMap, 'src/billing.ts');
  assert.equal(meta.ok, true);
  assert.equal(meta.exists, true);
  assert.ok(meta.lineCount >= 2000);

  const chunk1 = readFileWithChunking(fileMap, 'src/billing.ts', 1, 300);
  assert.equal(chunk1.ok, true);
  assert.equal(chunk1.truncated, true);
  assert.equal(chunk1.nextStartLine, 301);

  const symSearch = searchSymbolsInWorkspace(fileMap, 'computeInvoiceTotal');
  assert.equal(symSearch.symbols.length, 1);
  const targetLine = symSearch.symbols[0].line;
  assert.ok(targetLine > 995 && targetLine < 1015);

  const targetSlice = readFileWithChunking(fileMap, 'src/billing.ts', targetLine, 12);
  assert.ok(targetSlice.content.includes('computeInvoiceTotal'));

  const editRes = editSymbolBlock(
    bigFile,
    'src/billing.ts',
    'computeInvoiceTotal',
    [
      'export function computeInvoiceTotal(items: Array<{ price: number; qty: number }>, taxRate = 0.05): number {',
      '  const subtotal = items.reduce((acc, item) => acc + item.price * item.qty, 0);',
      '  return Math.round(subtotal * (1 + taxRate) * 100) / 100;',
      '}',
    ].join('\n')
  );
  assert.equal(editRes.ok, true);
  if (!editRes.ok) throw new Error('Expected editSymbolBlock to succeed');

  const updatedLines = editRes.updatedContent.split('\n');
  assert.ok(updatedLines.length >= 2000);
  assert.equal(updatedLines[0], 'export const helperValue1 = 1;');
  assert.equal(updatedLines[updatedLines.length - 1], 'export const helperValue2000 = 2000;');
  assert.ok(editRes.updatedContent.includes('taxRate = 0.05'));
});

test('insertCodeAtLocation inserts cleanly before/after anchor or line without clobbering siblings', () => {
  const src = [
    'import express from "express";',
    'const app = express();',
    'app.get("/health", (_req, res) => res.json({ ok: true }));',
    'export default app;',
  ].join('\n');

  const insAfter = insertCodeAtLocation(src, 'app.get("/version", (_req, res) => res.json({ v: 1 }));', {
    anchorText: 'app.get("/health", (_req, res) => res.json({ ok: true }));',
    position: 'after',
  });
  assert.equal(insAfter.ok, true);
  if (!insAfter.ok) throw new Error('Expected insertCodeAtLocation after anchor to succeed');
  const lines = insAfter.updatedContent.split('\n');
  assert.equal(lines[2], 'app.get("/health", (_req, res) => res.json({ ok: true }));');
  assert.equal(lines[3], 'app.get("/version", (_req, res) => res.json({ v: 1 }));');
  assert.equal(lines[4], 'export default app;');
});

test('findSymbolReferences, replaceTextScoped, and renameSymbolAcrossWorkspace respect whole identifiers', () => {
  const fileMap = new Map<string, string>([
    [
      'src/math.ts',
      'export function calcTax(amount: number) {\n  return amount * 0.15;\n}\nexport function calcTaxRate() {\n  return 0.15;\n}',
    ],
    [
      'src/order.ts',
      'import { calcTax, calcTaxRate } from "./math";\nexport const total = 100 + calcTax(100) + calcTaxRate();',
    ],
  ]);

  const refs = findSymbolReferences(fileMap, 'calcTax');
  assert.equal(refs.totalMatched, 3);
  assert.equal(refs.references.some((r) => r.path === 'src/math.ts' && r.isDefinition), true);
  assert.equal(refs.references.some((r) => r.path === 'src/order.ts' && !r.isDefinition), true);

  const renamed = renameSymbolAcrossWorkspace(fileMap, 'calcTax', 'calculateTax');
  assert.equal(renamed.ok, true);
  assert.equal(renamed.totalReplacements, 3);
  const updatedMath = renamed.updates.find((u) => u.path === 'src/math.ts')?.updatedContent ?? '';
  assert.ok(updatedMath.includes('function calculateTax('));
  assert.ok(updatedMath.includes('function calcTaxRate('));

  const replaced = replaceTextScoped(updatedMath, '0.15', '0.18', true);
  assert.equal(replaced.ok, true);
  if (replaced.ok) {
    assert.equal(replaced.replacements, 2);
  }
});

test('editSymbolBlock handles Python indent-delimited functions and classes', () => {
  const pyCode = [
    'def greet(name):',
    '    return f"Hi {name}"',
    '',
    'def compute(a, b):',
    '    total = a + b',
    '    return total',
    '',
    'def finale():',
    '    return "done"',
  ].join('\n');

  const res = editSymbolBlock(
    pyCode,
    'app.py',
    'compute',
    'def compute(a, b, multiplier=2):\n    return (a + b) * multiplier'
  );
  assert.equal(res.ok, true);
  if (!res.ok) throw new Error('Expected python symbol edit to succeed');
  assert.ok(res.updatedContent.includes('def greet(name):'));
  assert.ok(res.updatedContent.includes('multiplier=2'));
  assert.ok(res.updatedContent.includes('def finale():'));
});

test('inspectProjectStructure detects stacks, scripts, entries, and test files accurately', () => {
  const fileMap = new Map<string, string>([
    [
      'package.json',
      JSON.stringify({
        name: 'campus-hub',
        scripts: { dev: 'vite', build: 'vite build', test: 'node --test' },
        dependencies: { react: '^19.0.0', express: '^4.21.0' },
        devDependencies: { vite: '^8.0.0', typescript: '^5.8.0' },
      }),
    ],
    ['index.html', '<!doctype html><html><body><div id="root"></div></body></html>'],
    ['src/main.tsx', 'export const boot = true;'],
    ['server/app.ts', 'export const api = true;'],
    ['tests/api.test.ts', 'import test from "node:test";'],
  ]);

  const report = inspectProjectStructure(fileMap, ['src', 'server', 'tests']);
  assert.equal(report.packageName, 'campus-hub');
  assert.ok(report.stacks.includes('React'));
  assert.ok(report.stacks.includes('Vite'));
  assert.ok(report.stacks.includes('Express'));
  assert.ok(report.stacks.includes('TypeScript'));
  assert.ok(report.entryPoints.includes('index.html'));
  assert.ok(report.entryPoints.includes('src/main.tsx'));
  assert.ok(report.testFiles.includes('tests/api.test.ts'));
});
