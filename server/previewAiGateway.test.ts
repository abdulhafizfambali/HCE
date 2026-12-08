import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAiPromptPayload, formatPreviewAiResponse } from './previewAiGateway';

test('extractAiPromptPayload accepts prompt, question, message, and history formats', () => {
  const qRes = extractAiPromptPayload({ question: 'What is Machine Learning?', subject: 'Computer Science' });
  assert.equal(qRes.ok, true);
  if (qRes.ok) {
    assert.equal(qRes.userPrompt, 'What is Machine Learning?');
    assert.match(qRes.systemInstruction, /Computer Science/);
    assert.equal(Array.isArray(qRes.contents), true);
  }

  const chatRes = extractAiPromptPayload({
    messages: [
      { role: 'user', content: 'Hi' },
      { role: 'assistant', content: 'Hello!' },
      { role: 'user', content: 'Help me solve 2x + 4 = 10' },
    ],
  });
  assert.equal(chatRes.ok, true);
  if (chatRes.ok && Array.isArray(chatRes.contents)) {
    assert.equal(chatRes.contents.length, 3);
    assert.equal(chatRes.userPrompt, 'Help me solve 2x + 4 = 10');
  }
});

test('extractAiPromptPayload rejects empty payloads with structured error', () => {
  const empty = extractAiPromptPayload({ prompt: '   ' });
  assert.equal(empty.ok, false);
  if (!empty.ok) {
    assert.match(empty.error, /non-empty prompt/i);
  }
});

test('formatPreviewAiResponse returns compatible fields for any frontend client', () => {
  const formatted = formatPreviewAiResponse('ML learns patterns from data.', 'Gemini 4 Hydrogen');
  assert.equal(formatted.ok, true);
  assert.equal(formatted.reply, 'ML learns patterns from data.');
  assert.equal(formatted.answer, 'ML learns patterns from data.');
  assert.equal(formatted.response, 'ML learns patterns from data.');
  assert.equal(formatted.text, 'ML learns patterns from data.');
  assert.equal(formatted.choices[0].message.content, 'ML learns patterns from data.');
});
