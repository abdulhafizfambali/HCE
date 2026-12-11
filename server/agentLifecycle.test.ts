import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { GoogleGenAI } from '@google/genai';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MilestoneProgressTracker,
  buildChangedFilesSummary,
  buildGroundedFallbackReply,
  buildPostToolSynthesisPrompt,
  computeLineDeltaStats,
  sanitizeModelProgressText,
} from './agentLifecycle.ts';
import { AgentTaskLedger } from './taskLedger.ts';
import { startServer } from '../server.ts';
import type { AgentExecutionEvent } from '../src/types/ide.ts';

test('MilestoneProgressTracker avoids per-file spam and emits meaningful phase milestones', () => {
  const tracker = new MilestoneProgressTracker();

  // Inspection events stay quiet in main timeline
  const insp = tracker.recordExecutionMilestone({
    category: 'inspection',
    status: 'success',
    title: 'Read package.json',
  });
  assert.equal(insp, null);

  // First file operation emits single implementation milestone referencing prior inspection
  const firstFile = tracker.recordExecutionMilestone({
    category: 'file',
    status: 'success',
    title: 'Create src/index.ts',
  });
  assert.ok(firstFile);
  assert.equal(firstFile?.phase, 'implementing');
  assert.match(firstFile?.message ?? '', /examining/i);

  // Subsequent file operations do NOT produce repetitive conversational messages
  const secondFile = tracker.recordExecutionMilestone({
    category: 'file',
    status: 'success',
    title: 'Create src/styles.css',
  });
  const thirdFile = tracker.recordExecutionMilestone({
    category: 'file',
    status: 'success',
    title: 'Modify src/App.tsx',
  });
  assert.equal(secondFile, null);
  assert.equal(thirdFile, null);

  // Verification failure & recovery emit diagnostic and recovery milestones
  const failUpdate = tracker.recordExecutionMilestone({
    category: 'test',
    status: 'error',
    title: 'Run tests',
    detail: 'TypeError in auth handler',
  });
  assert.equal(failUpdate?.phase, 'diagnosing');
  assert.match(failUpdate?.message ?? '', /TypeError in auth handler/);

  const recoverUpdate = tracker.recordExecutionMilestone({
    category: 'test',
    status: 'success',
    title: 'Run tests',
  });
  assert.equal(recoverUpdate?.phase, 'verifying');
  assert.match(recoverUpdate?.message ?? '', /resolved|passing/i);
});

test('sanitizeModelProgressText strips code blocks and compresses verbose prose cleanly', () => {
  const raw = '```css\n.a { color: red; }\n```\n\nI inspected the existing router and am updating the auth middleware.';
  const clean = sanitizeModelProgressText(raw);
  assert.equal(clean, 'I inspected the existing router and am updating the auth middleware.');
});

test('buildChangedFilesSummary computes accurate line deltas and skips command proposals', () => {
  const proposals = [
    {
      id: 'p1',
      action: 'create',
      path: 'styles.css',
      rationale: 'Add layout styles',
      originalContent: '',
      proposedContent: '.nav {\n  display: flex;\n}',
      status: 'pending' as const,
      formatterUsed: 'prettier:css',
    },
    {
      id: 'p2',
      action: 'edit',
      path: 'src/app.ts',
      rationale: 'Fix off-by-one bug',
      originalContent: 'const a = 1;\nconst b = 2;',
      proposedContent: 'const a = 1;\nconst b = 3;\nconst c = 4;',
      status: 'approved' as const,
    },
    {
      id: 'p3',
      action: 'command',
      path: '.',
      rationale: 'Run unit tests',
      originalContent: '',
      proposedContent: 'npm test',
      status: 'approved' as const,
    },
  ];

  const buildSummary = buildChangedFilesSummary(proposals, true);
  assert.equal(buildSummary.length, 2);
  assert.equal(buildSummary[0].status, 'applied');
  assert.equal(buildSummary[0].additions, 3);
  assert.equal(buildSummary[0].deletions, 0);
  assert.equal(buildSummary[0].formatterUsed, 'prettier:css');
  assert.deepEqual(computeLineDeltaStats(proposals[1].originalContent, proposals[1].proposedContent), {
    additions: 2,
    deletions: 1,
  });

  const normalSummary = buildChangedFilesSummary(proposals, false);
  assert.equal(normalSummary[0].status, 'pending');
  assert.equal(normalSummary[1].status, 'applied');
});

