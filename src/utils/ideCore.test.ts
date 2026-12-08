import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguageFromPath, formatCodeContent } from './languageRegistry';
import { computeLineDiff, getCompactDiffHunks } from './diffEngine';
import { buildFileTree, fuzzyFilterPaths, searchWorkspaceFiles } from './workspaceSearch';
import { analyzeFileDiagnostics } from './diagnostics';
import { executeTerminalCommand } from './terminalEngine';
import type { WorkspaceFile } from '../types/ide';

function makeFiles(entries: Record<string, string>): Record<string, WorkspaceFile> {
  const out: Record<string, WorkspaceFile> = {};
  for (const [path, content] of Object.entries(entries)) {
    out[path] = {
      path,
      content,
      originalContent: content,
      language: detectLanguageFromPath(path),
      lastModified: 1000,
    };
  }
  return out;
}

test('languageRegistry detects diverse languages accurately', () => {
  assert.equal(detectLanguageFromPath('src/App.tsx'), 'tsx');
  assert.equal(detectLanguageFromPath('services/worker.py'), 'python');
  assert.equal(detectLanguageFromPath('crates/engine/src/main.rs'), 'rust');
  assert.equal(detectLanguageFromPath('cmd/server/main.go'), 'go');
  assert.equal(detectLanguageFromPath('native/tensor.cpp'), 'cpp');
  assert.equal(detectLanguageFromPath('db/schema.sql'), 'sql');
  assert.equal(detectLanguageFromPath('Dockerfile'), 'shell');
  assert.equal(detectLanguageFromPath('package.json'), 'json');
});

