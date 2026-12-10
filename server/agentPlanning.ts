export const REQUIRED_PLAN_REVIEW_LOOPS = 5;
export const MAX_ITEM_ITERATION_LOOPS = 5;
export const MIN_ITEM_VERIFICATION_PASSES = 2;

export interface CompletenessAssessmentInput {
  prompt: string;
  mode: 'agent' | 'ask';
  startedWithEmptyWorkspace: boolean;
  workspaceName: string;
  existingFilePaths: string[];
  readFilesCount?: number;
  hasPlan?: boolean;
  buildMode?: boolean;
  enforcePlanningLoops?: boolean;
  planReviewCount?: number;
  planSatisfied?: boolean;
  unfinishedPlanItems?: string[];
  proposedChanges: Array<{
    action: string;
    path: string;
    isWorkspaceRoot?: boolean;
    proposedContent?: string;
  }>;
  lastVerifyPassed: boolean;
  lastVerifyAfterFinalEdit: boolean;
  requireVisualInspection?: boolean;
  hasUiFiles?: boolean;
  hasCapturedScreenshot?: boolean;
  hasInspectedScreenshot?: boolean;
  unresolvedVisualDefects?: number;
  nudgesUsed: number;
  maxNudges?: number;
}

export interface CompletenessAssessmentResult {
  complete: boolean;
  isProjectBuild: boolean;
  isComplexProject: boolean;
  nudgeReason?: string;
}

export interface PlannedWorkItemState {
  id: string;
  label: string;
  attempts: number;
  maxAttempts: number;
  lastAttemptStep: number;
  resolved: boolean;
  issuesRemaining: string[];
  history: Array<{
    attempt: number;
    actionSummary: string;
    verificationEvidence: string;
    resolved: boolean;
  }>;
}

export class IterativePlanManager {
  readonly requiredReviewLoops = REQUIRED_PLAN_REVIEW_LOOPS;
  readonly maxItemLoops = MAX_ITEM_ITERATION_LOOPS;
  planReviewCount = 0;
  planSatisfied = false;
  lastReviewStep = -1;
  architectureSummary = '';
  plannedFiles: string[] = [];
  verificationStrategy = '';
  reviewAudits: Array<{ pass: number; audit: string; gapsFound: string[]; satisfied: boolean }> = [];
  items: PlannedWorkItemState[] = [];

  private normalizeLabelKey(label: string): string {
    return label.toLowerCase().replace(/\s+/g, ' ').trim();
  }

  private syncPlanItems(rawLabels: string[]) {
    const cleaned = rawLabels
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 10);
    if (cleaned.length === 0) return;

    const existingById = new Map(this.items.map((it) => [it.id, it]));
    const existingByLabel = new Map(
      this.items.map((it) => [this.normalizeLabelKey(it.label), it])
    );