test('buildPostToolSynthesisPrompt and buildGroundedFallbackReply reflect real execution evidence', () => {
  const ledger = new AgentTaskLedger('Build an auth endpoint and test it');
  ledger.recordFileCreate('src/auth.ts', 'Auth route handler');
  ledger.recordError('runtime_error', 'Missing JWT secret fallback');
  ledger.recordTestRun('node --test', true, '2 passed, 0 failed');
  const report = ledger.buildVerifiedChangeReport();

  const events: AgentExecutionEvent[] = [
    {
      id: 'ev-1',
      timestamp: Date.now(),
      category: 'file',
      status: 'success',
      tool: 'write_file_content',
      title: 'Create src/auth.ts',
      path: 'src/auth.ts',
      additions: 42,
      deletions: 0,
    },
    {
      id: 'ev-2',
      timestamp: Date.now(),
      category: 'test',
      status: 'success',
      tool: 'run_automated_tests',
      title: 'Run tests: node --test',
      command: 'node --test',
      exitCode: 0,
      output: '2 passed, 0 failed',
    },
  ];

  const changedSummary = [
    {
      path: 'src/auth.ts',
      action: 'create' as const,
      purpose: 'Auth route handler',
      status: 'applied' as const,
      additions: 42,
      deletions: 0,
      proposalId: 'p1',
    },
  ];

  const promptText = buildPostToolSynthesisPrompt({
    prompt: 'Build an auth endpoint and test it',
    report,
    executionEvents: events,
    changedFilesSummary: changedSummary,
    hitMaxIterations: false,
  });

  assert.match(promptText, /src\/auth\.ts/);
  assert.match(promptText, /node --test/);
  assert.match(promptText, /Errors Diagnosed & Recovered: 1/);
  assert.match(promptText, /Do NOT invent tests/i);

  const fallback = buildGroundedFallbackReply({
    report,
    changedFilesSummary: changedSummary,
    executionEvents: events,
  });
  assert.match(fallback, /`src\/auth\.ts`/);
  assert.match(fallback, /1 passed/);
  assert.match(fallback, /resolved 1 error/);
});

