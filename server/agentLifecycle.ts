import type {
  AgentChangedFileSummary,
  AgentExecutionEvent,
  AgentProgressPhase,
  AgentProgressUpdate,
} from '../src/types/ide.ts';
import type { VerifiedChangeReport } from './taskLedger.ts';

export interface LifecycleProposalInput {
  id: string;
  action: string;
  path: string;
  newPath?: string;
  rationale: string;
  originalContent: string;
  proposedContent: string;
  status: 'pending' | 'approved' | 'rejected';
  formatterUsed?: string;
}

export function computeLineDeltaStats(
  originalContent: string,
  proposedContent: string
): { additions: number; deletions: number } {
  if (!originalContent && !proposedContent) return { additions: 0, deletions: 0 };
  if (!originalContent) {
    return { additions: proposedContent.split('\n').length, deletions: 0 };
  }
  if (!proposedContent) {
    return { additions: 0, deletions: originalContent.split('\n').length };
  }
  if (originalContent === proposedContent) {
    return { additions: 0, deletions: 0 };
  }

  const oldLines = originalContent.split('\n');
  const newLines = proposedContent.split('\n');
  // Fast bounded line count comparison for very large files
  if (oldLines.length * newLines.length > 250_000) {
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    let additions = 0;
    let deletions = 0;
    for (const l of newLines) if (!oldSet.has(l)) additions++;
    for (const l of oldLines) if (!newSet.has(l)) deletions++;
    return {
      additions: Math.max(additions, Math.max(0, newLines.length - oldLines.length)),
      deletions: Math.max(deletions, Math.max(0, oldLines.length - newLines.length)),
    };
  }

  // Trim common prefix/suffix before counting
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }
  const aSlice = oldLines.slice(prefix, oldLines.length - suffix);
  const bSlice = newLines.slice(prefix, newLines.length - suffix);

  const n = aSlice.length;
  const m = bSlice.length;
  const dp = new Uint32Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (aSlice[i - 1] === bSlice[j - 1]) {
        dp[i * width + j] = dp[(i - 1) * width + (j - 1)] + 1;
      } else {
        const up = dp[(i - 1) * width + j];
        const left = dp[i * width + (j - 1)];
        dp[i * width + j] = up >= left ? up : left;
      }
    }
  }
  const lcs = dp[n * width + m];
  return {
    deletions: Math.max(0, n - lcs),
    additions: Math.max(0, m - lcs),
  };
}

export function sanitizeModelProgressText(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  // Strip fenced code blocks and overly noisy tool-call markdown echoes
  const withoutCodeBlocks = trimmed.replace(/```[\s\S]*?```/g, '').trim();
  if (!withoutCodeBlocks) return '';
  const paragraphs = withoutCodeBlocks
    .split(/\n{2,}/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length >= 12 && !/^\{.*\}$/.test(p));
  if (paragraphs.length === 0) return '';
  const candidate = paragraphs[0];
  if (candidate.length <= 280) return candidate;
  const sentenceCut = candidate.slice(0, 275).lastIndexOf('. ');
  if (sentenceCut > 80) return candidate.slice(0, sentenceCut + 1);
  return `${candidate.slice(0, 272)}...`;
}

export class MilestoneProgressTracker {
  private seq = 0;
  private updates: AgentProgressUpdate[] = [];
  private lastPhase: AgentProgressPhase | null = null;
  private emittedKeys = new Set<string>();
  private sawInspection = false;
  private sawImplementation = false;
  private sawVerificationFailure = false;

  getUpdates(): AgentProgressUpdate[] {
    return [...this.updates];
  }

  recordModelProse(rawText: string, phaseHint?: AgentProgressPhase): AgentProgressUpdate | null {
    const clean = sanitizeModelProgressText(rawText);
    if (!clean) return null;
    const normalizedKey = clean.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (this.emittedKeys.has(normalizedKey)) return null;
    // Avoid emitting rapid back-to-back model chatter in the same non-diagnostic phase
    const phase = phaseHint ?? this.lastPhase ?? 'understanding';
    if (this.updates.length >= 8 && phase !== 'diagnosing' && phase !== 'verifying') {
      return null;
    }
    this.emittedKeys.add(normalizedKey);
    this.lastPhase = phase;
    const update: AgentProgressUpdate = {
      id: `prog-${++this.seq}`,
      timestamp: Date.now(),
      phase,
      message: clean,
    };
    this.updates.push(update);
    return update;
  }