    this.items = cleaned.map((label, idx) => {
      const id = `item-${idx + 1}`;
      const match =
        existingByLabel.get(this.normalizeLabelKey(label)) ?? existingById.get(id);
      if (match) {
        return { ...match, id, label };
      }
      return {
        id,
        label,
        attempts: 0,
        maxAttempts: this.maxItemLoops,
        lastAttemptStep: -1,
        resolved: false,
        issuesRemaining: [],
        history: [],
      };
    });
  }

  recordInitialPlan(input: {
    step: number;
    architectureSummary?: string;
    plannedFiles?: string[];
    plannedTasks?: string[];
    verificationStrategy?: string;
  }) {
    if (input.architectureSummary) {
      this.architectureSummary = input.architectureSummary.trim();
    }
    if (input.plannedFiles && input.plannedFiles.length > 0) {
      this.plannedFiles = input.plannedFiles.map((f) => f.trim()).filter(Boolean);
    }
    if (input.verificationStrategy) {
      this.verificationStrategy = input.verificationStrategy.trim();
    }
    if (input.plannedTasks && input.plannedTasks.length > 0) {
      this.syncPlanItems(input.plannedTasks);
    } else if (this.items.length === 0 && this.plannedFiles.length > 0) {
      this.syncPlanItems(
        this.plannedFiles.slice(0, 8).map((f) => `Implement & verify ${f}`)
      );
    }

    if (this.planReviewCount === 0 && input.step !== this.lastReviewStep) {
      this.planReviewCount = 1;
      this.lastReviewStep = input.step;
    }

    const remaining = Math.max(0, this.requiredReviewLoops - this.planReviewCount);
    return {
      reviewPass: this.planReviewCount,
      requiredPasses: this.requiredReviewLoops,
      remainingPasses: remaining,
      planSatisfied: this.planSatisfied,
      plannedItemsCount: this.items.length,
    };
  }

  recordPlanReview(input: {
    step: number;
    promptCoverageAudit: string;
    gapsFound: string[];
    refinedPlanItems: string[];
    satisfied: boolean;
  }) {
    const sameStepReuse = input.step === this.lastReviewStep && this.planReviewCount > 0;
    if (!sameStepReuse) {
      this.planReviewCount += 1;
      this.lastReviewStep = input.step;
    }

    if (input.refinedPlanItems.length > 0) {
      this.syncPlanItems(input.refinedPlanItems);
    }

    const gaps = input.gapsFound.map((g) => g.trim()).filter(Boolean);
    const hasAtLeastFiveLoops = this.planReviewCount >= this.requiredReviewLoops;
    const approved =
      hasAtLeastFiveLoops &&
      Boolean(input.satisfied) &&
      gaps.length === 0 &&
      this.items.length > 0;

    this.planSatisfied = approved;
    this.reviewAudits.push({
      pass: this.planReviewCount,
      audit: input.promptCoverageAudit.trim(),
      gapsFound: gaps,
      satisfied: approved,
    });

    const remaining = Math.max(0, this.requiredReviewLoops - this.planReviewCount);
    let message: string;
    if (sameStepReuse) {
      message = `Wait for the next reasoning turn before counting another plan review pass (${this.planReviewCount}/${this.requiredReviewLoops} completed).`;
    } else if (!hasAtLeastFiveLoops) {
      message = `Plan review pass ${this.planReviewCount}/${this.requiredReviewLoops} recorded. Critique the plan again against EVERY requirement in the user prompt (${remaining} more review pass${remaining === 1 ? '' : 'es'} required before execution).`;
    } else if (gaps.length > 0 || !input.satisfied) {
      message = `Plan review pass ${this.planReviewCount} still flagged gaps or satisfied=false. Refine the plan items and re-review until satisfied=true and gaps_found is empty.`;
    } else {
      message = `Plan approved after ${this.planReviewCount} review passes against the user prompt! Now tackle each planned item sequentially in an iterative loop (up to ${this.maxItemLoops} passes per item) using iterate_plan_item until convinced each item is completely resolved.`;
    }

    return {
      accepted: approved,
      sameStepBlocked: sameStepReuse,
      reviewPass: this.planReviewCount,
      requiredPasses: this.requiredReviewLoops,
      remainingPasses: remaining,
      plannedItems: this.items.map((it) => ({ id: it.id, label: it.label })),
      message,
    };
  }

  recordItemIteration(input: {
    step: number;
    itemId?: string;
    itemLabel?: string;
    actionSummary: string;
    verificationEvidence?: string;
    issuesRemaining?: string[];
    resolved: boolean;
  }) {
    if (!this.planSatisfied || this.planReviewCount < this.requiredReviewLoops) {
      return {
        ok: false,
        error: `Cannot tackle plan items before finishing ${this.requiredReviewLoops} planning review loops (${this.planReviewCount}/${this.requiredReviewLoops} completed).`,
      };
    }

    const cleanId = (input.itemId ?? '').trim();
    const cleanLabel = (input.itemLabel ?? '').trim();
    let target =
      (cleanId ? this.items.find((it) => it.id === cleanId) : undefined) ??
      (cleanLabel
        ? this.items.find(
            (it) => this.normalizeLabelKey(it.label) === this.normalizeLabelKey(cleanLabel)
          )
        : undefined) ??
      this.items.find((it) => !it.resolved);

    if (!target) {
      const nextIdx = this.items.length + 1;
      target = {
        id: cleanId || `item-${nextIdx}`,
        label: cleanLabel || `Planned Task ${nextIdx}`,
        attempts: 0,
        maxAttempts: this.maxItemLoops,
        lastAttemptStep: -1,
        resolved: false,
        issuesRemaining: [],
        history: [],
      };
      this.items.push(target);
    }

    const sameStepForItem = target.lastAttemptStep === input.step && target.attempts > 0;
    if (!sameStepForItem) {
      target.attempts += 1;
      target.lastAttemptStep = input.step;
    }

    const issues = (input.issuesRemaining ?? []).map((s) => s.trim()).filter(Boolean);
    const evidence = (input.verificationEvidence ?? '').trim();
    target.issuesRemaining = issues;
    target.history.push({
      attempt: target.attempts,
      actionSummary: input.actionSummary.trim(),
      verificationEvidence: evidence,
      resolved: false,
    });

    let resolvedNow = false;
    let guidance: string;

    if (sameStepForItem) {
      guidance = `Only 1 loop pass per reasoning turn counts for "${target.label}" (currently pass ${target.attempts}/${target.maxAttempts}). Run your next inspect/test/refine pass on the next turn.`;
    } else if (issues.length > 0) {
      resolvedNow = false;
      guidance =
        target.attempts >= target.maxAttempts
          ? `Pass ${target.attempts}/${target.maxAttempts} still has remaining issues on "${target.label}". Call replan_task to break down the failure and continue fixing.`
          : `Pass ${target.attempts}/${target.maxAttempts} for "${target.label}" logged with ${issues.length} remaining issue(s). Refine & re-verify in pass ${target.attempts + 1}/${target.maxAttempts}.`;
    } else if (!input.resolved) {
      resolvedNow = false;
      guidance = `Pass ${target.attempts}/${target.maxAttempts} completed for "${target.label}". Continue inspecting, testing, or refining in your next loop pass until completely convinced it is resolved.`;
    } else if (target.attempts < MIN_ITEM_VERIFICATION_PASSES || !evidence) {
      resolvedNow = false;
      guidance = `Cannot mark "${target.label}" resolved on pass ${target.attempts}/${target.maxAttempts} without an independent verification pass and concrete verification_evidence. Inspect/verify the code and run pass ${target.attempts + 1}/${target.maxAttempts}.`;
    } else {
      resolvedNow = true;
      guidance = `Item "${target.label}" verified & resolved after ${target.attempts}/${target.maxAttempts} loop pass(es). Proceed to the next unresolved plan item.`;
    }

    target.resolved = resolvedNow;
    if (target.history.length > 0) {
      target.history[target.history.length - 1].resolved = resolvedNow;
    }

    return {
      ok: true,
      itemId: target.id,
      itemLabel: target.label,
      attempt: target.attempts,
      maxAttempts: target.maxAttempts,
      resolved: target.resolved,
      needsReplan: !target.resolved && target.attempts >= target.maxAttempts,
      remainingUnresolvedCount: this.items.filter((it) => !it.resolved).length,
      message: guidance,
    };
  }

  canMutateWorkspace(enforceLoops: boolean): { allowed: boolean; reason?: string } {
    if (!enforceLoops) return { allowed: true };
    if (this.planReviewCount < this.requiredReviewLoops || !this.planSatisfied) {
      return {
        allowed: false,
        reason: `Planning phase incomplete (${this.planReviewCount}/${this.requiredReviewLoops} prompt review loops completed, satisfied=${this.planSatisfied}). Use review_implementation_plan in a loop until at least ${this.requiredReviewLoops} reviews against the user prompt pass with zero gaps before creating or modifying workspace files.`,
      };
    }
    return { allowed: true };
  }

  getUnfinishedItems(): PlannedWorkItemState[] {
    return this.items.filter((it) => !it.resolved);
  }

  getChecklistItems(): Array<{
    id: string;
    label: string;
    status: 'pending' | 'in_progress' | 'completed' | 'failed';
  }> {
    if (!this.planSatisfied && this.items.length === 0) {
      return [
        {
          id: 'plan-review',
          label: `Review plan against user prompt (${Math.min(this.planReviewCount, this.requiredReviewLoops)}/${this.requiredReviewLoops})`,
          status: 'in_progress',
        },
      ];
    }
    return this.items.map((it) => ({
      id: it.id,
      label:
        it.resolved
          ? `${it.label} (${it.attempts}/${it.maxAttempts} verified)`
          : it.attempts > 0
            ? `${it.label} (Loop ${it.attempts}/${it.maxAttempts})`
            : it.label,
      status: it.resolved
        ? 'completed'
        : it.attempts > 0
          ? it.attempts >= it.maxAttempts && it.issuesRemaining.length > 0
            ? 'failed'
            : 'in_progress'
          : 'pending',
    }));
  }
}

