import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dequeuePrompt,
  enqueuePrompt,
  formatElapsedDuration,
  formatPromptQueueLabel,
  removeTerminalSession,
} from './agentAndTerminalHelpers';
import type { QueuedAgentPrompt } from '../types/ide';

test('removeTerminalSession closes panel when killing the last terminal instead of spawning a new one', () => {
  const result = removeTerminalSession(
    [{ id: 'term-1', name: 'bash 1' }],
    'term-1',
    'term-1'
  );
  assert.equal(result.shouldClosePanel, true);
  assert.equal(result.remaining.length, 0);
  assert.equal(result.nextActiveId, null);
});

test('removeTerminalSession switches active session when killing active among multiple terminals', () => {
  const result = removeTerminalSession(
    [
      { id: 'term-1', name: 'bash 1' },
      { id: 'term-2', name: 'bash 2' },
      { id: 'term-3', name: 'bash 3' },
    ],
    'term-3',
    'term-3'
  );
  assert.equal(result.shouldClosePanel, false);
  assert.equal(result.remaining.length, 2);
  assert.equal(result.nextActiveId, 'term-2');
});

test('formatPromptQueueLabel formats singular and plural queue counts', () => {
  assert.equal(formatPromptQueueLabel(0), '');
  assert.equal(formatPromptQueueLabel(1), '1 prompt queued');
  assert.equal(formatPromptQueueLabel(3), '3 prompts queued');
});

test('enqueuePrompt and dequeuePrompt preserve FIFO prompt order', () => {
  const p1: QueuedAgentPrompt = {
    id: 'q1',
    prompt: 'Build API',
    contextFiles: [],
    attachments: [],
    createdAt: 1,
  };
  const p2: QueuedAgentPrompt = {
    id: 'q2',
    prompt: 'Add tests',
    contextFiles: ['index.ts'],
    attachments: [],
    createdAt: 2,
  };

  let q = enqueuePrompt([], p1);
  q = enqueuePrompt(q, p2);
  assert.equal(q.length, 2);

  const first = dequeuePrompt(q);
  assert.equal(first.next?.id, 'q1');
  assert.equal(first.rest.length, 1);

  const second = dequeuePrompt(first.rest);
  assert.equal(second.next?.id, 'q2');
  assert.equal(second.rest.length, 0);
});

test('formatElapsedDuration formats elapsed time in minutes and seconds', () => {
  assert.equal(formatElapsedDuration(0), '0m 00s');
  assert.equal(formatElapsedDuration(9_400), '0m 09s');
  assert.equal(formatElapsedDuration(65_000), '1m 05s');
  assert.equal(formatElapsedDuration(754_000), '12m 34s');
});
