import type {
  AgentChangedFileSummary,
  AgentExecutionEvent,
  AgentMessage,
  AgentProposal,
  ExecutionEventCategory,
} from '../types/ide';

export interface ExecutionEventGroup {
  id: string;
  label: string;
  categories: ExecutionEventCategory[];
  events: AgentExecutionEvent[];
  errorCount: number;
  successCount: number;
  pendingCount: number;
}

/**
 * In Build Mode, file creations, edits, deletes, renames, folders, and auto-executed commands
 * are applied autonomously and live in Changed Files Summary + Execution Details — NOT as
 * individual operation cards in the main conversation.
 *
 * Only proposals that genuinely still require explicit user action remain actionable cards:
 * - `firebase_setup` (explicit Firestore security rules confirmation)
 * - `pending` gated `command` proposals (e.g. `git push`, `git remote`)
 * - `pending` file changes when a local folder handle is active and awaiting disk save
 */
export function getBuildModeActionableProposals(
  proposals: AgentProposal[] | undefined,
  hasLocalFolder: boolean
): AgentProposal[] {
  if (!proposals || proposals.length === 0) return [];
  return proposals.filter((prop) => {
    if (prop.action === 'firebase_setup') return true;
    if (prop.action === 'command') return prop.status === 'pending';
    if (hasLocalFolder && prop.status === 'pending') return true;
    return false;
  });
}

function estimateDelta(originalContent: string, proposedContent: string): {
  additions: number;
  deletions: number;
} {
  if (!originalContent && !proposedContent) return { additions: 0, deletions: 0 };
  if (!originalContent) return { additions: proposedContent.split('\n').length, deletions: 0 };
  if (!proposedContent) return { additions: 0, deletions: originalContent.split('\n').length };
  if (originalContent === proposedContent) return { additions: 0, deletions: 0 };
  const oldLines = originalContent.split('\n');
  const newLines = proposedContent.split('\n');
  const oldSet = new Set(oldLines);
  const newSet = new Set(newLines);
  let additions = 0;
  let deletions = 0;
  for (const line of newLines) if (!oldSet.has(line)) additions++;
  for (const line of oldLines) if (!newSet.has(line)) deletions++;
  return {
    additions: Math.max(additions, Math.max(0, newLines.length - oldLines.length)),
    deletions: Math.max(deletions, Math.max(0, oldLines.length - newLines.length)),
  };
}

export function deriveChangedFilesSummary(
  msg: Pick<AgentMessage, 'changedFilesSummary' | 'proposals' | 'buildMode'>
): AgentChangedFileSummary[] {
  if (msg.changedFilesSummary && msg.changedFilesSummary.length > 0) {
    return msg.changedFilesSummary;
  }
  if (!msg.proposals || msg.proposals.length === 0) return [];

  const summary: AgentChangedFileSummary[] = [];
  for (const prop of msg.proposals) {
    if (
      prop.action !== 'create' &&
      prop.action !== 'edit' &&
      prop.action !== 'delete' &&
      prop.action !== 'rename' &&
      prop.action !== 'create_folder' &&
      prop.action !== 'delete_bulk'
    ) {
      continue;
    }
    const delta =
      prop.action === 'create' || prop.action === 'edit' || prop.action === 'delete'
        ? estimateDelta(prop.originalContent, prop.proposedContent)
        : { additions: 0, deletions: 0 };
    const status: AgentChangedFileSummary['status'] =
      prop.status === 'rejected'
        ? 'rejected'
        : prop.status === 'approved'
          ? 'applied'
          : 'pending';
    summary.push({
      path: prop.path,
      newPath: prop.newPath,
      action: prop.action,
      purpose: prop.rationale || `${prop.action} ${prop.path}`,
      status,
      additions: delta.additions,
      deletions: delta.deletions,
      proposalId: prop.id,
    });
  }
  return summary;
}

const GROUP_DEFINITIONS: Array<{
  id: string;
  label: string;
  categories: ExecutionEventCategory[];
}> = [
  {
    id: 'files',
    label: 'File Operations',
    categories: ['file'],
  },
  {
    id: 'tests_builds',
    label: 'Tests & Builds',
    categories: ['test', 'build'],
  },
  {
    id: 'commands',
    label: 'Terminal Commands',
    categories: ['command'],
  },
  {
    id: 'diagnostics',
    label: 'Compiler & Runtime Diagnostics',
    categories: ['diagnostic'],
  },
  {
    id: 'visual',
    label: 'Screenshots & Visual QA',
    categories: ['screenshot'],
  },
  {
    id: 'planning_inspection',
    label: 'Inspection & Planning',
    categories: ['inspection', 'planning'],
  },
];

export function groupExecutionEvents(events: AgentExecutionEvent[]): ExecutionEventGroup[] {
  const groups: ExecutionEventGroup[] = [];
  for (const def of GROUP_DEFINITIONS) {
    const matched = events.filter((ev) => def.categories.includes(ev.category));
    if (matched.length === 0) continue;
    groups.push({
      id: def.id,
      label: def.label,
      categories: def.categories,
      events: matched,
      errorCount: matched.filter((e) => e.status === 'error').length,
      successCount: matched.filter((e) => e.status === 'success').length,
      pendingCount: matched.filter((e) => e.status === 'pending_approval' || e.status === 'running').length,
    });
  }
  return groups;
}

export function findProposalForFileRef(
  proposals: AgentProposal[] | undefined,
  ref: { proposalId?: string; path?: string }
): AgentProposal | undefined {
  if (!proposals || proposals.length === 0) return undefined;
  if (ref.proposalId) {
    const byId = proposals.find((p) => p.id === ref.proposalId);
    if (byId && (byId.action === 'create' || byId.action === 'edit' || byId.action === 'delete')) {
      return byId;
    }
  }
  if (ref.path) {
    return [...proposals]
      .reverse()
      .find(
        (p) =>
          p.path === ref.path &&
          (p.action === 'create' || p.action === 'edit' || p.action === 'delete')
      );
  }
  return undefined;
}