test('formatCodeContent pretty-prints JSON and trims trailing whitespace', () => {
  const formattedJson = formatCodeContent('{"a":1,"b":[2,3]}', 'json', 2);
  assert.equal(formattedJson, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n');

  const formattedTs = formatCodeContent('const x = 1;   \nconst y = 2;\t\n\n\n', 'typescript', 2);
  assert.equal(formattedTs, 'const x = 1;\nconst y = 2;\n\n');
});

test('diffEngine computes additions, deletions, and compact hunks', () => {
  const oldText = ['line 1', 'line 2', 'line 3', 'line 4', 'line 5'].join('\n');
  const newText = ['line 1', 'line 2 updated', 'line 3', 'line 4', 'line 5', 'line 6'].join('\n');
  const diff = computeLineDiff(oldText, newText);

  assert.equal(diff.additions, 2);
  assert.equal(diff.deletions, 1);
  const hunks = getCompactDiffHunks(diff, 1);
  assert.ok(hunks.some((h) => h.type === 'remove' && h.text === 'line 2'));
  assert.ok(hunks.some((h) => h.type === 'add' && h.text === 'line 2 updated'));
  assert.ok(hunks.some((h) => h.type === 'add' && h.text === 'line 6'));
});

test('workspaceSearch builds sorted tree and performs multi-file search', () => {
  const files = makeFiles({
    'README.md': '# Hafiz Code Editor\nFast editor',
    'src/index.ts': 'export const editorName = "HCE";\n// TODO: optimize parser',
    'src/utils/math.ts': 'export function add(a: number, b: number) { return a + b; }',
  });

  const tree = buildFileTree(files);
  assert.equal(tree[0].type, 'folder');
  assert.equal(tree[0].name, 'src');
  assert.equal(tree[1].type, 'file');
  assert.equal(tree[1].name, 'README.md');

  const groups = searchWorkspaceFiles(files, 'editor', { caseSensitive: false });
  assert.equal(groups.length, 2);
  assert.equal(groups[0].path, 'README.md');
  assert.equal(groups[0].matches.length, 2);

  const fuzzy = fuzzyFilterPaths(Object.keys(files), 'mth');
  assert.equal(fuzzy[0], 'src/utils/math.ts');
});

test('diagnostics detects JSON errors, unmatched delimiters, and TODO/FIXME notes', () => {
  const jsonIssues = analyzeFileDiagnostics('bad.json', '{"a": 1,}', 'json');
  assert.equal(jsonIssues.length, 1);
  assert.equal(jsonIssues[0].severity, 'error');

  const tsIssues = analyzeFileDiagnostics(
    'app.ts',
    'function test() {\n  const s = "}";\n  // FIXME: handle edge case\n',
    'typescript'
  );
  assert.ok(tsIssues.some((d) => d.severity === 'error' && d.message.includes("Unclosed delimiter '{'")));
  assert.ok(tsIssues.some((d) => d.severity === 'warning' && d.message.includes('FIXME')));

  const rustIssues = analyzeFileDiagnostics(
    'lib.rs',
    "pub struct Token<'a> { pub slice: &'a str }\npub fn ch() -> char { 'x' }",
    'rust'
  );
  assert.equal(rustIssues.length, 0);

  const pyIssues = analyzeFileDiagnostics(
    'main.py',
    'def greet(name)\n    print "hello"\n',
    'python',
    { pythonLinting: true }
  );
  assert.ok(pyIssues.some((d) => d.severity === 'error' && d.message.includes("Expected ':'")));
  assert.ok(pyIssues.some((d) => d.severity === 'warning' && d.message.includes('print(...)')));

  const validPy = analyzeFileDiagnostics(
    'valid.py',
    'def greet(name: str) -> None:\n    print(f"Hello {name}")\n',
    'python',
    { pythonLinting: true }
  );
  assert.equal(validPy.length, 0);
});

test('terminalEngine executes ls, cd, cat, touch, and node commands safely', () => {
  const files = makeFiles({
    'src/hello.js': 'console.log("Hello HCE", 2 + 3);',
    'README.md': 'Line 1\nLine 2',
  });

  const lsRes = executeTerminalCommand('ls', '', files);
  assert.ok(lsRes.output[0].includes('src/'));
  assert.ok(lsRes.output[0].includes('README.md'));

  const cdRes = executeTerminalCommand('cd src', '', files);
  assert.equal(cdRes.newCwd, 'src');

  const nodeRes = executeTerminalCommand('node hello.js', 'src', files);
  assert.deepEqual(nodeRes.output, ['Hello HCE 5']);

  const touchRes = executeTerminalCommand('touch notes.txt', '', files);
  assert.deepEqual(touchRes.createdFile, { path: 'notes.txt', content: '' });
});

test('unicode and multilingual characters are preserved in search, workspace and diffing', () => {
  const fixture = makeFiles({
    'src/unicode-showcase.ts': [
      '// 🚀 Hafiz Code Editor Unicode Showcase',
      'export const greetings = {',
      '  ar: "مرحبا بكم في محرر حافظ للأكواد",',
      '  zh: "哈菲兹代码编辑器",',
      '  ja: "こんにちは世界",',
      '  math: "∀x ∈ ℝ, x² ≥ 0",',
      '};',
    ].join('\n'),
  });
  const content = fixture['src/unicode-showcase.ts'].content;

  // Verify presence of emojis, Arabic, Chinese, Japanese, and math formulas
  assert.ok(content.includes('🚀'), 'Must contain emoji');
  assert.ok(content.includes('مرحبا بكم في محرر حافظ للأكواد'), 'Must contain Arabic');
  assert.ok(content.includes('哈菲兹代码编辑器'), 'Must contain Chinese');
  assert.ok(content.includes('こんにちは世界'), 'Must contain Japanese');
  assert.ok(content.includes('∀x ∈ ℝ'), 'Must contain math symbols');

  // Verify search finds Arabic, Chinese, and emojis accurately
  const arabicMatches = searchWorkspaceFiles(fixture, 'مرحبا', { caseSensitive: true });
  assert.ok(arabicMatches.length > 0, 'Should find Arabic occurrences');

  const chineseMatches = searchWorkspaceFiles(fixture, '哈菲兹', { caseSensitive: true });
  assert.ok(chineseMatches.length > 0, 'Should find Chinese occurrences');

  const emojiMatches = searchWorkspaceFiles(fixture, '🚀', { caseSensitive: true });
  assert.ok(emojiMatches.length > 0, 'Should find Emoji occurrences');

  // Verify diffing preserves multibyte unicode characters
  const diff = computeLineDiff('مرحبا بالعالم', 'مرحبا بكم في محرر حافظ');
  assert.ok(diff.additions > 0 && diff.deletions > 0);
  assert.ok(diff.lines.some((l) => l.type === 'add' && l.text.includes('محرر حافظ')));
});

