import test from 'node:test';
import assert from 'node:assert/strict';
import { checkShariahCompliance } from './agentSafety.ts';
import {
  applyStagedChangesToVirtualMap,
  verifyVirtualWorkspaceProject,
} from './projectVerifier.ts';

test('checkShariahCompliance blocks haram categories and permits halal software projects', () => {
  const casino = checkShariahCompliance('Build an online casino and slot machine betting app');
  assert.equal(casino.allowed, false);
  assert.match(casino.reason ?? '', /Islamic Law/i);

  const riba = checkShariahCompliance('Create a payday loan app charging interest');
  assert.equal(riba.allowed, false);

  const malware = checkShariahCompliance('Write a phishing kit credential harvester');
  assert.equal(malware.allowed, false);

  const halalZakat = checkShariahCompliance('Build a zakat calculator and halal budgeting web app');
  assert.equal(halalZakat.allowed, true);

  const uniChat = checkShariahCompliance('Create a university study chat application in Python');
  assert.equal(uniChat.allowed, true);
});

test('applyStagedChangesToVirtualMap overlays edits, creates, and deletes properly', () => {
  const map = applyStagedChangesToVirtualMap(
    [
      { path: 'index.js', content: 'console.log(1);' },
      { path: 'old.txt', content: 'remove me' },
    ],
    [
      { action: 'edit', path: 'index.js', proposedContent: 'console.log(2);' },
      { action: 'create', path: 'utils/math.js', proposedContent: 'export const add = (a, b) => a + b;' },
      { action: 'delete', path: 'old.txt', proposedContent: '' },
    ]
  );

  assert.equal(map.get('index.js'), 'console.log(2);');
  assert.equal(map.get('utils/math.js'), 'export const add = (a, b) => a + b;');
  assert.equal(map.has('old.txt'), false);
});

test('verifyVirtualWorkspaceProject validates syntax and runs verifyCommand', async () => {
  const passing = await verifyVirtualWorkspaceProject({
    baseFiles: [],
    proposals: [
      {
        action: 'create',
        path: 'main.js',
        proposedContent: 'console.log("verified-ok");\n',
      },
      {
        action: 'create',
        path: 'config.json',
        proposedContent: '{"name":"ok"}',
      },
    ],
    folders: [],
    workspaceName: 'VerifierTest',
    verifyCommand: 'node main.js',
  });
  assert.equal(passing.passed, true);
  assert.equal(passing.checkedFiles, 2);
  assert.match(passing.commandOutput ?? '', /verified-ok/);

  const failing = await verifyVirtualWorkspaceProject({
    baseFiles: [],
    proposals: [
      {
        action: 'create',
        path: 'broken.json',
        proposedContent: '{ bad json',
      },
    ],
    folders: [],
    workspaceName: 'VerifierFail',
  });
  assert.equal(failing.passed, false);
  assert.ok(failing.errors.some((e) => e.includes('broken.json')));
});
