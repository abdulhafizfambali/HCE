import test from 'node:test';
import assert from 'node:assert/strict';
import { getRunConfigForFile, resolveRunCommand } from './runFileHelper.ts';

test('getRunConfigForFile produces accurate run commands across supported languages', () => {
  const py = getRunConfigForFile('m.py', 'python');
  assert.equal(py.supported, true);
  assert.equal(py.defaultCommand, 'python "m.py"');
  assert.ok(py.presets.some((p) => p.command.includes('pytest')));

  const js = getRunConfigForFile('src/index.js', 'javascript');
  assert.equal(js.supported, true);
  assert.equal(js.defaultCommand, 'node "src/index.js"');

  const ts = getRunConfigForFile('scripts/job.ts', 'typescript');
  assert.equal(ts.supported, true);
  assert.equal(ts.defaultCommand, 'node "scripts/job.ts"');

  const cpp = getRunConfigForFile('main.cpp', 'cpp');
  assert.equal(cpp.supported, true);
  assert.equal(cpp.defaultCommand, 'g++ "main.cpp" -o ".hce-bin/main" && ".hce-bin/main"');

  const java = getRunConfigForFile('src/Main.java', 'java');
  assert.equal(java.supported, true);
  assert.equal(java.defaultCommand, 'javac -d .hce-bin/java "src/Main.java" && java -cp .hce-bin/java Main');

  const md = getRunConfigForFile('README.md', 'markdown');
  assert.equal(md.supported, false);
});

test('resolveRunCommand respects per-file custom commands and falls back to default', () => {
  assert.equal(resolveRunCommand('app.py', 'python'), 'python "app.py"');
  assert.equal(
    resolveRunCommand('app.py', 'python', 'python -m unittest app.py'),
    'python -m unittest app.py'
  );
  assert.equal(resolveRunCommand('app.py', 'python', '   '), 'python "app.py"');
});
