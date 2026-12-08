import test from 'node:test';
import assert from 'node:assert/strict';
import type { GenerateContentResponse } from '@google/genai';
import {
  clearGeminiModelCooldowns,
  FREE_GEMINI_MODELS,
  generateWithModelFallback,
  parseGeminiError,
} from './geminiFailover';

test('parseGeminiError extracts 503 UNAVAILABLE JSON errors and marks them retryable', () => {
  const err = new Error(
    '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
  );
  const parsed = parseGeminiError(err);
  assert.equal(parsed.status, 503);
  assert.equal(parsed.apiStatus, 'UNAVAILABLE');
  assert.equal(parsed.message, 'This model is currently experiencing high demand.');
  assert.equal(parsed.retryable, true);
});

test('parseGeminiError extracts Google retryDelay and retry-in seconds into retryAfterMs', () => {
  const errText = new Error(
    '{"error":{"code":429,"message":"Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_input_token_count, limit: 250000.\\nPlease retry in 25.932096186s.","status":"RESOURCE_EXHAUSTED","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"26s"}]}}'
  );
  const parsed = parseGeminiError(errText);
  assert.equal(parsed.status, 429);
  assert.equal(parsed.retryable, true);
  assert.equal(parsed.retryAfterMs, 26000);

  const errPlain = new Error('Resource exhausted. Please retry in 12.4s.');
  assert.equal(parseGeminiError(errPlain).retryAfterMs, 12400);
});

test('parseGeminiError marks invalid API key errors as non-retryable', () => {
  const err = new Error(
    '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}'
  );
  const parsed = parseGeminiError(err);
  assert.equal(parsed.status, 400);
  assert.equal(parsed.retryable, false);
});

test('generateWithModelFallback switches automatically in priority order when primary model returns 503', async () => {
  clearGeminiModelCooldowns();
  const attempted: string[] = [];
  const fakeResponse = { text: 'Fixed the issue.' } as unknown as GenerateContentResponse;

  const result = await generateWithModelFallback({
    contents: [],
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'fast',
    backoffMs: 0,
    generateContent: async ({ model, config }) => {
      attempted.push(model);
      if (model === 'gemini-4-hydrogen') {
        assert.ok(config?.thinkingConfig);
        throw new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
        );
      }
      if (model === 'gemini-2.5-pro') {
        assert.equal(config?.thinkingConfig, undefined);
        throw new Error('{"error":{"code":429,"message":"Rate limit exceeded","status":"RESOURCE_EXHAUSTED"}}');
      }
      if (model === 'gemini-flash-latest') {
        assert.equal(config?.thinkingConfig, undefined);
        throw new Error('{"error":{"code":503,"message":"Busy","status":"UNAVAILABLE"}}');
      }
      return fakeResponse;
    },
  });

  assert.deepEqual(attempted, [
    'gemini-4-hydrogen',
    'gemini-2.5-pro',
    'gemini-flash-latest',
    'gemini-3.8-flash',
  ]);
  assert.equal(result.model.id, 'gemini-3.8-flash');
  assert.deepEqual(result.switchedFrom, [
    'gemini-4-hydrogen',
    'gemini-2.5-pro',
    'gemini-flash-latest',
  ]);
});

test('generateWithModelFallback omits thinkingConfig for Gemini 2.5 models', async () => {
  clearGeminiModelCooldowns();
  let sawConfigFor25: Record<string, unknown> | undefined;
  const fakeResponse = { text: 'OK' } as unknown as GenerateContentResponse;

  const result = await generateWithModelFallback({
    contents: [],
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'deep',
    backoffMs: 0,
    models: [
      FREE_GEMINI_MODELS[0],
      FREE_GEMINI_MODELS.find((m) => m.id === 'gemini-2.5-flash')!,
    ],
    generateContent: async ({ model, config }) => {
      if (model === 'gemini-4-hydrogen') {
        throw new Error('{"error":{"code":503,"message":"Busy","status":"UNAVAILABLE"}}');
      }
      sawConfigFor25 = config as Record<string, unknown>;
      return fakeResponse;
    },
  });

  assert.equal(result.model.id, 'gemini-2.5-flash');
  assert.equal(sawConfigFor25?.thinkingConfig, undefined);
});

test('FREE_GEMINI_MODELS ranks Gemini 4 Hydrogen default first followed by 2.5 Pro, Flash Latest, 3.8 Flash, and other free models', () => {
  const ids = FREE_GEMINI_MODELS.map((m) => m.id);
  assert.deepEqual(ids, [
    'gemini-4-hydrogen',
    'gemini-2.5-pro',
    'gemini-flash-latest',
    'gemini-3.8-flash',
    'gemini-3.1-pro-preview',
    'gemini-3-flash-preview',
    'gemini-2.5-flash',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash-lite',
  ]);
});

