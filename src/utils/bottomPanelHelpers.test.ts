import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  createForwardedPortEntry,
  evaluateDebugExpression,
  validatePortNumber,
} from './bottomPanelHelpers.ts';

describe('validatePortNumber', () => {
  it('accepts valid TCP ports from 1 to 65535', () => {
    assert.deepEqual(validatePortNumber('3000'), { ok: true, port: 3000 });
    assert.deepEqual(validatePortNumber(5500), { ok: true, port: 5500 });
    assert.deepEqual(validatePortNumber('1'), { ok: true, port: 1 });
    assert.deepEqual(validatePortNumber('65535'), { ok: true, port: 65535 });
  });

  it('rejects empty, non-numeric, zero, negative, or out-of-range ports', () => {
    assert.equal(validatePortNumber('').ok, false);
    assert.equal(validatePortNumber('0').ok, false);
    assert.equal(validatePortNumber('-80').ok, false);
    assert.equal(validatePortNumber('65536').ok, false);
    assert.equal(validatePortNumber('abc').ok, false);
    assert.equal(validatePortNumber('80.5').ok, false);
  });
});

describe('createForwardedPortEntry', () => {
  it('builds a Live Server preview URL for port 5500', () => {
    const entry = createForwardedPortEntry(5500, 'https://example.run.app');
    assert.equal(entry.port, 5500);
    assert.equal(entry.forwardedAddress, 'https://example.run.app/api/preview/index.html');
    assert.equal(entry.protocol, 'HTTPS');
    assert.equal(entry.runningProcess, 'HCE Live Server');
  });

  it('builds a localhost address for custom forwarded ports', () => {
    const entry = createForwardedPortEntry(8080, 'http://localhost:3000', 'API');
    assert.equal(entry.port, 8080);
    assert.equal(entry.label, 'API');
    assert.equal(entry.forwardedAddress, 'http://127.0.0.1:8080');
    assert.equal(entry.protocol, 'HTTP');
  });
});

describe('evaluateDebugExpression', () => {
  const ctx = {
    workspaceName: 'student-social',
    activeFilePath: 'src/App.tsx',
    filesCount: 4,
    filePaths: ['index.html', 'src/App.tsx', 'src/main.tsx', 'package.json'],
  };

  it('evaluates arithmetic, object, and workspace expressions cleanly', () => {
    const mathRes = evaluateDebugExpression('21 * 2', ctx);
    assert.equal(mathRes.ok, true);
    assert.equal(mathRes.output, '42');

    const wsRes = evaluateDebugExpression('workspace.filesCount', ctx);
    assert.equal(wsRes.ok, true);
    assert.equal(wsRes.output, '4');
  });

  it('captures console.log statements inside evaluated snippets', () => {
    const res = evaluateDebugExpression('console.log("hello", workspace.name); 1 + 1;', ctx);
    assert.equal(res.ok, true);
    assert.deepEqual(res.logs, ['hello student-social']);
  });

  it('returns structured errors on invalid syntax or runtime exceptions', () => {
    const res = evaluateDebugExpression('nonExistentVar.foo', ctx);
    assert.equal(res.ok, false);
    assert.match(res.output, /ReferenceError/);
  });
});