const SINGLE_FILE_EXEMPT_REGEX =
  /\b(single file|one file|just one file|no folders?|without folders?|without creating folders?|only edit|quick fix|small snippet|just explain)\b/i;

const BUILD_PROJECT_REGEX =
  /\b(build|create|develop|make|design|scaffold|implement|architect|generate|construct|set up|setup)\b/i;

const COMPLEX_DOMAIN_REGEX =
  /\b(social|chat|messaging|school|university|campus|management|system|platform|portal|dashboard|ecommerce|e-commerce|shop|store|marketplace|crm|erp|lms|saas|full[\s-]?stack|fullstack|backend|database|auth|authentication|multiplayer|forum|blog|booking|hospital|clinic|inventory|finance|banking|analytics|network|community|clone|website|web app|application)\b/i;

const AI_FEATURE_REGEX =
  /\b(ai|gemini|llm|chatbot|assistant|smart|summarize|summarizer|recommend|tutor|generate|transcription|speech)\b/i;

const STUB_MARKER_REGEX =
  /\b(todo:\s*implement|placeholder implementation|coming soon|stub implementation|replace with real implementation)\b/i;

const BUG_REPORT_REGEX =
  /\b(error|broken|fix|didn't work|doesn't work|failed|bug|not working|unexpected end|json|crash|issue)\b/i;

