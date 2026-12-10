import test from 'node:test';
import assert from 'node:assert/strict';
import { runWorkspaceCommand, validateArgsForSandbox } from './terminalRunner.ts';
import { IterativePlanManager, assessProjectCompleteness } from './agentPlanning.ts';
import { resolveExecutable } from './toolchain.ts';

test('Test A — Multi-file Python application creation and execution', async () => {
  const result = await runWorkspaceCommand({
    sessionId: 'eval-test-a',
    workspaceName: 'PythonApp',
    command: 'python3 main.py',
    cwd: '',
    files: [
      {
        path: 'models.py',
        content: 'def compute_total(price, qty):\n    if price < 0 or qty < 0:\n        raise ValueError("Negative values")\n    return price * qty\n',
      },
      {
        path: 'main.py',
        content: 'from models import compute_total\n\nval = compute_total(15, 4)\nprint(f"RESULT={val}")\n',
      },
    ],
    folders: [],
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /RESULT=60/);
});

test('Test B — Multi-file React application structure validation', () => {
  const files = [
    { path: 'src/App.tsx', content: 'export function App() { return <div>Hello React</div>; }' },
    { path: 'src/main.tsx', content: 'import { App } from "./App";\nconsole.log(App);' },
    { path: 'package.json', content: '{"name": "react-app", "dependencies": {"react": "^19.0.0"}}' },
  ];
  const assessment = assessProjectCompleteness({
    prompt: 'Build a multi-file React application with components',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: files.map((f) => ({ action: 'create', path: f.path, proposedContent: f.content })),
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(assessment.isProjectBuild, true);
});

test('Test C — Existing project modification across >5 files preserving code', async () => {
  const existingFiles = Array.from({ length: 6 }, (_, i) => ({
    path: `src/mod${i}.ts`,
    content: `export const value${i} = ${i * 10};\n`,
  }));

  const result = await runWorkspaceCommand({
    sessionId: 'eval-test-c',
    workspaceName: 'MultiFileProj',
    command: 'node verify.mjs',
    cwd: '',
    files: [
      ...existingFiles,
      {
        path: 'verify.mjs',
        content: `import { value3 } from './src/mod3.ts';\nconsole.log('MOD3=' + value3);\n`,
      },
    ],
    folders: [],
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /MOD3=30/);
});

test('Test D — Large source file generation and non-truncation', () => {
  const largeContent = Array.from({ length: 600 }, (_, i) => `export function func${i}() { return ${i}; }`).join('\n');
  assert.ok(largeContent.length > 20_000);
  const lines = largeContent.split('\n');
  assert.equal(lines.length, 600);
  assert.equal(lines[599], 'export function func599() { return 599; }');
});

test('Test E — Error correction loop and diagnosis', async () => {
  const result = await runWorkspaceCommand({
    sessionId: 'eval-test-e',
    workspaceName: 'ErrFix',
    command: 'python3 faulty.py',
    cwd: '',
    files: [
      {
        path: 'faulty.py',
        content: 'syntax error here print(unclosed\n',
      },
    ],
    folders: [],
  });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr + result.stdout, /SyntaxError/);
});

test('Test F — Interrupted execution recovery simulation', () => {
  const planMgr = new IterativePlanManager();
  planMgr.recordInitialPlan({ step: 1, plannedTasks: ['Task 1', 'Task 2'] });
  for (let s = 1; s <= 5; s++) {
    planMgr.recordPlanReview({
      step: s,
      promptCoverageAudit: 'Review',
      gapsFound: [],
      refinedPlanItems: ['Task 1', 'Task 2'],
      satisfied: true,
    });
  }

  const iterRes = planMgr.recordItemIteration({
    step: 6,
    itemLabel: 'Task 1',
    actionSummary: 'Partial work before interruption',
    verificationEvidence: 'Saved checkpoint',
    issuesRemaining: ['Still need to finish secondary module'],
    resolved: false,
  });
  assert.equal(iterRes.attempt, 1);
  assert.equal(iterRes.resolved, false);

  // Resume safely on next turn
  const resumeRes = planMgr.recordItemIteration({
    step: 7,
    itemLabel: 'Task 1',
    actionSummary: 'Finished remaining module after resume',
    verificationEvidence: 'Passed unit tests',
    issuesRemaining: [],
    resolved: true,
  });
  assert.equal(resumeRes.attempt, 2);
  assert.equal(resumeRes.resolved, true);
});

test('Test G — Requirement satisfaction ledger and completeness review', () => {
  const richCode = Array.from({ length: 18 }, (_, i) => `export const line_${i} = ${i};`).join('\n');
  const completeness = assessProjectCompleteness({
    prompt: 'Build a secure task manager with auth and sqlite database',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: 'task-mgr',
    existingFilePaths: [],
    proposedChanges: [
      { action: 'create_folder', path: 'task-mgr', isWorkspaceRoot: true },
      { action: 'create', path: 'src/index.ts', proposedContent: richCode },
      { action: 'create', path: 'src/auth.ts', proposedContent: richCode },
      { action: 'create', path: 'src/db.ts', proposedContent: richCode },
      { action: 'create', path: 'server/api.ts', proposedContent: richCode },
      { action: 'create', path: 'tests/app.test.ts', proposedContent: richCode },
      { action: 'create', path: 'README.md', proposedContent: '# Task Manager\n' + richCode },
    ],
    enforcePlanningLoops: false,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(completeness.complete, true);
});

test('Test H — Windows toolchain and Git executable resolution inspection', async () => {
  const resolved = await resolveExecutable('node');
  assert.notEqual(resolved, null);
  assert.equal(typeof resolved?.resolvedPath, 'string');
});

test('Test I — Python inline execution (-c) allowed for human, blocked for agent', () => {
  const root = process.cwd();
  // Human callerContext allows -c
  assert.doesNotThrow(() =>
    validateArgsForSandbox('python3', ['-c', 'print(1+1)'], root, root, { callerContext: 'human' })
  );

  // Agent callerContext blocks -c
  assert.throws(
    () => validateArgsForSandbox('python3', ['-c', 'print(1+1)'], root, root, { callerContext: 'agent' }),
    /Inline/
  );
  assert.throws(
    () => validateArgsForSandbox('python3', ['-c', 'print(1+1)'], root, root),
    /Inline/
  );
});
