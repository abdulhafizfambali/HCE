import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assessProjectCompleteness,
  detectProjectBuildIntent,
  formatToolLiveStatus,
  IterativePlanManager,
  requiresStructuredPlanningLoop,
} from './agentPlanning';

test('formatToolLiveStatus returns specific task descriptions with zero generic step labels', () => {
  const editStatus = formatToolLiveStatus('propose_edit_file', {
    path: 'index.html',
    rationale: 'Add responsive navigation bar and live chat feed layout.',
  });
  assert.match(editStatus, /^Editing index\.html — Add responsive navigation bar/);
  assert.equal(editStatus.includes('Autonomous step'), false);

  const createFolderStatus = formatToolLiveStatus('propose_create_folder', {
    folderPath: 'school-social-chat',
    isWorkspaceRoot: true,
  });
  assert.equal(createFolderStatus, 'Creating project workspace folder "school-social-chat"');

  const verifyStatus = formatToolLiveStatus('verify_workspace_project', {
    verifyCommand: 'node --test',
  });
  assert.equal(verifyStatus, 'Verifying project syntax & running "node --test"');
});

test('assessProjectCompleteness requires workspace folder and multi-folder depth for complex project builds', () => {
  const emptyStop = assessProjectCompleteness({
    prompt: 'Build a social school chat app with rooms and profiles',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: [],
    lastVerifyPassed: false,
    lastVerifyAfterFinalEdit: false,
    nudgesUsed: 0,
  });
  assert.equal(emptyStop.complete, false);
  assert.equal(emptyStop.isComplexProject, true);

  const shallowStop = assessProjectCompleteness({
    prompt: 'Create a school management system',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: [
      { action: 'create_folder', path: 'school-mgmt', isWorkspaceRoot: true },
      { action: 'create', path: 'index.html', proposedContent: '<html><body>Hello</body></html>' },
    ],
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(shallowStop.complete, false);
  assert.match(shallowStop.nudgeReason ?? '', /at least 6–10/);
});

test('assessProjectCompleteness requires post-edit verification and passes when enriched and verified', () => {
  const richContent = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join('\n');
  const richProposals = [
    { action: 'create_folder', path: 'campus-connect', isWorkspaceRoot: true },
    { action: 'create', path: 'src/index.ts', proposedContent: richContent },
    { action: 'create', path: 'src/chat/rooms.ts', proposedContent: richContent },
    { action: 'create', path: 'src/auth/users.ts', proposedContent: richContent },
    { action: 'create', path: 'server/app.ts', proposedContent: richContent },
    { action: 'create', path: 'web/index.html', proposedContent: richContent },
    { action: 'create', path: 'tests/rooms.test.ts', proposedContent: richContent },
  ];

  const unverified = assessProjectCompleteness({
    prompt: 'Build a social school chat app',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: richProposals,
    lastVerifyPassed: false,
    lastVerifyAfterFinalEdit: false,
    nudgesUsed: 0,
  });
  assert.equal(unverified.complete, false);
  assert.match(unverified.nudgeReason ?? '', /verify_workspace_project/);

  const verified = assessProjectCompleteness({
    prompt: 'Build a social school chat app',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: richProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(verified.complete, true);
});

test('detectProjectBuildIntent respects explicit single-file opt-out', () => {
  const intent = detectProjectBuildIntent('Create a single file calculator script with no folders');
  assert.equal(intent.isProjectBuild, true);
  assert.equal(intent.allowsFolders, false);
});

test('formatToolLiveStatus formats set_implementation_plan and assessProjectCompleteness checks readFilesCount on existing workspaces', () => {
  const planStatus = formatToolLiveStatus('set_implementation_plan', {
    architectureSummary: 'Modular chat rooms, auth middleware, and SQLite persistence',
    plannedFiles: ['server/index.ts', 'src/App.tsx', 'styles/main.css'],
  });
  assert.equal(
    planStatus,
    'Planned 3-file architecture — Modular chat rooms, auth middleware, and SQLite persistence'
  );

  const editedWithoutReading = assessProjectCompleteness({
    prompt: 'Fix the login bug and add dark mode to index.html',
    mode: 'agent',
    startedWithEmptyWorkspace: false,
    workspaceName: 'my-app',
    existingFilePaths: ['index.html', 'app.js'],
    readFilesCount: 0,
    proposedChanges: [
      { action: 'edit', path: 'index.html', proposedContent: '<html></html>' },
    ],
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(editedWithoutReading.complete, false);
  assert.match(editedWithoutReading.nudgeReason ?? '', /read_file/);

  const complaintWithoutReadingOrEditing = assessProjectCompleteness({
    prompt: 'You get Unexpected end of JSON input when clicking Ask AI, please fix it',
    mode: 'agent',
    startedWithEmptyWorkspace: false,
    workspaceName: 'ABC',
    existingFilePaths: ['src/index.html', 'src/app.js'],
    readFilesCount: 0,
    proposedChanges: [],
    lastVerifyPassed: false,
    lastVerifyAfterFinalEdit: false,
    nudgesUsed: 0,
  });
  assert.equal(complaintWithoutReadingOrEditing.complete, false);
  assert.match(complaintWithoutReadingOrEditing.nudgeReason ?? '', /read_file/);

  const bareHtmlStub = assessProjectCompleteness({
    prompt: 'Create a social media app for students and add AI chat feature for doing homework',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: [
      { action: 'create_folder', path: 'student-social', isWorkspaceRoot: true },
      {
        action: 'create',
        path: 'src/index.html',
        proposedContent: [
          '<!DOCTYPE html>',
          '<html><body>',
          '<h1>ABC Student Social</h1>',
          '<textarea id="q"></textarea>',
          '<button>Ask AI</button>',
          '</body></html>',
        ].join('\n'),
      },
      { action: 'create', path: 'src/a.ts', proposedContent: Array.from({ length: 15 }, (_, i) => `export const a${i}=${i};`).join('\n') },
      { action: 'create', path: 'src/b.ts', proposedContent: Array.from({ length: 15 }, (_, i) => `export const b${i}=${i};`).join('\n') },
      { action: 'create', path: 'src/c.ts', proposedContent: Array.from({ length: 15 }, (_, i) => `export const c${i}=${i};`).join('\n') },
      { action: 'create', path: 'src/d.ts', proposedContent: Array.from({ length: 15 }, (_, i) => `export const d${i}=${i};`).join('\n') },
      { action: 'create', path: 'tests/t.test.ts', proposedContent: Array.from({ length: 15 }, (_, i) => `export const t${i}=${i};`).join('\n') },
    ],
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(bareHtmlStub.complete, false);
  assert.match(bareHtmlStub.nudgeReason ?? '', /src\/index\.html/);

  const promptWritingRes = assessProjectCompleteness({
    prompt: 'Write a short reusable prompt for building a clean social media web app.',
    mode: 'agent',
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    proposedChanges: [],
    lastVerifyPassed: false,
    lastVerifyAfterFinalEdit: false,
    nudgesUsed: 0,
  });
  assert.equal(promptWritingRes.isProjectBuild, false);
  assert.equal(promptWritingRes.complete, true);
});

test('IterativePlanManager requires at least 5 sequential planning review passes before approving mutations', () => {
  const mgr = new IterativePlanManager();

  const p1 = mgr.recordInitialPlan({
    step: 0,
    architectureSummary: 'Express API + React client',
    plannedFiles: ['server/index.ts', 'src/App.tsx'],
    plannedTasks: ['Build Express API', 'Build React UI'],
  });
  assert.equal(p1.reviewPass, 1);
  assert.equal(mgr.canMutateWorkspace(true).allowed, false);

  // Trying to approve on pass 2 or 3 must be rejected; same-step reuse must not advance pass count
  const sameStep = mgr.recordPlanReview({
    step: 0,
    promptCoverageAudit: 'Same step retry',
    gapsFound: [],
    refinedPlanItems: ['Build Express API', 'Build React UI'],
    satisfied: true,
  });
  assert.equal(sameStep.sameStepBlocked, true);
  assert.equal(sameStep.reviewPass, 1);

  for (let s = 1; s <= 3; s++) {
    const r = mgr.recordPlanReview({
      step: s,
      promptCoverageAudit: `Prompt review pass ${s + 1}`,
      gapsFound: s === 2 ? ['Missing input validation'] : [],
      refinedPlanItems: ['Build Express API', 'Add input validation', 'Build React UI'],
      satisfied: true,
    });
    assert.equal(r.accepted, false);
    assert.equal(mgr.canMutateWorkspace(true).allowed, false);
  }

  // Pass 5 (step 4) with satisfied=true & zero gaps approves the plan!
  const p5 = mgr.recordPlanReview({
    step: 4,
    promptCoverageAudit: 'All requirements verified against prompt',
    gapsFound: [],
    refinedPlanItems: ['Build Express API', 'Add input validation', 'Build React UI'],
    satisfied: true,
  });
  assert.equal(p5.reviewPass, 5);
  assert.equal(p5.accepted, true);
  assert.equal(mgr.canMutateWorkspace(true).allowed, true);
});

test('IterativePlanManager enforces iterative verify/refine passes per planned item up to 5 loops and updates completeness', () => {
  const mgr = new IterativePlanManager();
  mgr.recordInitialPlan({ step: 0, plannedTasks: ['Task A', 'Task B'] });
  for (let s = 1; s <= 4; s++) {
    mgr.recordPlanReview({
      step: s,
      promptCoverageAudit: `Pass ${s + 1}`,
      gapsFound: [],
      refinedPlanItems: ['Task A', 'Task B'],
      satisfied: s === 4,
    });
  }

  // Cannot resolve Task A on pass 1 without independent verification pass
  const a1 = mgr.recordItemIteration({
    step: 5,
    itemId: 'item-1',
    itemLabel: 'Task A',
    actionSummary: 'Implemented Task A',
    verificationEvidence: 'Wrote file',
    issuesRemaining: [],
    resolved: true,
  });
  assert.equal(a1.ok, true);
  assert.equal(a1.resolved, false);
  assert.equal(a1.attempt, 1);

  const checklistMid = mgr.getChecklistItems();
  assert.ok(checklistMid[0].label.includes('Loop 1/5'));

  // Pass 2..5: unresolved while issues remain, then resolved cleanly with verification evidence
  const a2 = mgr.recordItemIteration({
    step: 6,
    itemId: 'item-1',
    itemLabel: 'Task A',
    actionSummary: 'Inspected edge cases & fixed error path',
    verificationEvidence: 'verify_workspace_project passed',
    issuesRemaining: [],
    resolved: true,
  });
  assert.equal(a2.resolved, true);
  assert.equal(a2.attempt, 2);

  // Simulate 5-attempt failure requiring replan on Task B
  for (let pass = 0; pass < 5; pass++) {
    const res = mgr.recordItemIteration({
      step: 10 + pass,
      itemId: 'item-2',
      itemLabel: 'Task B',
      actionSummary: `Attempt ${pass + 1}`,
      verificationEvidence: 'test log',
      issuesRemaining: ['Still failing assertion'],
      resolved: false,
    });
    assert.equal(res.resolved, false);
    assert.equal(res.needsReplan, pass === 4);
  }

  const incompleteCheck = assessProjectCompleteness({
    prompt: 'Build API and UI',
    mode: 'agent',
    startedWithEmptyWorkspace: false,
    workspaceName: 'app',
    existingFilePaths: ['src/index.ts'],
    readFilesCount: 1,
    enforcePlanningLoops: true,
    planReviewCount: mgr.planReviewCount,
    planSatisfied: mgr.planSatisfied,
    unfinishedPlanItems: mgr.getUnfinishedItems().map((it) => it.label),
    proposedChanges: [],
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(incompleteCheck.complete, false);
  assert.match(incompleteCheck.nudgeReason ?? '', /Task B/);
  assert.equal(requiresStructuredPlanningLoop('Add dark mode toggle'), true);
  assert.equal(requiresStructuredPlanningLoop('Write a reusable prompt for AI chat'), false);
});

test('Build Mode skips forced planning stalls and nudges if complex app only has shallow <55 line stubs', () => {
  const shallow30 = Array.from({ length: 28 }, (_, i) => `const x${i} = ${i};`).join('\n');
  const rich80 = Array.from({ length: 80 }, (_, i) => `export const mod${i} = ${i};`).join('\n');

  const baseProposals = [
    { action: 'create_folder', path: 'uni-mgmt', isWorkspaceRoot: true },
    { action: 'create', path: 'uni-mgmt/server.js', proposedContent: shallow30 },
    { action: 'create', path: 'uni-mgmt/models/Student.js', proposedContent: shallow30 },
    { action: 'create', path: 'uni-mgmt/models/Course.js', proposedContent: shallow30 },
    { action: 'create', path: 'uni-mgmt/routes/api.js', proposedContent: shallow30 },
    { action: 'create', path: 'uni-mgmt/public/index.html', proposedContent: shallow30 },
    { action: 'create', path: 'uni-mgmt/tests/sanity.js', proposedContent: shallow30 },
  ];

  const shallowBuildRes = assessProjectCompleteness({
    prompt: 'Create a university management system with courses and enrollments',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    enforcePlanningLoops: true,
    planReviewCount: 0,
    planSatisfied: false,
    unfinishedPlanItems: ['Step 1'],
    proposedChanges: baseProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(shallowBuildRes.complete, false);
  assert.match(shallowBuildRes.nudgeReason ?? '', /largest code\/UI file is only 28 lines/i);

  const richProposals = baseProposals.map((p, idx) =>
    idx === 1 ? { ...p, proposedContent: rich80 } : p
  );
  const completeBuildRes = assessProjectCompleteness({
    prompt: 'Create a university management system with courses and enrollments',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: true,
    workspaceName: '',
    existingFilePaths: [],
    enforcePlanningLoops: true,
    planReviewCount: 0,
    planSatisfied: false,
    unfinishedPlanItems: ['Step 1'],
    proposedChanges: richProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    nudgesUsed: 0,
  });
  assert.equal(completeBuildRes.complete, true);
});

test('assessProjectCompleteness enforces screenshot capture, inspection, and defect resolution when requireVisualInspection is active', () => {
  const uiProposals = [
    { action: 'create', path: 'index.html', proposedContent: '<!doctype html><html><body><h1>App</h1></body></html>' },
    { action: 'create', path: 'styles.css', proposedContent: 'body { margin: 0; }' },
  ];

  const missingShot = assessProjectCompleteness({
    prompt: 'Update UI styling',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: false,
    workspaceName: 'ui-app',
    existingFilePaths: ['index.html', 'styles.css'],
    readFilesCount: 2,
    proposedChanges: uiProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    requireVisualInspection: true,
    hasUiFiles: true,
    hasCapturedScreenshot: false,
    hasInspectedScreenshot: false,
    unresolvedVisualDefects: 0,
    nudgesUsed: 0,
  });
  assert.equal(missingShot.complete, false);
  assert.match(missingShot.nudgeReason ?? '', /capture_responsive_screenshots|launch_application/);

  const missingInspect = assessProjectCompleteness({
    prompt: 'Update UI styling',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: false,
    workspaceName: 'ui-app',
    existingFilePaths: ['index.html', 'styles.css'],
    readFilesCount: 2,
    proposedChanges: uiProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    requireVisualInspection: true,
    hasUiFiles: true,
    hasCapturedScreenshot: true,
    hasInspectedScreenshot: false,
    unresolvedVisualDefects: 0,
    nudgesUsed: 0,
  });
  assert.equal(missingInspect.complete, false);
  assert.match(missingInspect.nudgeReason ?? '', /inspect_screenshot/);

  const unresolvedDefects = assessProjectCompleteness({
    prompt: 'Update UI styling',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: false,
    workspaceName: 'ui-app',
    existingFilePaths: ['index.html', 'styles.css'],
    readFilesCount: 2,
    proposedChanges: uiProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    requireVisualInspection: true,
    hasUiFiles: true,
    hasCapturedScreenshot: true,
    hasInspectedScreenshot: true,
    unresolvedVisualDefects: 2,
    nudgesUsed: 0,
  });
  assert.equal(unresolvedDefects.complete, false);
  assert.match(unresolvedDefects.nudgeReason ?? '', /2 unresolved defect/);

  const passedAll = assessProjectCompleteness({
    prompt: 'Update UI styling',
    mode: 'agent',
    buildMode: true,
    startedWithEmptyWorkspace: false,
    workspaceName: 'ui-app',
    existingFilePaths: ['index.html', 'styles.css'],
    readFilesCount: 2,
    proposedChanges: uiProposals,
    lastVerifyPassed: true,
    lastVerifyAfterFinalEdit: true,
    requireVisualInspection: true,
    hasUiFiles: true,
    hasCapturedScreenshot: true,
    hasInspectedScreenshot: true,
    unresolvedVisualDefects: 0,
    nudgesUsed: 0,
  });
  assert.equal(passedAll.complete, true);
});


