import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBuildModeCommand,
  resolveAgentSandboxSessionId,
  syncSandboxCommandChangesToProposals,
} from './buildModeEngine';
import type { StagedChangeInput } from './projectVerifier';

test('resolveAgentSandboxSessionId produces stable shared session per workspace in build mode', () => {
  const s1 = resolveAgentSandboxSessionId('sid-1', 'university-management-system', true);
  const s2 = resolveAgentSandboxSessionId('sid-1', 'university-management-system', true);
  const s3 = resolveAgentSandboxSessionId('sid-1', 'university-management-system', false);
  assert.equal(s1, s2);
  assert.equal(s1, 'sid-1:agent-build:university-management-system');
  assert.equal(s3, 'sid-1:agent-verify:university-management-system');
});

test('classifyBuildModeCommand runs npm/node/python autonomously in build mode while still guarding git push', () => {
  const nodeSyntax = classifyBuildModeCommand({
    buildMode: true,
    command: 'node -c university-management-system/server.js',
    requiresApprovalInReviewMode: true,
    reviewReason: 'Executes runtime scripts',
  });
  assert.equal(nodeSyntax.executeImmediately, true);

  const reviewSyntax = classifyBuildModeCommand({
    buildMode: false,
    command: 'node -c university-management-system/server.js',
    requiresApprovalInReviewMode: true,
    reviewReason: 'Executes runtime scripts',
  });
  assert.equal(reviewSyntax.executeImmediately, false);

  const gitPush = classifyBuildModeCommand({
    buildMode: true,
    command: 'git push origin main',
    requiresApprovalInReviewMode: true,
    reviewReason: 'Modifies remote',
  });
  assert.equal(gitPush.executeImmediately, false);
});

test('syncSandboxCommandChangesToProposals folds command-generated files cleanly and skips node_modules/.venv', () => {
  const baseMap = new Map<string, { content: string }>([
    ['package.json', { content: '{"name":"app"}' }],
  ]);
  const initialProposals: Array<
    StagedChangeInput & {
      id: string;
      rationale: string;
      originalContent: string;
      status: 'pending' | 'approved' | 'rejected';
    }
  > = [
    {
      id: 'p1',
      action: 'create',
      path: 'src/index.js',
      rationale: 'Create entry',
      originalContent: '',
      proposedContent: 'console.log(1);',
      status: 'pending',
    },
  ];
  const updated = syncSandboxCommandChangesToProposals({
    proposals: initialProposals,
    baseFilesMap: baseMap,
    updatedFiles: [
      { path: 'node_modules/express/index.js', content: 'ignored' },
      { path: '.venv/lib/site.py', content: 'ignored' },
      { path: 'package-lock.json', content: '{"lockfileVersion":3}' },
      { path: 'src/index.js', content: 'console.log(2);' },
    ],
    deletedPaths: [],
    createdFolders: ['dist'],
    buildMode: true,
    createProposalId: (i) => `sync-${i}`,
  });

  assert.equal(updated.some((p) => p.path.includes('node_modules')), false);
  assert.equal(updated.some((p) => p.path.includes('.venv')), false);
  assert.equal(updated.find((p) => p.path === 'src/index.js')?.proposedContent, 'console.log(2);');
  const lockProp = updated.find((p) => p.path === 'package-lock.json');
  assert.ok(lockProp);
  assert.equal(lockProp?.status, 'approved');
  assert.equal(updated.some((p) => p.action === 'create_folder' && p.path === 'dist'), true);
});

test('classifyBuildModeCommand and launchWorkspaceApplication return structured errors instead of throwing on shell pipe operators', async () => {
  const pipeDecision = classifyBuildModeCommand({
    buildMode: true,
    command: 'node --test | tail -n 20',
    requiresApprovalInReviewMode: true,
    reviewReason: 'Runs tests',
  });
  assert.equal(pipeDecision.executeImmediately, false);
  assert.match(pipeDecision.reason, /Unsupported shell operator/);

  const { launchWorkspaceApplication } = await import('./appLauncher');
  const launchRes = await launchWorkspaceApplication({
    ownerSid: 'sid-pipe-test',
    sandboxSessionId: 'pipe-launch-test',
    workspaceName: 'pipe-proj',
    filesMap: new Map([['server.js', 'console.log("hi");\n']]),
    folders: [],
    startCommand: 'node server.js | tee out.log',
  });
  assert.equal(launchRes.ok, false);
  assert.match(launchRes.error || '', /Unsupported shell operator/);
});
