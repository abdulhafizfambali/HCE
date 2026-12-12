import test from 'node:test';
import assert from 'node:assert/strict';
import { applyWorkspaceProposalsBatch } from './buildModeApply';
import type { AgentProposal } from '../types/ide';

test('applyWorkspaceProposalsBatch synchronously materializes folders and files for subsequent terminal runs', () => {
  const proposals: AgentProposal[] = [
    {
      id: 'p1',
      action: 'create_folder',
      path: 'university-management-system',
      isWorkspaceRoot: true,
      rationale: 'Root folder',
      originalContent: '',
      proposedContent: '',
      status: 'approved',
    },
    {
      id: 'p2',
      action: 'create',
      path: 'university-management-system/server.js',
      rationale: 'Create server',
      originalContent: '',
      proposedContent: 'console.log("ok");',
      status: 'approved',
    },
    {
      id: 'p3',
      action: 'edit',
      path: 'university-management-system/server.js',
      rationale: 'Update server',
      originalContent: 'console.log("ok");',
      proposedContent: 'console.log("updated");',
      status: 'approved',
    },
    {
      id: 'p4',
      action: 'create',
      path: 'university-management-system/src/routes.js',
      rationale: 'Create routes inside src',
      originalContent: '',
      proposedContent: 'export const ok = true;',
      status: 'approved',
    },
  ];

  const batch = applyWorkspaceProposalsBatch({
    currentFiles: {},
    currentFolders: [],
    currentWorkspaceName: '',
    suggestedWorkspaceName: 'university-management-system',
    proposals,
    detectLanguage: () => 'javascript',
    now: 12345,
  });

  assert.equal(batch.nextWorkspaceName, 'university-management-system');
  // Root alias prefix is stripped so files live cleanly at project root (no double-nesting)
  assert.deepEqual(batch.nextFolders, ['src']);
  assert.equal(batch.nextFiles['university-management-system/server.js'], undefined);
  assert.equal(batch.nextFiles['server.js']?.content, 'console.log("updated");');
  assert.equal(batch.nextFiles['src/routes.js']?.content, 'export const ok = true;');
  assert.equal(batch.filesToWriteToDisk.length, 2);
  assert.deepEqual(
    batch.filesToWriteToDisk.map((f) => f.path).sort(),
    ['server.js', 'src/routes.js']
  );
});