test('POST /api/agent/chat executes Build Mode lifecycle, formats CSS/TS, recovers test error, and runs post-tool synthesis', async () => {
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-agent-lifecycle-'));
  let turnIndex = 0;
  let sawSynthesisWithoutTools = false;

  const mockAi = {
    models: {
      generateContent: async (params: { config?: { tools?: unknown } }) => {
        turnIndex++;
        if (turnIndex === 1) {
          return {
            text: 'I will inspect the workspace first.',
            functionCalls: [
              { id: 'c1', name: 'inspect_project_structure', args: {} },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    { text: 'I will inspect the workspace first.' },
                    { functionCall: { id: 'c1', name: 'inspect_project_structure', args: {} } },
                  ],
                },
              },
            ],
          };
        }
        if (turnIndex === 2) {
          return {
            text: 'Creating the navbar stylesheet and failing unit test.',
            functionCalls: [
              {
                id: 'c2',
                name: 'write_file_content',
                args: {
                  path: 'styles.css',
                  content: '.navbar { background: #333; color: white; padding: 1rem; display: flex; }',
                  rationale: 'Add navbar stylesheet',
                },
              },
              {
                id: 'c3',
                name: 'write_file_content',
                args: {
                  path: 'math.test.mjs',
                  content: 'import test from "node:test"; import assert from "node:assert/strict"; test("sum", () => { assert.equal(1 + 1, 3); });',
                  rationale: 'Add initial math test',
                },
              },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'c2',
                        name: 'write_file_content',
                        args: {
                          path: 'styles.css',
                          content: '.navbar { background: #333; color: white; padding: 1rem; display: flex; }',
                          rationale: 'Add navbar stylesheet',
                        },
                      },
                    },
                    {
                      functionCall: {
                        id: 'c3',
                        name: 'write_file_content',
                        args: {
                          path: 'math.test.mjs',
                          content: 'import test from "node:test"; import assert from "node:assert/strict"; test("sum", () => { assert.equal(1 + 1, 3); });',
                          rationale: 'Add initial math test',
                        },
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        if (turnIndex === 3) {
          return {
            text: '',
            functionCalls: [
              {
                id: 'c4',
                name: 'run_automated_tests',
                args: { test_command: 'node --test math.test.mjs' },
              },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'c4',
                        name: 'run_automated_tests',
                        args: { test_command: 'node --test math.test.mjs' },
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        if (turnIndex === 4) {
          return {
            text: 'Found an assertion mismatch in math.test.mjs and am fixing it.',
            functionCalls: [
              {
                id: 'c5',
                name: 'patch_file_content',
                args: {
                  path: 'math.test.mjs',
                  target_block: 'assert.equal(1 + 1, 3);',
                  replacement_block: 'assert.equal(1 + 1, 2);',
                  rationale: 'Fix expected sum value',
                },
              },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'c5',
                        name: 'patch_file_content',
                        args: {
                          path: 'math.test.mjs',
                          target_block: 'assert.equal(1 + 1, 3);',
                          replacement_block: 'assert.equal(1 + 1, 2);',
                          rationale: 'Fix expected sum value',
                        },
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        if (turnIndex === 5) {
          return {
            text: '',
            functionCalls: [
              {
                id: 'c6',
                name: 'run_automated_tests',
                args: { test_command: 'node --test math.test.mjs' },
              },
            ],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: {
                        id: 'c6',
                        name: 'run_automated_tests',
                        args: { test_command: 'node --test math.test.mjs' },
                      },
                    },
                  ],
                },
              },
            ],
          };
        }
        if (turnIndex >= 6 && Boolean(params.config?.tools)) {
          // Deliberately return empty text right after tool calls so post-tool synthesis MUST trigger!
          return {
            text: '',
            functionCalls: undefined,
            candidates: [{ content: { role: 'model', parts: [] } }],
          };
        }
        // Final automatic synthesis call with tools undefined
        if (!params.config?.tools) {
          sawSynthesisWithoutTools = true;
        }
        return {
          text: 'Created `styles.css` with multi-line navbar styling and verified `math.test.mjs` after fixing the assertion (`node --test math.test.mjs` passed).',
          functionCalls: undefined,
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    text: 'Created `styles.css` with multi-line navbar styling and verified `math.test.mjs` after fixing the assertion (`node --test math.test.mjs` passed).',
                  },
                ],
              },
            },
          ],
        };
      },
    },
  } as unknown as GoogleGenAI;

  const started = await startServer({
    port: 0,
    isProd: true,
    desktopMode: true,
    userDataDir,
    aiClientFactory: () => mockAi,
  });

  try {
    const baseUrl = `http://127.0.0.1:${started.port}`;
    const sessRes = await fetch(`${baseUrl}/api/auth/session`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const { token } = (await sessRes.json()) as { token: string };

    // 1. Build Mode streaming test
    const chatRes = await fetch(`${baseUrl}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        prompt: 'Create a navbar CSS file and verify a math test',
        mode: 'agent',
        buildMode: true,
        stream: true,
        workspace: { name: 'demo', folders: [], files: [] },
      }),
    });
    assert.equal(chatRes.status, 200);
    const ndjson = await chatRes.text();
    const events = ndjson
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);

    const progressEvs = events.filter((e) => e.type === 'progress');
    const execEvs = events.filter((e) => e.type === 'execution_event');
    const doneEv = events.find((e) => e.type === 'done') as Record<string, unknown>;
    assert.ok(progressEvs.length >= 2);
    assert.ok(execEvs.length >= 5);
    assert.ok(doneEv);
    assert.equal(sawSynthesisWithoutTools, true);
    assert.match(String(doneEv.reply), /styles\.css/);

    const proposals = doneEv.proposals as Array<{ path: string; proposedContent: string; status: string }>;
    const cssProp = proposals.find((p) => p.path === 'styles.css');
    assert.ok(cssProp);
    assert.equal(
      cssProp?.proposedContent,
      ['.navbar {', '  background: #333;', '  color: white;', '  padding: 1rem;', '  display: flex;', '}', ''].join('\n')
    );

    const changedSummary = doneEv.changedFilesSummary as Array<{ path: string; status: string; formatterUsed?: string }>;
    assert.ok(changedSummary.some((c) => c.path === 'styles.css' && c.status === 'applied' && c.formatterUsed === 'prettier:css'));

    const allExecEvents = doneEv.executionEvents as Array<{ category: string; status: string }>;
    assert.ok(allExecEvents.some((e) => e.category === 'test' && e.status === 'error'));
    assert.ok(allExecEvents.some((e) => e.category === 'test' && e.status === 'success'));

    // 2. Normal Mode (buildMode: false) keeps proposals pending for explicit review
    turnIndex = 1; // jumps straight to turn 2 (creates styles.css & math.test.mjs), then turn 6/7
    const normalRes = await fetch(`${baseUrl}/api/agent/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        prompt: 'Stage styles.css for review',
        mode: 'agent',
        buildMode: false,
        stream: false,
        workspace: { name: 'demo', folders: [], files: [] },
      }),
    });
    assert.equal(normalRes.status, 200);
    const normalJson = (await normalRes.json()) as {
      buildMode: boolean;
      proposals: Array<{ path: string; status: string }>;
      changedFilesSummary: Array<{ path: string; status: string }>;
    };
    assert.equal(normalJson.buildMode, false);
    assert.ok(normalJson.proposals.every((p) => p.status === 'pending'));
    assert.ok(normalJson.changedFilesSummary.every((c) => c.status === 'pending'));
  } finally {
    await started.shutdown();
    await fs.rm(userDataDir, { recursive: true, force: true });
  }
});