  recordExecutionMilestone(params: {
    category: AgentExecutionEvent['category'];
    status: AgentExecutionEvent['status'];
    title: string;
    detail?: string;
    hasModelSpokenThisStep?: boolean;
  }): AgentProgressUpdate | null {
    if (params.category === 'inspection') {
      this.sawInspection = true;
      return null;
    }

    if (params.category === 'planning') {
      if (this.lastPhase === null && !params.hasModelSpokenThisStep) {
        return this.emitMilestone('planning', 'Prepared an implementation plan and started working through the tasks.');
      }
      return null;
    }

    if (params.category === 'file') {
      if (!this.sawImplementation) {
        this.sawImplementation = true;
        if (!params.hasModelSpokenThisStep) {
          const msg = this.sawInspection
            ? 'I have finished examining the existing project structure and am now implementing the changes.'
            : 'I am implementing the requested workspace files and structure.';
          return this.emitMilestone('implementing', msg);
        }
        this.lastPhase = 'implementing';
      }
      return null;
    }

    if (params.category === 'test' || params.category === 'build' || params.category === 'diagnostic') {
      if (params.status === 'error') {
        this.sawVerificationFailure = true;
        if (!params.hasModelSpokenThisStep) {
          const reason = params.detail ? `: ${params.detail.slice(0, 90)}` : '';
          return this.emitMilestone(
            'diagnosing',
            `Verification encountered an issue${reason}. I am diagnosing the error and preparing a fix.`,
            `error:${params.title}`
          );
        }
        this.lastPhase = 'diagnosing';
        return null;
      }

      if (params.status === 'success') {
        if (this.sawVerificationFailure) {
          this.sawVerificationFailure = false;
          if (!params.hasModelSpokenThisStep) {
            return this.emitMilestone(
              'verifying',
              'The fix resolved the issue and verification is now passing.',
              `recovered:${this.seq}`
            );
          }
        } else if (this.lastPhase !== 'testing' && !params.hasModelSpokenThisStep) {
          return this.emitMilestone(
            'testing',
            this.sawImplementation
              ? 'The initial implementation is complete. I am now testing and verifying the changes.'
              : 'Running project verification and automated checks.'
          );
        }
      }
    }

    return null;
  }

  private emitMilestone(
    phase: AgentProgressPhase,
    message: string,
    dedupeKey?: string
  ): AgentProgressUpdate | null {
    const key = dedupeKey ?? `phase:${phase}`;
    if (this.emittedKeys.has(key)) return null;
    if (this.lastPhase === phase && !dedupeKey) return null;
    this.emittedKeys.add(key);
    this.lastPhase = phase;
    const update: AgentProgressUpdate = {
      id: `prog-${++this.seq}`,
      timestamp: Date.now(),
      phase,
      message,
    };
    this.updates.push(update);
    return update;
  }
}

export function buildChangedFilesSummary(
  proposals: LifecycleProposalInput[],
  buildMode: boolean
): AgentChangedFileSummary[] {
  const summaries: AgentChangedFileSummary[] = [];
  for (const prop of proposals) {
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
    const { additions, deletions } =
      prop.action === 'create' || prop.action === 'edit' || prop.action === 'delete'
        ? computeLineDeltaStats(prop.originalContent, prop.proposedContent)
        : { additions: 0, deletions: 0 };

    const status: AgentChangedFileSummary['status'] =
      prop.status === 'rejected'
        ? 'rejected'
        : prop.status === 'approved' || buildMode
          ? 'applied'
          : 'pending';

    summaries.push({
      path: prop.path,
      newPath: prop.newPath,
      action: prop.action,
      purpose: prop.rationale || `${prop.action} ${prop.path}`,
      status,
      additions,
      deletions,
      proposalId: prop.id,
      formatterUsed: prop.formatterUsed,
    });
  }
  return summaries;
}

