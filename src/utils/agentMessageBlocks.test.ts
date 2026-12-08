import test from 'node:test';
import assert from 'node:assert/strict';
import { getFenceBlockLabel, parseAgentMessageBlocks } from './agentMessageBlocks';

test('parseAgentMessageBlocks extracts fenced prompt and code blocks alongside prose', () => {
  const sample = [
    'Here is a ready-to-use prompt:',
    '',
    '```prompt',
    'Build a Student Social Media & AI Tutor app.',
    'Include tests and verification.',
    '```',
    '',
    'Let me know if you want changes.',
  ].join('\n');

  const blocks = parseAgentMessageBlocks(sample);
  assert.equal(blocks.length, 3);
  assert.deepEqual(blocks[0], {
    type: 'text',
    content: 'Here is a ready-to-use prompt:',
  });
  assert.deepEqual(blocks[1], {
    type: 'code',
    language: 'prompt',
    content: 'Build a Student Social Media & AI Tutor app.\nInclude tests and verification.',
  });
  assert.deepEqual(blocks[2], {
    type: 'text',
    content: 'Let me know if you want changes.',
  });
  assert.equal(getFenceBlockLabel(blocks[1].language), 'Prompt');
});

test('parseAgentMessageBlocks returns plain text block when no fences are present', () => {
  const blocks = parseAgentMessageBlocks('Plain assistant reply.');
  assert.deepEqual(blocks, [{ type: 'text', content: 'Plain assistant reply.' }]);
});
