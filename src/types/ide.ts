export type LanguageId =
  | 'typescript'
  | 'tsx'
  | 'javascript'
  | 'jsx'
  | 'python'
  | 'rust'
  | 'go'
  | 'cpp'
  | 'c'
  | 'java'
  | 'html'
  | 'css'
  | 'json'
  | 'markdown'
  | 'sql'
  | 'yaml'
  | 'xml'
  | 'php'
  | 'shell'
  | 'plaintext';

export interface WorkspaceFile {
  path: string;
  content: string;
  originalContent: string;
  language: LanguageId;
  lastModified: number;
}

export interface FileTreeNode {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: FileTreeNode[];
  language?: LanguageId;
}

export interface EditorTab {
  id: string;
  kind: 'file' | 'diff' | 'settings' | 'welcome' | 'browser';
  path: string;
  title: string;
  diffOriginal?: string;
  diffModified?: string;
  diffLabel?: string;
}

export interface DiagnosticItem {
  id: string;
  path: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  source: string;
}

export interface SearchMatch {
  line: number;
  column: number;
  length: number;
  lineText: string;
}

export interface SearchResultGroup {
  path: string;
  matches: SearchMatch[];
}

export type ThemeId =
  | 'obsidian'
  | 'tokyo-night'
  | 'nordic-light'
  | 'warm-paper'
  | 'dracula'
  | 'github-dark'
  | 'one-dark-pro';

export interface EditorSettings {
  theme: ThemeId;
  fontSize: number;
  tabSize: number;
  wordWrap: boolean;
  minimap: boolean;
  lineNumbers: boolean;
  bracketGuides: boolean;
  autoCloseBrackets: boolean;
  largeFileThresholdLines: number;
  autoSave: 'off' | 'afterDelay' | 'onFocusChange';
  inlineAiCompletion: boolean;
}

export type SidebarView = 'explorer' | 'search' | 'scm' | 'extensions';
export type BottomPanelView = 'problems' | 'output' | 'debug' | 'terminal' | 'ports';
export type AgentMode = 'agent' | 'ask';

export interface ForwardedPort {
  port: number;
  label: string;
  forwardedAddress: string;
  runningProcess: string;
  protocol: 'HTTP' | 'HTTPS';
  visibility: 'Private' | 'Public';
  isSystem?: boolean;
}

export interface AppUpdateState {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  source: 'desktop' | 'pwa' | 'release-feed' | 'local';
  releaseUrl?: string;
  releaseNotes?: string;
}

export interface DiffLine {
  type: 'equal' | 'add' | 'remove';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffResult {
  lines: DiffLine[];
  additions: number;
  deletions: number;
  truncated?: boolean;
}

export type ProposalAction =
  | 'edit'
  | 'create'
  | 'create_folder'
  | 'delete'
  | 'delete_bulk'
  | 'rename'
  | 'command'
  | 'firebase_setup';
export type ProposalStatus = 'pending' | 'approved' | 'rejected';

export interface FirebaseSetupProposalData {
  projectId: string;
  projectName: string;
  platform: 'web' | 'android' | 'python' | 'fullstack';
  databaseId?: string;
  firestoreRules: string;
  blueprintJson?: string;
  firebaseJson?: string;
  firebasercJson?: string;
  sdkInitPath?: string;
  sdkInitContent?: string;
  configFilePath?: string;
  configFileContent?: string;
  cliCommands?: string[];
  rulesAgreedByUser?: boolean;
}

export interface AgentChecklistItem {
  id: string;
  label: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
}

export type DeliverableTarget =
  | 'android-apk'
  | 'windows-exe'
  | 'desktop-python'
  | 'macos-dmg'
  | 'linux-appimage'
  | 'source-zip';

export interface BuildDeliverable {
  id: string;
  buildId: string;
  platform: string;
  filename: string;
  url: string;
  sizeBytes: number;
  compiledBinary: boolean;
  summary: string;
  instructions: string;
}

export interface AgentProposal {
  id: string;
  action: ProposalAction;
  path: string;
  newPath?: string;
  isWorkspaceRoot?: boolean;
  deleteScope?: 'all' | 'folder';
  affectedCount?: number;
  command?: string;
  cwd?: string;
  commandOutput?: string;
  commandExitCode?: number;
  firebaseConfig?: FirebaseSetupProposalData;
  rationale: string;
  originalContent: string;
  proposedContent: string;
  status: ProposalStatus;
}

export interface ToolTraceStep {
  id: string;
  tool: string;
  summary: string;
}

export type AttachmentCategory = 'image' | 'video' | 'audio' | 'document' | 'code' | 'other';

export interface AgentAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'text' | 'binary';
  category?: AttachmentCategory;
  textContent?: string;
  base64Data?: string;
}

export interface QueuedAgentPrompt {
  id: string;
  prompt: string;
  contextFiles: string[];
  attachments: AgentAttachment[];
  createdAt: number;
}

export interface AgentScreenshotTelemetry {
  mode: 'playwright' | 'cli-fallback';
  documentTitle: string;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: string[];
  scrollWidth: number;
  clientWidth: number;
  horizontalOverflowPx: number;
  hasHorizontalOverflow: boolean;
  overlappingElements: Array<{ a: string; b: string; overlapPx: number }>;
  clippedTextCount: number;
  brokenImages: string[];
  missingAltImages: number;
  emptySections: number;
}

