import assert from 'node:assert/strict';
import test from 'node:test';
import type { Content } from '@google/genai';
import {
  compactAgentConversationContents,
  ensureThoughtSignaturesForCrossModelTurn,
  patchAllMissingFunctionCallSignatures,
} from './contextCompactor';

test('compactAgentConversationContents preserves prompt + recent turns and compacts older bulky tool payloads', () => {
  const hugeCode = Array.from({ length: 120 }, (_, i) => `export const line_${i} = ${i};`).join('\n');
  const hugeLog = 'FAIL error line\n'.repeat(80);

  const contents: Content[] = [
    { role: 'user', parts: [{ text: 'Original user prompt and workspace summary' }] },
    {
      role: 'model',
      parts: [
        { text: 'Thinking through module architecture...', thought: true },
        {
          thoughtSignature: 'sig-write-1',
          functionCall: {
            id: 'c1',
            name: 'write_file_content',
            args: { path: 'src/big.ts', content: hugeCode, rationale: 'Create big module' },
          },
        },
        {
          functionCall: {
            id: 'c2',
            name: 'list_directory_tree',
            args: { path: '/', max_depth: 3 },
          },
        },
      ],
    },
    {
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: 'c1',
            name: 'read_file_lines',
            response: { path: 'src/big.ts', content: hugeCode, output: hugeLog },
          },
        },
        { inlineData: { mimeType: 'image/png', data: 'AAAA'.repeat(200) } },
      ],
    },
    { role: 'model', parts: [{ text: 'Recent thought 1' }] },
    { role: 'user', parts: [{ text: 'Recent feedback 1' }] },
    { role: 'model', parts: [{ text: 'Recent thought 2' }] },
    { role: 'user', parts: [{ text: 'Recent feedback 2' }] },
  ];

  const compacted = compactAgentConversationContents(contents, 4);

  // First turn (original request) and last 4 turns stay verbatim
  assert.equal(compacted[0].parts?.[0]?.text, 'Original user prompt and workspace summary');
  assert.equal(compacted[compacted.length - 1].parts?.[0]?.text, 'Recent feedback 2');
  assert.equal(compacted[compacted.length - 4].parts?.[0]?.text, 'Recent thought 1');

  // Older thought part & thoughtSignature on compacted functionCall stay intact
  assert.equal(compacted[1].parts?.[0]?.thought, true);
  assert.equal(compacted[1].parts?.[1]?.thoughtSignature, 'sig-write-1');
  assert.equal(compacted[1].parts?.[2]?.functionCall?.name, 'list_directory_tree');

  // Older bulky write_file_content args are compacted
  const oldCallArgs = compacted[1].parts?.[1]?.functionCall?.args as Record<string, unknown>;
  assert.match(String(oldCallArgs.content), /\[staged 120 lines/);

  // Older bulky functionResponse and inlineData are compacted
  const oldResp = compacted[2].parts?.[0]?.functionResponse?.response as Record<string, unknown>;
  assert.ok(String(oldResp.content).length < hugeCode.length);
  assert.ok(String(oldResp.output).length < hugeLog.length);
  assert.equal(compacted[2].parts?.[1]?.inlineData, undefined);
  assert.match(String(compacted[2].parts?.[1]?.text), /omitted earlier image\/png/);
});

test('ensureThoughtSignaturesForCrossModelTurn stamps unsigned Gemini 2.5 turns without mutating signed turns', () => {
  const contents: Content[] = [
    { role: 'user', parts: [{ text: 'Build app' }] },
    {
      role: 'model',
      parts: [
        {
          thoughtSignature: 'real-sig-1',
          functionCall: { id: 'c1', name: 'list_directory_tree', args: { path: '/' } },
        },
        {
          functionCall: { id: 'c2', name: 'read_file_lines', args: { path: 'package.json' } },
        },
      ],
    },
    {
      role: 'model',
      parts: [
        {
          functionCall: { id: 'c3', name: 'list_directory_tree', args: { path: '/src' } },
        },
        {
          functionCall: { id: 'c4', name: 'read_file_lines', args: { path: 'src/App.tsx' } },
        },
      ],
    },
  ];

  const migrated = ensureThoughtSignaturesForCrossModelTurn(contents);
  // Signed turn remains completely unchanged (including parallel second call)
  assert.equal(migrated[1].parts?.[0]?.thoughtSignature, 'real-sig-1');
  assert.equal(migrated[1].parts?.[1]?.thoughtSignature, undefined);

  // Unsigned 2.5 turn gets skip_thought_signature_validator on its first functionCall
  assert.equal(migrated[2].parts?.[0]?.thoughtSignature, 'skip_thought_signature_validator');
  assert.equal(migrated[2].parts?.[1]?.thoughtSignature, undefined);

  // Full safety-net patcher fills every unsigned functionCall without overwriting real ones
  const fullPatched = patchAllMissingFunctionCallSignatures(migrated);
  assert.equal(fullPatched[1].parts?.[0]?.thoughtSignature, 'real-sig-1');
  assert.equal(fullPatched[1].parts?.[1]?.thoughtSignature, 'skip_thought_signature_validator');
  assert.equal(fullPatched[2].parts?.[1]?.thoughtSignature, 'skip_thought_signature_validator');
});
