import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentTaskLedger, classifyExecutionError } from './taskLedger.ts';

test('AgentTaskLedger records only real operations and resolves recovered errors cleanly', () => {
  const ledger = new AgentTaskLedger('Build a responsive student grade calculator web app');
  ledger.upsertRequirements([
    { id: 'r1', label: 'Interactive grade form & GPA table', status: 'in_progress' },
    { id: 'r2', label: 'Visual inspection across desktop and mobile', status: 'pending' },
  ]);

  ledger.recordFolderCreate('src');
  ledger.recordFileCreate('src/calculator.ts', 'Core GPA computation logic');
  ledger.recordFileCreate('index.html', 'Main UI');
  ledger.recordFileModify('src/calculator.ts', 'Added weighted credit calculation');

  ledger.recordCommandRun('node --test', '.', 1, 'Cannot find module ./missing.js');
  assert.equal(ledger.errorsEncountered.length, 1);
  assert.equal(ledger.errorsEncountered[0].category, 'missing_dependency');
  assert.equal(ledger.errorsEncountered[0].resolved, false);

  ledger.recordTestRun('node --test', true, '4/4 tests passed');
  assert.equal(ledger.errorsEncountered[0].resolved, true);
  assert.equal(ledger.completedStages.has('tested'), true);

  ledger.recordScreenshot({
    id: 'shot-1',
    label: 'Desktop view',
    viewportLabel: 'desktop',
    width: 1440,
    height: 900,
    fullPage: false,
    url: '/api/agent/screenshots/shot-1?token=abc',
    entryOrUrl: 'index.html',
    timestamp: Date.now(),
    verdict: 'uninspected',
  });
  ledger.recordVisionInspection('shot-1', 'Clean contrast and grid alignment', [], 'pass');

  const snapshot = ledger.toContextSnapshot();
  assert.ok(snapshot.includes('Interactive grade form & GPA table'));
  assert.ok(snapshot.includes('Vision-Inspected: 1'));

  const report = ledger.buildVerifiedChangeReport();
  assert.equal(report.filesCreated.length, 2);
  assert.equal(report.filesModified.length, 0);
  assert.equal(report.errorsRecovered, 1);
  assert.equal(report.outstandingIssues.length, 0);
  assert.equal(report.screenshotsCount, 1);
  assert.equal(report.visionInspectionsCount, 1);
});

test('classifyExecutionError distinguishes dependency, missing binary, OS mismatch, and compile errors', () => {
  assert.equal(
    classifyExecutionError("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'express'").category,
    'missing_dependency'
  );
  assert.equal(
    classifyExecutionError("'sed' is not recognized as an internal or external command", 'sed -i').category,
    'invalid_command'
  );
  assert.equal(
    classifyExecutionError('src/app.ts(12,5): error TS2322: Type string is not assignable to number').category,
    'compilation_error'
  );
  assert.equal(
    classifyExecutionError('fatal error: GEMINI_API_KEY environment variable missing').category,
    'missing_env'
  );
});
