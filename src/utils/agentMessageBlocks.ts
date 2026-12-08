export type AgentMessageBlock =
  | { type: 'text'; content: string }
  | { type: 'code'; language: string; content: string };

/**
 * Splits an agent response into prose text segments and fenced ```lang blocks
 * (including ```prompt blocks) so each prompt/code block gets a dedicated copy button.
 */
export function parseAgentMessageBlocks(raw: string): AgentMessageBlock[] {
  if (!raw) return [];

  const blocks: AgentMessageBlock[] = [];
  const fenceRegex = /```([^\n`]*)\r?\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fenceRegex.exec(raw)) !== null) {
    if (match.index > lastIndex) {
      const before = raw.slice(lastIndex, match.index).replace(/^\n+|\n+$/g, '');
      if (before.trim()) {
        blocks.push({ type: 'text', content: before });
      }
    }

    const language = (match[1] ?? '').trim().toLowerCase();
    const codeContent = (match[2] ?? '').replace(/\n$/, '');
    blocks.push({
      type: 'code',
      language,
      content: codeContent,
    });

    lastIndex = fenceRegex.lastIndex;
  }

  if (lastIndex < raw.length) {
    const remaining = raw.slice(lastIndex).replace(/^\n+|\n+$/g, '');
    if (remaining.trim()) {
      blocks.push({ type: 'text', content: remaining });
    }
  }

  return blocks.length > 0 ? blocks : [{ type: 'text', content: raw }];
}

export function getFenceBlockLabel(language: string): string {
  const clean = language.trim().toLowerCase();
  if (!clean || clean === 'prompt' || clean === 'text' || clean === 'txt') {
    return clean === 'prompt' ? 'Prompt' : clean ? clean.toUpperCase() : 'Prompt / Snippet';
  }
  return clean;
}
