export type EngineeringStage =
  | 'understand'
  | 'inspect'
  | 'plan'
  | 'implement'
  | 'build'
  | 'test'
  | 'visual_inspect'
  | 'recover'
  | 'verify'
  | 'report';

export type CompletionStageFlag =
  | 'source_generated'
  | 'dependencies_installed'
  | 'compiled'
  | 'built'
  | 'launched'
  | 'tested'
  | 'visually_inspected';

export type ErrorCategory =
  | 'missing_dependency'
  | 'invalid_command'
  | 'wrong_cwd'
  | 'permission'
  | 'missing_env'
  | 'config_error'
  | 'compilation_error'
  | 'runtime_error'
  | 'network_failure'
  | 'os_incompatibility'
  | 'visual_defect';

export interface LedgerRequirementItem {
  id: string;
  label: string;
  status: 'pending' | 'in_progress' | 'completed' | 'blocked';
  evidence?: string;
}

export interface RecordedCommandRun {
  command: string;
  cwd: string;
  exitCode: number;
  summary: string;
  timestamp: number;
}

export interface RecordedTestRun {
  command: string;
  passed: boolean;
  outputSummary: string;
  timestamp: number;
}

export interface RecordedErrorEvent {
  id: string;
  category: ErrorCategory;
  message: string;
  resolved: boolean;
  resolution?: string;
  timestamp: number;
}

export interface RecordedScreenshotEntry {
  id: string;
  label: string;
  viewportLabel: string;
  width: number;
  height: number;
  fullPage: boolean;
  url: string;
  entryOrUrl: string;
  timestamp: number;
  previousShotId?: string;
  inspectionSummary?: string;
  defects?: string[];
  verdict?: 'pass' | 'needs_fix' | 'uninspected';
  domAudit?: {
    hasHorizontalOverflow: boolean;
    consoleErrorsCount: number;
    pageErrorsCount: number;
    failedRequestsCount: number;
    brokenImagesCount: number;
    overlappingCount: number;
  };
}

export interface VerifiedChangeReport {
  originalRequest: string;
  currentStage: EngineeringStage;
  completedStages: CompletionStageFlag[];
  requirements: LedgerRequirementItem[];
  filesCreated: Array<{ path: string; purpose: string }>;
  filesModified: Array<{ path: string; change: string }>;
  filesDeleted: Array<{ path: string; reason: string }>;
  foldersCreated: string[];
  commandsExecuted: RecordedCommandRun[];
  testsPerformed: RecordedTestRun[];
  screenshotsCount: number;
  visionInspectionsCount: number;
  errorsRecovered: number;
  outstandingIssues: string[];
}

export function classifyExecutionError(output: string, command = ''): {
  category: ErrorCategory;
  recoveryHint: string;
} {
  const lower = `${command}\n${output}`.toLowerCase();
  if (/cannot find module|module_not_found|modulenotfounderror|no module named|err_module_not_found|could not resolve/.test(lower)) {
    return {
      category: 'missing_dependency',
      recoveryHint: 'Install missing package or fix relative import path / file extension.',
    };
  }
  if (/not recognized as an internal or external command|command not found|enoent.*spawn/.test(lower)) {
    return {
      category: 'invalid_command',
      recoveryHint: 'Verify executable availability or switch to a cross-platform Node.js / Python alternative.',
    };
  }
  if (/no such file or directory|chdir|working directory/.test(lower)) {
    return {
      category: 'wrong_cwd',
      recoveryHint: 'Check target file path and working_directory via list_directory_tree.',
    };
  }
  if (/eacces|eperm|permission denied/.test(lower)) {
    return {
      category: 'permission',
      recoveryHint: 'Ensure operation stays strictly within permitted workspace paths and sandbox permissions.',
    };
  }
  if (/api_key|gemini_api_key|missing.*env|environment variable/.test(lower)) {
    return {
      category: 'missing_env',
      recoveryHint: 'Read process.env safely on the server and provide .env.example configuration.',
    };
  }
  if (/tsconfig|vite\.config|package\.json|json\.parse|syntaxerror.*json/.test(lower)) {
    return {
      category: 'config_error',
      recoveryHint: 'Inspect and fix malformed project configuration file.',
    };
  }
  if (/ts\d{4}|syntaxerror|typeerror.*compile|unexpected token|indentationerror|compilation failed|javac|error:/.test(lower)) {
    return {
      category: 'compilation_error',
      recoveryHint: 'Run get_compiler_diagnostics and read the failing lines before making a surgical edit.',
    };
  }
  if (/econnrefused|enotfound|etimedout|fetch failed|network/.test(lower)) {
    return {
      category: 'network_failure',
      recoveryHint: 'Confirm server started on expected host/port or guard network calls cleanly.',
    };
  }
  if (/win32|posix|sed:|grep:|rm -rf|powershell/.test(lower)) {
    return {
      category: 'os_incompatibility',
      recoveryHint: 'Use cross-platform Node.js/Python file scripts instead of OS-specific shell utilities.',
    };
  }
  return {
    category: 'runtime_error',
    recoveryHint: 'Inspect failing stack trace and source file with read_file_lines, fix logic, and re-test.',
  };
}

