import test from 'node:test';
import assert from 'node:assert/strict';
import { formatSourceCode } from './codeFormatter.ts';

test('formats compressed single-line CSS into readable multi-line declarations', async () => {
  const res = await formatSourceCode({
    filePath: 'styles/main.css',
    content: '.navbar { background: #333; color: white; padding: 1rem; display: flex; }',
  });
  assert.equal(res.changed, true);
  assert.equal(res.formatterUsed, 'prettier:css');
  assert.equal(
    res.formatted,
    ['.navbar {', '  background: #333;', '  color: white;', '  padding: 1rem;', '  display: flex;', '}', ''].join('\n')
  );
});

test('formats JS, TS, JSX, TSX, HTML, and JSON cleanly', async () => {
  const tsRes = await formatSourceCode({
    filePath: 'src/app.ts',
    content: 'export function add(a:number,b:number){return a+b;}',
  });
  assert.equal(tsRes.formatterUsed, 'prettier:typescript');
  assert.match(tsRes.formatted, /export function add\(a: number, b: number\)/);
  assert.ok(tsRes.formatted.split('\n').length >= 3);

  const tsxRes = await formatSourceCode({
    filePath: 'src/Button.tsx',
    content: 'export const Button=({label}:{label:string})=><button className="btn">{label}</button>;',
  });
  assert.equal(tsxRes.formatterUsed, 'prettier:typescript');
  assert.match(tsxRes.formatted, /export const Button =/);

  const htmlRes = await formatSourceCode({
    filePath: 'index.html',
    content: '<!doctype html><html><body><div class="app"><h1>Hello</h1></div></body></html>',
  });
  assert.equal(htmlRes.formatterUsed, 'prettier:html');
  assert.ok(htmlRes.formatted.split('\n').length > 4);

  const jsonRes = await formatSourceCode({
    filePath: 'config.json',
    content: '{"port":3000,"features":["auth","build"]}',
  });
  assert.equal(jsonRes.formatterUsed, 'prettier:json');
  assert.match(jsonRes.formatted, /"port": 3000/);
});

test('respects project .prettierrc.json and .editorconfig formatting rules', async () => {
  const workspaceFiles = new Map<string, string>([
    [
      '.prettierrc.json',
      JSON.stringify({ tabWidth: 4, singleQuote: false, semi: false }),
    ],
  ]);

  const res = await formatSourceCode({
    filePath: 'src/hello.ts',
    content: "export const greet = (name: string) => { return 'hello ' + name; };",
    workspaceFiles,
  });

  assert.equal(res.formatterUsed, 'prettier:typescript');
  assert.match(res.formatted, /^    return "hello " \+ name$/m);
  assert.doesNotMatch(res.formatted, /;$/m);

  const pyWorkspace = new Map<string, string>([
    ['.editorconfig', '[*.py]\nindent_size = 2\n'],
  ]);
  const pyRes = await formatSourceCode({
    filePath: 'app.py',
    content: 'def square(x): return x * x\n',
    workspaceFiles: pyWorkspace,
  });
  assert.equal(pyRes.formatterUsed, 'python-pep8-formatter');
  assert.equal(pyRes.formatted, 'def square(x):\n  return x * x\n');
});

test('formats Python, Java, C, and C++ safely without altering program semantics', async () => {
  const pyRes = await formatSourceCode({
    filePath: 'main.py',
    content: 'import sys\ndef add(a, b): return a + b\nclass Box: pass\n',
  });
  assert.equal(pyRes.formatterUsed, 'python-pep8-formatter');
  assert.match(pyRes.formatted, /\n\ndef add\(a, b\):\n    return a \+ b\n\n\nclass Box:\n    pass\n/);

  const cInput = '#include <stdio.h>\nint main(){int x=1;if(x>0){printf("ok");}return 0;}';
  const cRes = await formatSourceCode({
    filePath: 'main.c',
    content: cInput,
  });
  assert.equal(cRes.formatterUsed, 'brace-formatter:c');
  assert.ok(cRes.formatted.split('\n').length >= 6);
  assert.equal(
    cRes.formatted.replace(/\s+/g, ''),
    cInput.replace(/\s+/g, '')
  );

  const javaInput = 'public class App{public static void main(String[] args){System.out.println("hi");}}';
  const javaRes = await formatSourceCode({
    filePath: 'App.java',
    content: javaInput,
  });
  assert.equal(javaRes.formatterUsed, 'brace-formatter:java');
  assert.ok(javaRes.formatted.split('\n').length >= 5);
  assert.equal(
    javaRes.formatted.replace(/\s+/g, ''),
    javaInput.replace(/\s+/g, '')
  );
});

test('safely skips or falls back on invalid syntax and minified/lock files', async () => {
  const invalidTs = 'export function broken( { return 123;';
  const badRes = await formatSourceCode({
    filePath: 'broken.ts',
    content: invalidTs,
  });
  assert.equal(badRes.formatted, invalidTs);
  assert.equal(badRes.changed, false);

  const minRes = await formatSourceCode({
    filePath: 'dist/app.min.js',
    content: 'function a(){return 1}',
  });
  assert.equal(minRes.changed, false);
  assert.equal(minRes.formatterUsed, 'none');

  const lockRes = await formatSourceCode({
    filePath: 'package-lock.json',
    content: '{"name":"x"}',
  });
  assert.equal(lockRes.changed, false);
});

test('preserves untouched lines during surgical edits on large divergently formatted files', async () => {
  const originalLines = Array.from(
    { length: 45 },
    (_, i) => `export const   item_${i}   =   "${i}"`
  );
  const originalContent = originalLines.join('\n') + '\n';
  const updatedLines = [...originalLines];
  updatedLines[22] = 'export const   item_22   =   "updated";';
  const nextContent = updatedLines.join('\n') + '\n';

  const res = await formatSourceCode({
    filePath: 'src/legacy.ts',
    content: nextContent,
    originalContent,
    isSurgicalEdit: true,
  });

  // Untouched line 0 and line 44 must keep their original spacing without churn
  const resultLines = res.formatted.split('\n');
  assert.equal(resultLines[0], originalLines[0]);
  assert.equal(resultLines[44], originalLines[44]);
});