const PROMPT_WRITING_REQUEST_REGEX =
  /\b(write|give|create|craft|draft|generate|make|improve|design|suggest|provide|help me write)\b.{0,40}\bprompts?\b/i;

const EXPLICIT_FILE_ACTION_REGEX =
  /\b(in this workspace|create files?|create the project|build the app|edit |modify |refactor )\b/i;

export function detectProjectBuildIntent(prompt: string): {
  isProjectBuild: boolean;
  isComplexProject: boolean;
  wantsAiFeature: boolean;
  allowsFolders: boolean;
} {
  const lower = prompt.toLowerCase();
  const isPromptWritingOnly =
    PROMPT_WRITING_REQUEST_REGEX.test(lower) && !EXPLICIT_FILE_ACTION_REGEX.test(lower);
  const allowsFolders = !SINGLE_FILE_EXEMPT_REGEX.test(lower);
  const hasBuildVerb = !isPromptWritingOnly && BUILD_PROJECT_REGEX.test(lower);
  const isComplexProject = !isPromptWritingOnly && COMPLEX_DOMAIN_REGEX.test(lower);
  const wantsAiFeature = AI_FEATURE_REGEX.test(lower);
  const mentionsProject = /\b(project|app|system|site|website|platform|portal|tool|service|bot|api)\b/i.test(lower);
  const isProjectBuild = !isPromptWritingOnly && (hasBuildVerb || (isComplexProject && mentionsProject));
  return {
    isProjectBuild,
    isComplexProject,
    wantsAiFeature,
    allowsFolders,
  };
}

const ENGINEERING_ACTION_REGEX =
  /\b(add|fix|update|modify|edit|refactor|integrate|connect|configure|migrate|deploy|package|upgrade|rewrite|optimize|implement|build|create|develop|scaffold|test|debug|solve|setup|set up)\b/i;

export function requiresStructuredPlanningLoop(
  prompt: string,
  options?: { hasPlan?: boolean; mutatingAttempted?: boolean }
): boolean {
  if (options?.hasPlan || options?.mutatingAttempted) return true;
  const lower = prompt.toLowerCase();
  const isPromptWritingOnly =
    PROMPT_WRITING_REQUEST_REGEX.test(lower) && !EXPLICIT_FILE_ACTION_REGEX.test(lower);
  if (isPromptWritingOnly) return false;
  const build = detectProjectBuildIntent(prompt);
  if (build.isProjectBuild || build.isComplexProject) return true;
  if (BUG_REPORT_REGEX.test(lower)) return true;
  return ENGINEERING_ACTION_REGEX.test(lower);
}

function summarizeRationale(rationale?: unknown): string {
  if (typeof rationale !== 'string') return '';
  const cleaned = rationale.replace(/\s+/g, ' ').trim().replace(/[.]+$/, '');
  if (!cleaned) return '';
  return cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : cleaned;
}