export class AgentTaskLedger {
  readonly originalRequest: string;
  currentStage: EngineeringStage = 'understand';
  readonly completedStages = new Set<CompletionStageFlag>();
  readonly requirements: LedgerRequirementItem[] = [];
  readonly filesRead = new Set<string>();
  readonly filesCreated = new Map<string, string>();
  readonly filesModified = new Map<string, string>();
  readonly filesDeleted = new Map<string, string>();
  readonly foldersCreated = new Set<string>();
  readonly commandsExecuted: RecordedCommandRun[] = [];
  readonly testsPerformed: RecordedTestRun[] = [];
  readonly errorsEncountered: RecordedErrorEvent[] = [];
  readonly screenshots: RecordedScreenshotEntry[] = [];
  private errorSeq = 0;

  constructor(originalRequest: string) {
    this.originalRequest = originalRequest.trim();
  }

  setStage(stage: EngineeringStage): void {
    this.currentStage = stage;
  }

  markCompletionFlag(flag: CompletionStageFlag): void {
    this.completedStages.add(flag);
  }

  upsertRequirements(items: LedgerRequirementItem[]): void {
    for (const item of items.slice(0, 15)) {
      const id = (item.id || '').trim() || `req-${this.requirements.length + 1}`;
      const existingIdx = this.requirements.findIndex(
        (r) => r.id === id || r.label.toLowerCase() === item.label.trim().toLowerCase()
      );
      const cleanItem: LedgerRequirementItem = {
        id,
        label: item.label.trim(),
        status: item.status,
        evidence: item.evidence?.trim() || undefined,
      };
      if (existingIdx !== -1) {
        this.requirements[existingIdx] = cleanItem;
      } else if (cleanItem.label) {
        this.requirements.push(cleanItem);
      }
    }
  }

  recordFileRead(filePath: string): void {
    const clean = filePath.replace(/^\/+/, '');
    if (clean) this.filesRead.add(clean);
  }

  recordFolderCreate(folderPath: string): void {
    const clean = folderPath.replace(/^\/+|\/+$/g, '');
    if (clean) this.foldersCreated.add(clean);
  }

  recordFileCreate(filePath: string, purpose: string): void {
    const clean = filePath.replace(/^\/+/, '');
    if (!clean) return;
    this.filesDeleted.delete(clean);
    this.filesCreated.set(clean, purpose.trim() || `Created ${clean}`);
    this.completedStages.add('source_generated');
  }

  recordFileModify(filePath: string, changeSummary: string): void {
    const clean = filePath.replace(/^\/+/, '');
    if (!clean) return;
    if (this.filesCreated.has(clean)) {
      this.filesCreated.set(clean, `${this.filesCreated.get(clean)} (${changeSummary.trim()})`);
    } else {
      this.filesModified.set(clean, changeSummary.trim() || `Updated ${clean}`);
    }
    this.completedStages.add('source_generated');
  }

  recordFileDelete(filePath: string, reason: string): void {
    const clean = filePath.replace(/^\/+/, '');
    if (!clean) return;
    if (this.filesCreated.has(clean)) {
      this.filesCreated.delete(clean);
    } else {
      this.filesModified.delete(clean);
      this.filesDeleted.set(clean, reason.trim() || `Removed ${clean}`);
    }
  }

  recordCommandRun(command: string, cwd: string, exitCode: number, outputSummary: string): void {
    this.commandsExecuted.push({
      command,
      cwd: cwd || '.',
      exitCode,
      summary: outputSummary.trim().slice(0, 320),
      timestamp: Date.now(),
    });
    const lowerCmd = command.toLowerCase();
    if (exitCode === 0) {
      if (/\b(npm|yarn|pnpm|pip|pip3)\s+(install|ci|add)\b/.test(lowerCmd)) {
        this.completedStages.add('dependencies_installed');
      }
      if (/\b(tsc|javac|gcc|g\+\+|clang|clang\+\+|py_compile)\b/.test(lowerCmd)) {
        this.completedStages.add('compiled');
      }
      if (/\b(npm\s+run\s+build|vite\s+build|gradle\s+assemble|build)\b/.test(lowerCmd)) {
        this.completedStages.add('built');
      }
      // Mark matching unresolved errors resolved
      for (const err of this.errorsEncountered) {
        if (!err.resolved) {
          err.resolved = true;
          err.resolution = `Resolved — "${command}" exited 0`;
        }
      }
    } else {
      const classified = classifyExecutionError(outputSummary, command);
      this.errorsEncountered.push({
        id: `err-${++this.errorSeq}`,
        category: classified.category,
        message: `${command}: ${outputSummary.slice(0, 180)}`,
        resolved: false,
        timestamp: Date.now(),
      });
    }
  }

