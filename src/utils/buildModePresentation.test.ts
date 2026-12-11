import test from 'node:test';
import assert from 'node:assert/strict';
import {
  deriveChangedFilesSummary,
  findProposalForFileRef,
  getBuildModeActionableProposals,
  groupExecutionEvents,
} from './buildModePresentation.ts';
import type { AgentExecutionEvent, AgentProposal } from '../types/ide.ts';

test('getBuildModeActionableProposals strips routine file/command cards while keeping safety gates', () => {
  const proposals: AgentProposal[] = [
    {
      id: 'p1',
      action: 'create_folder',
      path: 'src',
      rationale: 'Create src folder',
      originalContent: '',
      proposedContent: '',
      status: 'approved',
    },
    {
      id: 'p2',
      action: 'create',
      path: 'src/index.ts',
      rationale: 'Create entry file',
      originalContent: '',
      proposedContent: 'console.log(1);\n',
      status: 'approved',
    },
    {
      id: 'p3',
      action: 'command',
      path: '.',
      command: 'npm test',
      rationale: 'Run tests',
      originalContent: '',
      proposedContent: 'npm test',
      status: 'approved',
    },
    {
      id: 'p4',
      action: 'command',
      path: '.',
      command: 'git push origin main',
      rationale: 'Push commits to remote',
      originalContent: '',
      proposedContent: 'git push origin main',
      status: 'pending',
    },
    {
      id: 'p5',
      action: 'firebase_setup',
      path: 'my-app',
      rationale: 'Agree to Firestore rules',
      originalContent: '',
      proposedContent: 'rules_version = "2";',
      status: 'pending',
    },
  ];

  const actionable = getBuildModeActionableProposals(proposals, false);
  assert.deepEqual(
    actionable.map((p) => p.id),
    ['p4', 'p5']
  );

  // With local folder open and unsaved pending file changes, pending files remain saveable
  const withPendingFile: AgentProposal[] = [
    ...proposals,
    {
      id: 'p6',
      action: 'edit',
      path: 'src/index.ts',
      rationale: 'Update entry',
      originalContent: 'console.log(1);',
      proposedContent: 'console.log(2);',
      status: 'pending',
    },
  ];
  const localActionable = getBuildModeActionableProposals(withPendingFile, true);
  assert.deepEqual(
    localActionable.map((p) => p.id),
    ['p4', 'p5', 'p6']
  );
});

test('groupExecutionEvents organizes execution details cleanly with status counts', () => {
  const events: AgentExecutionEvent[] = [
    {
      id: 'e1',
      timestamp: 1,
      category: 'inspection',
      status: 'success',
      tool: 'read_file',
      title: 'Read package.json',
      path: 'package.json',
    },
    {
      id: 'e2',
      timestamp: 2,
      category: 'file',
      status: 'success',
      tool: 'write_file_content',
      title: 'Create styles.css',
      path: 'styles.css',
      proposalId: 'p1',
      additions: 12,
      deletions: 0,
    },
    {
      id: 'e3',
      timestamp: 3,
      category: 'test',
      status: 'error',
      tool: 'run_automated_tests',
      title: 'Run tests: node --test',
      command: 'node --test',
      exitCode: 1,
      output: '1 failed',
    },
    {
      id: 'e4',
      timestamp: 4,
      category: 'diagnostic',
      status: 'error',
      tool: 'get_compiler_diagnostics',
      title: 'Diagnostics (1)',
      detail: 'SyntaxError on line 4',
    },
    {
      id: 'e5',
      timestamp: 5,
      category: 'test',
      status: 'success',
      tool: 'run_automated_tests',
      title: 'Run tests: node --test',
      command: 'node --test',
      exitCode: 0,
      output: 'All passed',
    },
  ];

  const groups = groupExecutionEvents(events);
  assert.equal(groups.length, 4);

  const filesGrp = groups.find((g) => g.id === 'files');
  assert.equal(filesGrp?.events.length, 1);
  assert.equal(filesGrp?.successCount, 1);

  const testsGrp = groups.find((g) => g.id === 'tests_builds');
  assert.equal(testsGrp?.events.length, 2);
  assert.equal(testsGrp?.errorCount, 1);
  assert.equal(testsGrp?.successCount, 1);
});

test('deriveChangedFilesSummary and findProposalForFileRef handle large multi-file updates and diff linking', () => {
  const proposals: AgentProposal[] = Array.from({ length: 10 }, (_, idx) => ({
    id: `prop-${idx}`,
    action: idx === 0 ? 'create' : 'edit',
    path: `src/module${idx}.ts`,
    rationale: `Update module ${idx}`,
    originalContent: idx === 0 ? '' : 'export const v = 1;\n',
    proposedContent: 'export const v = 2;\nexport const w = 3;\n',
    status: 'approved',
  }));

  const summary = deriveChangedFilesSummary({ buildMode: true, proposals });
  assert.equal(summary.length, 10);
  assert.equal(summary[0].status, 'applied');
  assert.equal(summary[0].additions, 3);
  assert.equal(summary[1].additions, 2);
  assert.equal(summary[1].deletions, 1);

  const matched = findProposalForFileRef(proposals, {
    proposalId: summary[4].proposalId,
    path: summary[4].path,
  });
  assert.equal(matched?.id, 'prop-4');
});