test('generateWithModelFallback retries same model without thinkingConfig if 400 rejects thinkingConfig', async () => {
  clearGeminiModelCooldowns();
  const seenThinking: Array<unknown> = [];
  const fakeResponse = { text: 'Recovered without thinkingConfig' } as unknown as GenerateContentResponse;

  const result = await generateWithModelFallback({
    contents: [],
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'deep',
    backoffMs: 0,
    models: [
      { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', supportsThinkingLevel: true },
    ],
    generateContent: async ({ config }) => {
      seenThinking.push(config?.thinkingConfig);
      if (config?.thinkingConfig) {
        throw new Error('{"error":{"code":400,"message":"thinkingLevel is not supported by this model","status":"INVALID_ARGUMENT"}}');
      }
      return fakeResponse;
    },
  });

  assert.equal(seenThinking.length, 2);
  assert.ok(seenThinking[0]);
  assert.equal(seenThinking[1], undefined);
  assert.equal(result.model.id, 'gemini-3.8-flash');
});

test('generateWithModelFallback waits out Google retryDelay duration on TPM 429 and recovers cleanly', async () => {
  clearGeminiModelCooldowns();
  const sleptMs: number[] = [];
  let calls = 0;
  const fakeResponse = { text: 'Resumed after quota window!' } as unknown as GenerateContentResponse;

  const result = await generateWithModelFallback({
    contents: [],
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'deep',
    backoffMs: 500,
    maxPasses: 3,
    useCooldownMemory: false,
    sleep: async (ms) => {
      sleptMs.push(ms);
    },
    models: [{ id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', supportsThinkingLevel: true }],
    generateContent: async () => {
      calls++;
      if (calls === 1) {
        throw new Error(
          '{"error":{"code":429,"message":"Limit 250000 exceeded. Please retry in 25.5s.","status":"RESOURCE_EXHAUSTED"}}'
        );
      }
      return fakeResponse;
    },
  });

  assert.equal(result.model.id, 'gemini-3.1-flash-lite');
  const totalSlept = sleptMs.reduce((a, b) => a + b, 0);
  assert.ok(totalSlept >= 25500, `Expected sleep >= 25500ms, got ${totalSlept}`);
});

test('generateWithModelFallback skips permanently unavailable 404 models and recovers from transient 429 burst', async () => {
  clearGeminiModelCooldowns();
  let passCalls = 0;
  const retryNotices: string[] = [];
  const fakeResponse = { text: 'Recovered!' } as unknown as GenerateContentResponse;

  const result = await generateWithModelFallback({
    contents: [],
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'deep',
    backoffMs: 10,
    maxPasses: 3,
    useCooldownMemory: false,
    sleep: async () => {},
    onRetryWait: (info) => retryNotices.push(info.message),
    models: [
      { id: 'retired-model', label: 'Retired', supportsThinkingLevel: false },
      { id: 'working-model', label: 'Working', supportsThinkingLevel: true },
    ],
    generateContent: async ({ model }) => {
      passCalls++;
      if (model === 'retired-model') {
        throw new Error(
          '{"error":{"code":404,"message":"This model models/retired-model is no longer available to new users.","status":"NOT_FOUND"}}'
        );
      }
      if (passCalls <= 2) {
        throw new Error('{"error":{"code":429,"message":"Rate limit exceeded","status":"RESOURCE_EXHAUSTED"}}');
      }
      return fakeResponse;
    },
  });

  assert.equal(result.model.id, 'working-model');
  assert.ok(retryNotices.length >= 1);
  // retired-model only called once (skipped on pass 2)
  assert.equal(passCalls, 3);
});

test('generateWithModelFallback migrates unsigned Gemini 2.5 functionCall turns for thinking models and recovers on 400 thought_signature', async () => {
  clearGeminiModelCooldowns();
  const fakeResponse = { text: 'Continued cleanly.' } as unknown as GenerateContentResponse;
  let seenFirstCallSig: string | undefined;

  const unsignedContents = [
    { role: 'user', parts: [{ text: 'Inspect files' }] },
    {
      role: 'model',
      parts: [{ functionCall: { id: 'c1', name: 'list_directory_tree', args: { path: '/' } } }],
    },
    {
      role: 'user',
      parts: [{ functionResponse: { id: 'c1', name: 'list_directory_tree', response: { entries: [] } } }],
    },
  ];

  // Case 1: Thinking-level model (Gemini 4 Hydrogen) receives migrated signature up front
  const res1 = await generateWithModelFallback({
    contents: unsignedContents,
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'deep',
    backoffMs: 0,
    models: [FREE_GEMINI_MODELS[0]],
    generateContent: async ({ contents }) => {
      const turns = contents as Array<{ parts?: Array<{ thoughtSignature?: string }> }>;
      seenFirstCallSig = turns[1]?.parts?.[0]?.thoughtSignature;
      return fakeResponse;
    },
  });
  assert.equal(res1.model.id, 'gemini-4-hydrogen');
  assert.equal(seenFirstCallSig, 'skip_thought_signature_validator');

  // Case 2: Non-thinking-flagged alias (e.g. gemini-flash-latest) throws 400 thought_signature and recovers
  let attempts = 0;
  const res2 = await generateWithModelFallback({
    contents: unsignedContents,
    systemInstruction: 'sys',
    tools: [],
    reasoning: 'fast',
    backoffMs: 0,
    models: [{ id: 'gemini-flash-latest', label: 'Gemini Flash Latest', supportsThinkingLevel: false }],
    generateContent: async ({ contents }) => {
      attempts++;
      const turns = contents as Array<{ parts?: Array<{ thoughtSignature?: string }> }>;
      if (!turns[1]?.parts?.[0]?.thoughtSignature) {
        throw new Error(
          '{"error":{"code":400,"message":"Function call is missing a thought_signature in functionCall parts.","status":"INVALID_ARGUMENT"}}'
        );
      }
      return fakeResponse;
    },
  });
  assert.equal(attempts, 2);
  assert.equal(res2.model.id, 'gemini-flash-latest');
});