export interface AgentScreenshotVision {
  inspected: boolean;
  verdict: 'passed' | 'defects_found' | 'inspection_unavailable';
  summary: string;
  defects: string[];
  recommendedFixes: string[];
  modelUsed?: string;
}

export interface AgentScreenshotArtifact {
  shotId: string;
  url: string;
  targetUrl: string;
  label: string;
  viewportLabel: 'desktop' | 'tablet' | 'mobile' | 'custom';
  width: number;
  height: number;
  fullPage: boolean;
  entryPath: string;
  capturedAt: string;
  previousShotId?: string;
  telemetry: AgentScreenshotTelemetry;
  visionInspection?: AgentScreenshotVision;
}

export interface AgentExecutionReport {
  originalRequest: string;
  currentStage: string;
  completedStages: string[];
  requirements: Array<{
    id: string;
    label: string;
    status: 'pending' | 'in_progress' | 'completed' | 'blocked';
    evidence?: string;
  }>;
  filesCreated: Array<{ path: string; purpose: string }>;
  filesModified: Array<{ path: string; change: string }>;
  filesDeleted: Array<{ path: string; reason: string }>;
  foldersCreated: string[];
  commandsExecuted: Array<{
    command: string;
    cwd: string;
    exitCode: number;
    summary: string;
    timestamp: number;
  }>;
  testsPerformed: Array<{
    command: string;
    passed: boolean;
    outputSummary: string;
    timestamp: number;
  }>;
  screenshotsCount: number;
  visionInspectionsCount: number;
  errorsRecovered: number;
  outstandingIssues: string[];
}

export type ExecutionEventCategory =
  | 'planning'
  | 'inspection'
  | 'file'
  | 'command'
  | 'test'
  | 'build'
  | 'screenshot'
  | 'diagnostic';

export type ExecutionEventStatus =
  | 'running'
  | 'success'
  | 'error'
  | 'pending_approval'
  | 'skipped';

export interface AgentExecutionEvent {
  id: string;
  timestamp: number;
  category: ExecutionEventCategory;
  status: ExecutionEventStatus;
  tool: string;
  title: string;
  detail?: string;
  path?: string;
  newPath?: string;
  command?: string;
  cwd?: string;
  exitCode?: number;
  output?: string;
  diagnostics?: Array<{ path?: string; line?: number; message: string; severity?: string }>;
  proposalId?: string;
  additions?: number;
  deletions?: number;
  formatterUsed?: string;
}

export type AgentProgressPhase =
  | 'understanding'
  | 'planning'
  | 'implementing'
  | 'testing'
  | 'diagnosing'
  | 'verifying'
  | 'summary';

export interface AgentProgressUpdate {
  id: string;
  timestamp: number;
  phase: AgentProgressPhase;
  message: string;
}

export interface AgentChangedFileSummary {
  path: string;
  newPath?: string;
  action: 'create' | 'edit' | 'delete' | 'rename' | 'create_folder' | 'delete_bulk';
  purpose: string;
  status: 'applied' | 'pending' | 'failed' | 'rejected';
  additions: number;
  deletions: number;
  proposalId?: string;
  formatterUsed?: string;
}

export type AiProviderId = 'openrouter' | 'groq' | 'gemini';

export interface AiModelCapabilityInfo {
  id: string;
  label: string;
  providerId: AiProviderId;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  supportsVision: boolean;
  freeTier: boolean;
  description?: string;
}

export interface AiRoutingSnapshot {
  routing: {
    priorityOrder: AiProviderId[];
    selectedProvider: 'auto' | AiProviderId;
    selectedModels: Partial<Record<AiProviderId, string>>;
  };
  defaultPriorityOrder: AiProviderId[];
  modelsByProvider: Record<AiProviderId, AiModelCapabilityInfo[]>;
  configuredProviders: AiProviderId[];
}

export interface AgentMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  content: string;
  timestamp: number;
  durationMs?: number;
  buildMode?: boolean;
  cancelled?: boolean;
  suggestedWorkspaceName?: string;
  modelUsed?: string;
  traces?: ToolTraceStep[];
  proposals?: AgentProposal[];
  checklist?: AgentChecklistItem[];
  deliverables?: BuildDeliverable[];
  screenshots?: AgentScreenshotArtifact[];
  executionReport?: AgentExecutionReport;
  progressUpdates?: AgentProgressUpdate[];
  executionEvents?: AgentExecutionEvent[];
  changedFilesSummary?: AgentChangedFileSummary[];
  contextFiles?: string[];
  attachments?: Array<{
    id: string;
    name: string;
    kind: 'text' | 'binary';
    category?: AttachmentCategory;
    size: number;
  }>;
}

export interface ExtensionItem {
  id: string;
  name: string;
  publisher: string;
  version: string;
  category: 'Themes' | 'Languages' | 'Formatters & Linters' | 'Productivity';
  description: string;
  installed: boolean;
  enabled: boolean;
  themeId?: ThemeId;
  settingKey?: keyof EditorSettings;
  iconUrl?: string;
  downloadCount?: number;
  marketplaceUrl?: string;
  source?: 'builtin' | 'marketplace';
}

export interface CommitSnapshot {
  id: string;
  message: string;
  timestamp: number;
  filesCount: number;
  pushed?: boolean;
  commitHash?: string;
}

export interface GitAccount {
  login: string;
  name: string;
  email?: string;
  avatarUrl?: string;
  token: string;
  authMethod: 'oauth' | 'pat';
}