  recordTestRun(command: string, passed: boolean, outputSummary: string): void {
    this.testsPerformed.push({
      command,
      passed,
      outputSummary: outputSummary.trim().slice(0, 320),
      timestamp: Date.now(),
    });
    if (passed) {
      this.completedStages.add('tested');
      for (const err of this.errorsEncountered) {
        if (!err.resolved) {
          err.resolved = true;
          err.resolution = `Verified resolved by passing test "${command}"`;
        }
      }
    } else {
      const classified = classifyExecutionError(outputSummary, command);
      this.errorsEncountered.push({
        id: `err-${++this.errorSeq}`,
        category: classified.category,
        message: `Test "${command}" failed: ${outputSummary.slice(0, 180)}`,
        resolved: false,
        timestamp: Date.now(),
      });
    }
  }

  recordError(category: ErrorCategory, message: string): void {
    this.errorsEncountered.push({
      id: `err-${++this.errorSeq}`,
      category,
      message: message.trim().slice(0, 260),
      resolved: false,
      timestamp: Date.now(),
    });
  }

  recordScreenshot(entry: RecordedScreenshotEntry): void {
    const existingIdx = this.screenshots.findIndex((s) => s.id === entry.id);
    if (existingIdx !== -1) {
      this.screenshots[existingIdx] = entry;
    } else {
      this.screenshots.push(entry);
    }
  }

  recordVisionInspection(
    shotId: string,
    inspectionSummary: string,
    defects: string[],
    verdict: 'pass' | 'needs_fix'
  ): void {
    this.completedStages.add('visually_inspected');
    const target = this.screenshots.find((s) => s.id === shotId);
    if (target) {
      target.inspectionSummary = inspectionSummary;
      target.defects = defects;
      target.verdict = verdict;
    }
    if (verdict === 'needs_fix' && defects.length > 0) {
      this.recordError('visual_defect', `${shotId}: ${defects[0]}`);
    } else if (verdict === 'pass') {
      for (const err of this.errorsEncountered) {
        if (!err.resolved && err.category === 'visual_defect') {
          err.resolved = true;
          err.resolution = `Confirmed resolved in screenshot ${shotId}`;
        }
      }
    }
  }

  toContextSnapshot(): string {
    const reqLines =
      this.requirements.length > 0
        ? this.requirements
            .map((r) => `  - [${r.status}] ${r.label}${r.evidence ? ` (${r.evidence})` : ''}`)
            .join('\n')
        : '  - (derived from user request — keep verifying all user requirements)';

    const unresolvedErrors = this.errorsEncountered.filter((e) => !e.resolved);
    const inspectedShots = this.screenshots.filter((s) => s.verdict && s.verdict !== 'uninspected');

    return [
      '=== PERSISTENT TASK LEDGER ===',
      `Original Request: ${this.originalRequest.slice(0, 300)}`,
      `Current Stage: ${this.currentStage} | Completed Milestones: ${Array.from(this.completedStages).join(', ') || 'none'}`,
      `Files Read (${this.filesRead.size}): ${Array.from(this.filesRead).slice(-12).join(', ') || 'none'}`,
      `Files Created (${this.filesCreated.size}): ${Array.from(this.filesCreated.keys()).slice(-12).join(', ') || 'none'}`,
      `Files Modified (${this.filesModified.size}): ${Array.from(this.filesModified.keys()).slice(-12).join(', ') || 'none'}`,
      `Commands (${this.commandsExecuted.length}), Tests (${this.testsPerformed.length}), Screenshots (${this.screenshots.length}, Vision-Inspected: ${inspectedShots.length})`,
      `Requirements:\n${reqLines}`,
      unresolvedErrors.length > 0
        ? `Unresolved Errors (${unresolvedErrors.length}): ${unresolvedErrors.map((e) => `[${e.category}] ${e.message}`).join(' | ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  buildVerifiedChangeReport(): VerifiedChangeReport {
    const unresolvedIssues = this.errorsEncountered
      .filter((e) => !e.resolved)
      .map((e) => `[${e.category}] ${e.message}`);

    return {
      originalRequest: this.originalRequest,
      currentStage: this.currentStage,
      completedStages: Array.from(this.completedStages),
      requirements: [...this.requirements],
      filesCreated: Array.from(this.filesCreated.entries()).map(([path, purpose]) => ({
        path,
        purpose,
      })),
      filesModified: Array.from(this.filesModified.entries()).map(([path, change]) => ({
        path,
        change,
      })),
      filesDeleted: Array.from(this.filesDeleted.entries()).map(([path, reason]) => ({
        path,
        reason,
      })),
      foldersCreated: Array.from(this.foldersCreated).sort(),
      commandsExecuted: [...this.commandsExecuted],
      testsPerformed: [...this.testsPerformed],
      screenshotsCount: this.screenshots.length,
      visionInspectionsCount: this.screenshots.filter(
        (s) => s.verdict && s.verdict !== 'uninspected'
      ).length,
      errorsRecovered: this.errorsEncountered.filter((e) => e.resolved).length,
      outstandingIssues: unresolvedIssues,
    };
  }
}