export function buildPostToolSynthesisPrompt(params: {
  prompt: string;
  report: VerifiedChangeReport;
  executionEvents: AgentExecutionEvent[];
  changedFilesSummary: AgentChangedFileSummary[];
  hitMaxIterations: boolean;
}): string {
  const { prompt, report, executionEvents, changedFilesSummary, hitMaxIterations } = params;

  const fileLines =
    changedFilesSummary.length > 0
      ? changedFilesSummary
          .slice(0, 30)
          .map(
            (f) =>
              `- [${f.action.toUpperCase()} / ${f.status}] ${f.path}${f.newPath ? ` -> ${f.newPath}` : ''} (+${f.additions}/-${f.deletions}) — ${f.purpose}`
          )
          .join('\n')
      : '- No workspace files were modified.';

  const commandAndTestEvents = executionEvents.filter(
    (e) => e.category === 'command' || e.category === 'test' || e.category === 'build'
  );
  const runLines =
    commandAndTestEvents.length > 0
      ? commandAndTestEvents
          .slice(-12)
          .map(
            (e) =>
              `- [${e.status.toUpperCase()}${typeof e.exitCode === 'number' ? ` exit=${e.exitCode}` : ''}] ${e.command || e.title}${e.output ? ` :: ${e.output.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`
          )
          .join('\n')
      : '- No terminal commands or test runs were executed.';

  const outstanding =
    report.outstandingIssues.length > 0
      ? `Outstanding Issues:\n${report.outstandingIssues.map((i) => `- ${i}`).join('\n')}`
      : 'Outstanding Issues: None.';

  return [
    hitMaxIterations
      ? 'The execution step limit was reached after running tools. Now write your final natural-language response to the user strictly reflecting what was completed and what remains.'
      : 'All tool operations have now finished. Write a clear, concise, professional final natural-language response to the user summarizing your completed work.',
    '',
    `Original User Request: ${prompt}`,
    '',
    'Verified File Changes:',
    fileLines,
    '',
    'Verified Commands / Builds / Tests:',
    runLines,
    '',
    `Errors Diagnosed & Recovered: ${report.errorsRecovered}`,
    `Screenshots Captured: ${report.screenshotsCount} (Vision Inspected: ${report.visionInspectionsCount})`,
    outstanding,
    '',
    'Rules for your final response:',
    '1. Ground every statement strictly in the verified results above. Do NOT invent tests, files, or passing checks that did not happen.',
    '2. Explain what changed, why, how it was verified (actual commands/tests and outcomes), any errors diagnosed/fixed, and any remaining limitations or unexecuted steps.',
    '3. Do NOT dump full file contents into your response; summarize cleanly in natural language.',
  ].join('\n');
}

export function buildGroundedFallbackReply(params: {
  report: VerifiedChangeReport;
  changedFilesSummary: AgentChangedFileSummary[];
  executionEvents: AgentExecutionEvent[];
}): string {
  const { report, changedFilesSummary, executionEvents } = params;
  const parts: string[] = [];

  const fileChanges = changedFilesSummary.filter(
    (f) => f.action === 'create' || f.action === 'edit' || f.action === 'delete' || f.action === 'rename'
  );
  if (fileChanges.length > 0) {
    parts.push(
      `Completed ${fileChanges.length} workspace file update${fileChanges.length === 1 ? '' : 's'}: ${fileChanges
        .slice(0, 8)
        .map((f) => `\`${f.path}\``)
        .join(', ')}${fileChanges.length > 8 ? ` (+${fileChanges.length - 8} more)` : ''}.`
    );
  } else {
    parts.push('Completed workspace inspection.');
  }

  const testAndBuildEvents = executionEvents.filter(
    (e) => e.category === 'test' || e.category === 'build' || e.category === 'command'
  );
  if (testAndBuildEvents.length > 0) {
    const passedCount = testAndBuildEvents.filter((e) => e.status === 'success').length;
    const failedCount = testAndBuildEvents.filter((e) => e.status === 'error').length;
    parts.push(
      `Executed ${testAndBuildEvents.length} command/verification step${testAndBuildEvents.length === 1 ? '' : 's'} (${passedCount} passed${failedCount > 0 ? `, ${failedCount} failed` : ''}).`
    );
  }

  if (report.errorsRecovered > 0) {
    parts.push(`Diagnosed and resolved ${report.errorsRecovered} error${report.errorsRecovered === 1 ? '' : 's'} during execution.`);
  }

  if (report.outstandingIssues.length > 0) {
    parts.push(`Remaining issue${report.outstandingIssues.length === 1 ? '' : 's'}: ${report.outstandingIssues.slice(0, 3).join('; ')}.`);
  }

  return parts.join(' ');
}
