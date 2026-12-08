import type { QueuedAgentPrompt } from '../types/ide';

export interface TerminalSessionSummary {
  id: string;
  name: string;
}

export function removeTerminalSession(
  sessions: TerminalSessionSummary[],
  targetId: string,
  activeSessionId: string
): {
  remaining: TerminalSessionSummary[];
  nextActiveId: string | null;
  shouldClosePanel: boolean;
} {
  const remaining = sessions.filter((s) => s.id !== targetId);
  if (remaining.length === 0) {
    return {
      remaining: [],
      nextActiveId: null,
      shouldClosePanel: true,
    };
  }
  const nextActiveId =
    activeSessionId === targetId
      ? remaining[remaining.length - 1].id
      : activeSessionId;
  return {
    remaining,
    nextActiveId,
    shouldClosePanel: false,
  };
}

export function formatPromptQueueLabel(count: number): string {
  if (count <= 0) return '';
  return count === 1 ? '1 prompt queued' : `${count} prompts queued`;
}

export function enqueuePrompt(
  queue: QueuedAgentPrompt[],
  item: QueuedAgentPrompt
): QueuedAgentPrompt[] {
  return [...queue, item];
}

export function dequeuePrompt(
  queue: QueuedAgentPrompt[]
): { next: QueuedAgentPrompt | null; rest: QueuedAgentPrompt[] } {
  if (queue.length === 0) return { next: null, rest: [] };
  const [next, ...rest] = queue;
  return { next, rest };
}

export function formatElapsedDuration(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
}