export function formatToolLiveStatus(
  toolName: string,
  args: Record<string, unknown>
): string {
  const rationale = summarizeRationale(args.rationale);
  switch (toolName) {
    case 'set_implementation_plan': {
      const summary = summarizeRationale(args.architectureSummary);
      const count = Array.isArray(args.plannedFiles) ? args.plannedFiles.length : 0;
      if (summary) {
        return count > 0
          ? `Planned ${count}-file architecture — ${summary}`
          : `Implementation plan ready — ${summary}`;
      }
      return 'Planning architecture & reading requirements';
    }
    case 'review_implementation_plan': {
      const pass =
        typeof args.iteration === 'number' && Number.isFinite(args.iteration)
          ? Math.max(1, Math.round(args.iteration))
          : 1;
      const audit = summarizeRationale(args.prompt_coverage_audit);
      return audit
        ? `Reviewing plan against user prompt (Pass ${pass}/5) — ${audit}`
        : `Reviewing plan against user prompt (Pass ${pass}/5)`;
    }
    case 'iterate_plan_item': {
      const label =
        typeof args.item_label === 'string' && args.item_label.trim()
          ? args.item_label.trim()
          : typeof args.item_id === 'string' && args.item_id.trim()
            ? args.item_id.trim()
            : 'planned item';
      const attempt =
        typeof args.attempt_number === 'number' && Number.isFinite(args.attempt_number)
          ? Math.max(1, Math.min(5, Math.round(args.attempt_number)))
          : 1;
      const action = summarizeRationale(args.action_summary);
      return action
        ? `Tackling "${label}" (Loop ${attempt}/5) — ${action}`
        : `Tackling "${label}" (Loop ${attempt}/5)`;
    }
    case 'list_workspace_tree':
    case 'list_directory_tree': {
      const prefix =
        typeof args.directoryPrefix === 'string'
          ? args.directoryPrefix.trim()
          : typeof args.path === 'string'
            ? args.path.trim()
            : '';
      return prefix
        ? `Inspecting files inside ${prefix}`
        : 'Inspecting project directory tree';
    }
    case 'read_file':
    case 'read_file_lines':
    case 'read_file_range': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return `Reading ${p} to inspect existing code`;
    }
    case 'get_file_metadata': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return `Checking size & metadata for ${p}`;
    }
    case 'inspect_project_structure':
      return 'Inspecting project stacks, entry points, and directory layout';
    case 'search_workspace':
    case 'search_codebase':
    case 'search_files': {
      const q =
        typeof args.query === 'string'
          ? args.query.trim()
          : typeof args.regex_pattern === 'string'
            ? args.regex_pattern.trim()
            : '';
      return q ? `Searching codebase for "${q}"` : 'Searching project codebase';
    }
    case 'search_symbols': {
      const q = typeof args.query === 'string' ? args.query.trim() : '';
      return q ? `Searching symbols matching "${q}"` : 'Indexing functions, classes, and symbols';
    }
    case 'find_references': {
      const sym = typeof args.symbol === 'string' ? args.symbol.trim() : 'symbol';
      return `Finding references to "${sym}" across workspace`;
    }
    case 'propose_create_folder':
    case 'create_directory': {
      const folderPath =
        typeof args.folderPath === 'string'
          ? args.folderPath.trim()
          : typeof args.path === 'string'
            ? args.path.trim()
            : 'project';
      const isRoot = Boolean(args.isWorkspaceRoot);
      return isRoot
        ? `Creating project workspace folder "${folderPath}"`
        : `Creating folder ${folderPath}/`;
    }
    case 'propose_create_file':
    case 'create_file': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Creating ${p} — ${rationale}` : `Creating ${p}`;
    }
    case 'write_file_content': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Writing ${p} — ${rationale}` : `Writing ${p}`;
    }
    case 'propose_edit_file':
    case 'edit_file': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Editing ${p} — ${rationale}` : `Editing ${p}`;
    }
    case 'patch_file_content':
    case 'apply_patch':
    case 'replace_text': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Patching ${p} — ${rationale}` : `Updating targeted block in ${p}`;
    }
    case 'edit_file_lines': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      const s = typeof args.start_line === 'number' ? args.start_line : 1;
      const e = typeof args.end_line === 'number' ? args.end_line : s;
      return rationale
        ? `Surgically editing lines ${s}–${e} in ${p} — ${rationale}`
        : `Surgically editing lines ${s}–${e} in ${p}`;
    }
    case 'insert_code': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      const ln = typeof args.line_number === 'number' ? args.line_number : undefined;
      return ln ? `Inserting code near line ${ln} in ${p}` : `Inserting code into ${p}`;
    }
    case 'edit_symbol': {
      const sym = typeof args.symbol_name === 'string' ? args.symbol_name.trim() : 'symbol';
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return `Updating symbol "${sym}" in ${p}`;
    }
    case 'rename_symbol': {
      const oldN = typeof args.old_name === 'string' ? args.old_name.trim() : 'symbol';
      const newN = typeof args.new_name === 'string' ? args.new_name.trim() : 'newName';
      return `Renaming symbol "${oldN}" → "${newN}" across workspace`;
    }
    case 'append_file_content': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Appending code to ${p} — ${rationale}` : `Appending code to ${p}`;
    }
    case 'deploy_to_free_hosting': {
      const provider = typeof args.provider === 'string' ? args.provider : 'hosting';
      return `Configuring free hosting & live URL on ${provider}`;
    }
    case 'propose_delete_file':
    case 'delete_file':
    case 'delete_file_or_folder': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'file';
      return rationale ? `Preparing removal of ${p} — ${rationale}` : `Preparing removal of ${p}`;
    }
    case 'rename_file':
    case 'rename_file_or_folder': {
      const p = typeof args.path === 'string' ? args.path.trim() : 'item';
      const newName = typeof args.new_name === 'string' ? args.new_name.trim() : '';
      return newName ? `Preparing rename: ${p} → ${newName}` : `Preparing rename for ${p}`;
    }
    case 'propose_delete_bulk': {
      const scope = args.scope === 'folder' ? 'folder' : 'all';
      const folderPath = typeof args.folderPath === 'string' ? args.folderPath.trim() : '';
      return scope === 'all'
        ? 'Preparing workspace cleanup proposal'
        : `Preparing cleanup of ${folderPath || 'folder'}/`;
    }
    case 'propose_run_command':
    case 'run_shell_command': {
      const cmd = typeof args.command === 'string' ? args.command.trim() : 'command';
      return `Running sandbox command: ${cmd}`;
    }
    case 'verify_workspace_project': {
      const cmd = typeof args.verifyCommand === 'string' ? args.verifyCommand.trim() : '';
      return cmd
        ? `Verifying project syntax & running "${cmd}"`
        : 'Verifying project syntax, imports & build health';
    }
    case 'get_compiler_diagnostics':
      return 'Parsing compiler & build diagnostics for self-healing';
    case 'launch_application': {
      const cmd = typeof args.start_command === 'string' ? args.start_command.trim() : '';
      return cmd ? `Launching app (${cmd}) & checking HTTP readiness` : 'Launching workspace application for live inspection';
    }
    case 'open_application_preview':
      return 'Syncing live application preview & entry URL';
    case 'capture_ui_screenshot':
    case 'capture_screenshot':
    case 'capture_viewport_screenshot':
      return 'Capturing live browser viewport screenshot & DOM audit';
    case 'capture_full_page_screenshot':
      return 'Capturing full-page scrollable screenshot in Chromium';
    case 'capture_responsive_screenshots':
      return 'Capturing desktop, tablet, and mobile responsive screenshots';
    case 'inspect_screenshot':
      return 'Visually inspecting captured screenshot with multimodal analysis';
    case 'compare_screenshots':
      return 'Comparing before & after screenshots to verify visual fixes';
    case 'inspect_element': {
      const sel = typeof args.selector === 'string' ? args.selector.trim() : 'element';
      return `Inspecting computed styles & bounds for "${sel}"`;
    }
    case 'run_automated_tests': {
      const testCmd = typeof args.test_command === 'string' ? args.test_command.trim() : '';
      return testCmd ? `Running automated tests (${testCmd})` : 'Running automated workspace tests';
    }
    case 'search_package_registry': {
      const eco = typeof args.ecosystem === 'string' ? args.ecosystem.trim() : 'npm';
      const q = typeof args.query === 'string' ? args.query.trim() : 'package';
      return `Searching ${eco} registry for "${q}"`;
    }
    case 'update_execution_checklist':
      return 'Updating live execution checklist';
    case 'update_task_ledger':
      return 'Recording requirement & verification status in task ledger';
    case 'replan_task': {
      const nextPart = typeof args.next_part_to_execute === 'string' ? args.next_part_to_execute.trim() : '';
      return nextPart
        ? `Replanning next step — ${nextPart}`
        : 'Breaking task into smaller parts & replanning';
    }
    case 'propose_firebase_setup': {
      const proj = typeof args.project_id === 'string' ? args.project_id.trim() : 'firebase-project';
      return `Preparing Firebase rules & setup permission for "${proj}"`;
    }
    case 'build_deliverable_package': {
      const target = typeof args.target === 'string' ? args.target.trim() : 'package';
      return `Building ${target} deliverable archive`;
    }
    default:
      return `Working on ${toolName.replace(/_/g, ' ')}`;
  }
}

export function assessProjectCompleteness(
  input: CompletenessAssessmentInput
): CompletenessAssessmentResult {
  const maxNudges = input.maxNudges ?? 4;
  const intent = detectProjectBuildIntent(input.prompt);

  if (input.mode !== 'agent') {
    return {
      complete: true,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
    };
  }

  if (input.nudgesUsed >= maxNudges) {
    return {
      complete: true,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
    };
  }

  const fileChanges = input.proposedChanges.filter(
    (p) => p.action === 'create' || p.action === 'edit'
  );
  const folderChanges = input.proposedChanges.filter((p) => p.action === 'create_folder');
  const uniqueTargetPaths = new Set(fileChanges.map((p) => p.path.replace(/^\/+/, '')));
  const hasAnySubfolderFiles = Array.from(uniqueTargetPaths).some((p) => p.includes('/'));
  const hasWorkspaceRootProposal = folderChanges.some((f) => f.isWorkspaceRoot);

  // If the user is reporting a bug/error on an existing workspace, never finish without reading files first.
  if (
    !input.startedWithEmptyWorkspace &&
    input.existingFilePaths.length > 0 &&
    BUG_REPORT_REGEX.test(input.prompt) &&
    (input.readFilesCount ?? 1) === 0
  ) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason:
        'The user reported an error or broken behavior in this existing workspace. First call `list_workspace_tree` and `read_file` on the relevant HTML, JS, CSS, and server files to diagnose the exact root cause before answering or editing, then verify with `verify_workspace_project`.',
    };
  }

  // If the workspace already has files and the agent proposed changes without reading any files first, ensure it inspects existing code carefully.
  if (
    !input.startedWithEmptyWorkspace &&
    input.existingFilePaths.length > 0 &&
    fileChanges.length > 0 &&
    (input.readFilesCount ?? 1) === 0
  ) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason:
        'Before finalizing changes on an existing project, use `read_file` to inspect the existing target/entry files so all imports, APIs, and behaviors stay consistent, then re-verify with `verify_workspace_project`.',
    };
  }

  // If the user explicitly asked to build/create a project on an empty workspace, do not allow answering with text only.
  if (intent.isProjectBuild && input.startedWithEmptyWorkspace && fileChanges.length === 0) {
    return {
      complete: false,
      isProjectBuild: true,
      isComplexProject: intent.isComplexProject,
      nudgeReason:
        'You have not built the project yet. First call `set_implementation_plan` to map out every folder, module, and user requirement, then scaffold everything with `propose_create_folder` and `propose_create_file`, and verify with `verify_workspace_project`.',
    };
  }

  // Enforce workspace folder + multi-folder organization for new projects when user didn't opt out.
  if (
    intent.isProjectBuild &&
    input.startedWithEmptyWorkspace &&
    intent.allowsFolders &&
    !hasWorkspaceRootProposal &&
    !input.workspaceName.trim()
  ) {
    return {
      complete: false,
      isProjectBuild: true,
      isComplexProject: intent.isComplexProject,
      nudgeReason:
        'Because no workspace folder is open yet, call `propose_create_folder` with `isWorkspaceRoot: true` to establish a clean project workspace folder name, ensure subfolders are well organized, and run `verify_workspace_project`.',
    };
  }

  // Complex apps (social school chat, school management system, social media, etc.) need rich multi-file/multi-folder depth.
  if (
    intent.isProjectBuild &&
    intent.isComplexProject &&
    intent.allowsFolders &&
    input.startedWithEmptyWorkspace
  ) {
    const missing: string[] = [];
    if (uniqueTargetPaths.size < 6) {
      missing.push(
        `Only ${uniqueTargetPaths.size} file(s) have been created so far; a complete ${input.prompt.slice(0, 60)} requires a rich, multi-folder architecture (at least 6–10 well-crafted files covering UI/views, styling, backend/API or state management, domain data/models, utilities, tests, and README).`
      );
    }
    if (!hasAnySubfolderFiles && folderChanges.length < 2) {
      missing.push(
        'Organize the project into logical subfolders (for example `src/`, `server/`, `styles/`, `tests/`) rather than dumping everything at root.'
      );
    }
    const shallowOrStubFiles = fileChanges
      .filter((f) => {
        const content = f.proposedContent ?? '';
        const lowerPath = f.path.toLowerCase();
        if (lowerPath.endsWith('.json') || lowerPath.endsWith('.env.example') || lowerPath.endsWith('.gitignore')) {
          return false;
        }
        if (
          (lowerPath.endsWith('.html') || lowerPath.endsWith('.htm')) &&
          /<(?:!doctype|html|body)\b/i.test(content) &&
          content.split('\n').length < 35 &&
          !/<link\b[^>]+stylesheet/i.test(content) &&
          !/<script\b[^>]+src=/i.test(content)
        ) {
          return true;
        }
        return STUB_MARKER_REGEX.test(content) || content.split('\n').length < 12;
      })
      .map((f) => f.path);
    if (shallowOrStubFiles.length > 0) {
      missing.push(
        `Enrich these brief or placeholder files with real, production-grade logic and features: ${shallowOrStubFiles.slice(0, 5).join(', ')}.`
      );
    }

    if (input.buildMode && fileChanges.length > 0) {
      const codeLines = fileChanges
        .filter((f) => !/\.(json|env|gitignore|md|txt)$/i.test(f.path))
        .map((f) => (f.proposedContent ?? '').split('\n').length);
      const maxCodeLines = codeLines.length > 0 ? Math.max(...codeLines) : 0;
      if (maxCodeLines < 55) {
        missing.push(
          `Your largest code/UI file is only ${maxCodeLines} lines. Expand core backend routes, business logic, UI views, and styling into complete, production-grade modules (use \`append_file_content\` or \`edit_file_lines\` to build thorough implementations).`
        );
      }
    }

    if (missing.length > 0) {
      return {
        complete: false,
        isProjectBuild: true,
        isComplexProject: true,
        nudgeReason: `Continue building and enriching the project before finishing:\n- ${missing.join('\n- ')}\nUse \`propose_create_folder\`, \`write_file_content\`, \`edit_file_lines\`, or \`append_file_content\`, and finish with \`verify_workspace_project\` or \`run_shell_command\`.`,
      };
    }
  }

  // Enforce 5-pass planning review loop & item-by-item verification when active
  if (input.enforcePlanningLoops && !input.buildMode) {
    const reviewsDone = input.planReviewCount ?? 0;
    if (reviewsDone < REQUIRED_PLAN_REVIEW_LOOPS || !input.planSatisfied) {
      return {
        complete: false,
        isProjectBuild: intent.isProjectBuild,
        isComplexProject: intent.isComplexProject,
        nudgeReason: `Planning session incomplete (${reviewsDone}/${REQUIRED_PLAN_REVIEW_LOOPS} prompt-alignment review passes completed, satisfied=${Boolean(input.planSatisfied)}). Call \`review_implementation_plan\` sequentially to review and refine your plan against every part of the user prompt at least ${REQUIRED_PLAN_REVIEW_LOOPS} times until satisfied is true before finalizing.`,
      };
    }
    const unfinished = input.unfinishedPlanItems ?? [];
    if (unfinished.length > 0) {
      return {
        complete: false,
        isProjectBuild: intent.isProjectBuild,
        isComplexProject: intent.isComplexProject,
        nudgeReason: `These planned items are not yet verified and resolved in their 5-loop execution cycle: ${unfinished.slice(0, 5).join(', ')}. Tackle each remaining item iteratively using \`iterate_plan_item\` (inspect, test, refine, and verify) until completely convinced every item is resolved.`,
      };
    }
  }

  // Any run that created/edited code or config files must verify them AFTER the final edit.
  if (fileChanges.length > 0 && (!input.lastVerifyPassed || !input.lastVerifyAfterFinalEdit)) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason: !input.lastVerifyAfterFinalEdit
        ? 'You changed files without running `verify_workspace_project` afterward. Call `verify_workspace_project` (or `run_automated_tests` / `run_shell_command` in Build Mode) now and resolve any errors before giving your final summary.'
        : 'The latest verification run did not pass cleanly. Fix every reported error with `edit_file_lines`, `patch_file_content`, or `write_file_content`, then re-verify until it passes.',
    };
  }

  // Enforce real browser launch + screenshot capture + visual inspection for UI/web changes
  if (input.requireVisualInspection) {
    const changedUiFiles = fileChanges.some((f) => /\.(html|htm|css|jsx|tsx)$/i.test(f.path));
    if ((input.hasUiFiles || changedUiFiles) && fileChanges.length > 0) {
      if (!input.hasCapturedScreenshot) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason:
            'This workspace includes UI files. Before concluding, launch the running application with `launch_application` (if needed), capture desktop/mobile renders using `capture_responsive_screenshots` or `capture_viewport_screenshot`, and inspect them with `inspect_screenshot`.',
        };
      }
      if (!input.hasInspectedScreenshot) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason:
            'You captured a screenshot, now call `inspect_screenshot` on the captured shotId to verify visual layout, readability, responsiveness, and zero overlaps/overflows.',
        };
      }
      if ((input.unresolvedVisualDefects ?? 0) > 0) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason:
            `Visual inspection found ${input.unresolvedVisualDefects} unresolved defect(s). Fix the layout/CSS/markup issue, re-capture the screenshot, and confirm the improvement with \`compare_screenshots\` or \`inspect_screenshot\`.`,
        };
      }
    }
  }

  return {
    complete: true,
    isProjectBuild: intent.isProjectBuild,
    isComplexProject: intent.isComplexProject,
  };
}
