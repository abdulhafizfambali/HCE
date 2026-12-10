import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACTIVE_HCE_TOOLS,
  ACTIVE_HCE_TOOL_DECLARATIONS,
  getToolDefinition,
} from './toolRegistry';
import { compactAgentConversationContents } from './contextCompactor';

test('ACTIVE_HCE_TOOLS exposes unique, well-formed declarations covering inspection, surgical edit, execution, and visual QA', () => {
  assert.ok(ACTIVE_HCE_TOOLS.length >= 30, 'expected full toolset in ACTIVE_HCE_TOOLS');
  assert.equal(ACTIVE_HCE_TOOLS.length, ACTIVE_HCE_TOOL_DECLARATIONS.length);

  const seen = new Set<string>();
  for (const tool of ACTIVE_HCE_TOOLS) {
    assert.ok(tool.name.length > 0);
    assert.ok(!seen.has(tool.name), `Duplicate tool name: ${tool.name}`);
    seen.add(tool.name);
    assert.equal(tool.declaration.name, tool.name);
    assert.ok((tool.declaration.description || '').trim().length > 10);
    assert.equal(getToolDefinition(tool.name), tool);
  }

  const requiredNames = [
    'inspect_project_structure',
    'search_symbols',
    'find_references',
    'read_file',
    'read_file_lines',
    'get_file_metadata',
    'edit_symbol',
    'edit_file_lines',
    'insert_code',
    'replace_text',
    'patch_file_content',
    'rename_symbol',
    'append_file_content',
    'write_file_content',
    'launch_application',
    'open_application_preview',
    'capture_viewport_screenshot',
    'capture_full_page_screenshot',
    'capture_responsive_screenshots',
    'inspect_screenshot',
    'compare_screenshots',
    'inspect_element',
    'update_task_ledger',
    'verify_workspace_project',
  ];

  for (const req of requiredNames) {
    assert.ok(seen.has(req), `Missing required tool: ${req}`);
  }
});

test('compactAgentConversationContents compacts large surgical edit args while preserving thoughtSignature and recent turns', () => {
  const bigCode = 'const x = 1;\n'.repeat(400);
  const contents = [
    { role: 'user' as const, parts: [{ text: 'initial user prompt' }] },
    {
      role: 'model' as const,
      parts: [
        {
          thoughtSignature: 'sig-abc-123',
          functionCall: {
            name: 'edit_symbol',
            args: {
              path: 'src/big.ts',
              symbol_name: 'renderDashboard',
              replacement_code: bigCode,
            },
          },
        } as unknown as Record<string, unknown>,
      ],
    },
    { role: 'user' as const, parts: [{ text: 'turn 2' }] },
    { role: 'model' as const, parts: [{ text: 'turn 3' }] },
    { role: 'user' as const, parts: [{ text: 'turn 4' }] },
    { role: 'model' as const, parts: [{ text: 'turn 5' }] },
    { role: 'user' as const, parts: [{ text: 'turn 6' }] },
    { role: 'model' as const, parts: [{ text: 'turn 7' }] },
    { role: 'user' as const, parts: [{ text: 'turn 8' }] },
    { role: 'model' as const, parts: [{ text: 'turn 9' }] },
    { role: 'user' as const, parts: [{ text: 'latest turn' }] },
  ];

  const compacted = compactAgentConversationContents(contents as never, 4);
  const compactedPart = compacted[1].parts?.[0] as unknown as {
    thoughtSignature?: string;
    functionCall?: { args?: Record<string, unknown> };
  };

  assert.equal(compactedPart.thoughtSignature, 'sig-abc-123');
  const replacementSummary = String(compactedPart.functionCall?.args?.replacement_code ?? '');
  assert.ok(replacementSummary.startsWith('[staged '), `Expected compacted arg summary, got: ${replacementSummary}`);
  assert.ok(replacementSummary.includes('src/big.ts'));
});

test('server codebase uses @google/genai and avoids deprecated SDK imports or legacy code editor references', () => {
  const serverDir = path.resolve(process.cwd(), 'server');
  const files = [
    path.resolve(process.cwd(), 'server.ts'),
    ...fs.readdirSync(serverDir).map((f) => path.join(serverDir, f)),
  ].filter((p) => p.endsWith('.ts') && !p.endsWith('.test.ts'));

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    assert.ok(
      !/from\s+['"]@google\/generative-ai['"]|require\s*\(\s*['"]@google\/generative-ai['"]\s*\)/.test(content),
      `Deprecated SDK import found in ${file}`
    );
    assert.ok(!/vs\s*code/i.test(content), `External code editor reference found in ${file}`);
  }
});
