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
  assert.deepEqual(batch.nextFolders, ['university-management-system']);
  assert.equal(
    batch.nextFiles['university-management-system/server.js']?.content,
    'console.log("updated");'
  );
  assert.equal(batch.filesToWriteToDisk.length, 1);
  assert.equal(batch.filesToWriteToDisk[0].content, 'console.log("updated");');
});
