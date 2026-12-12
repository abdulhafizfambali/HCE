import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import type { Content, Part } from '@google/genai';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  clearAiProviderCredentials,
  clearGeminiApiKeyFromEnv,
  getAllAiProviderConfigStatus,
  getGeminiConfigStatus,
  isAiProviderId,
  isPlaceholderOrEmptyApiKey,
  loadHceEnv,
  redactProviderSecrets,
  resolveAppRootDir,
  saveAiProviderCredentials,
  saveGeminiApiKeyToEnv,
} from './server/envConfig.ts';
import { testAiProviderConnection } from './server/aiProviderTester.ts';
import {
  abortableSleep,
  AiProviderRoutingError,
  generateWithProviderRouting,
  isAbortLikeError,
  throwIfAborted,
} from './server/aiProviderRouter.ts';
import {
  getProviderModelsCatalog,
  getRoutingSnapshot,
  resetAiRoutingConfig,
  saveAiRoutingConfig,
} from './server/aiRoutingConfig.ts';
import {
  createGeminiClient,
  DEFAULT_GEMINI_MODEL_LABEL,
  parseGeminiError,
} from './server/geminiFailover.ts';
import {
  cloneGitHubRepository,
  listGitHubRepositories,
  pullGitHubRepository,
  pushGitHubRepository,
  verifyGitHubToken,
} from './server/gitWorkspace.ts';
import {
  classifyCommandSensitivity,
  getSandboxBaseDir,
  killAllWorkspaceProcesses,
  killWorkspaceProcess,
  parseCommandSegments,
  resolveConfinedWorkspacePath,
  runWorkspaceCommand,
  validateArgsForSandbox,
} from './server/terminalRunner.ts';
import {
  shutdownAllInteractiveTerminals,
  terminalSessionManager,
} from './server/terminalSessionManager.ts';
import {
  detectAvailableShells,
  detectInstalledToolchains,
  getPlatformOsLabel,
  type ShellId,
} from './server/toolchain.ts';
import { checkShariahCompliance, SHARIAH_POLICY_INSTRUCTION } from './server/agentSafety.ts';
import {
  assessProjectCompleteness,
  detectProjectBuildIntent,
  formatToolLiveStatus,
  IterativePlanManager,
  requiresStructuredPlanningLoop,
} from './server/agentPlanning.ts';
import { verifyVirtualWorkspaceProject } from './server/projectVerifier.ts';
import { extractAiPromptPayload, formatPreviewAiResponse } from './server/previewAiGateway.ts';
import { EXTENSIONS_MARKETPLACE_CURATED } from './src/data/extensionsCatalog.ts';
import type { ExtensionItem } from './src/types/ide.ts';
import { isNewerSemver } from './src/utils/versionCompare.ts';
import {
  buildInlineCompletionPrompt,
  cleanInlineCompletionOutput,
} from './server/inlineCompletion.ts';
import { parseCompilerDiagnostics, type CompilerDiagnosticItem } from './server/compilerDiagnostics.ts';
import { searchPackageRegistry } from './server/packageRegistry.ts';
import {
  appendFileContent,
  applyContiguousPatch,
  editFileLines,
  editSymbolBlock,
  findSymbolReferences,
  getFileMetadata,
  insertCodeAtLocation,
  inspectProjectStructure,
  listDirectoryTree,
  readFileLinesWindow,
  readFileWithChunking,
  renameSymbolAcrossWorkspace,
  replaceTextScoped,
  searchCodebaseRegex,
  searchSymbolsInWorkspace,
  stageFreeHostingDeployment,
  type FreeHostingProvider,
} from './server/workspaceTools.ts';
import {
  captureApplicationScreenshot,
  captureResponsiveSuite,
  captureUiScreenshot,
  compareScreenshotsWithVision,
  deriveTelemetryDefects,
  getCapturedScreenshot,
  getSnapshotFile,
  inspectPageElement,
  inspectScreenshotWithVision,
  serializeScreenshotArtifact,
  verifySnapshotToken,
  type SerializedScreenshotArtifact,
} from './server/uiSnapshot.ts';
import { launchWorkspaceApplication, shutdownAllLaunchedApps } from './server/appLauncher.ts';
import {
  AgentTaskLedger,
  classifyExecutionError,
  type EngineeringStage,
} from './server/taskLedger.ts';
import {
  buildDeliverablePackage,
  buildHcePythonDesktopInstallerKit,
  resolveSafeBuildArtifactPath,
  type BuildDeliverableMeta,
  type DeliverableTarget,
} from './server/appBuilder.ts';
import { applyStagedChangesToVirtualMap } from './server/projectVerifier.ts';
import {
  classifyBuildModeCommand,
  resolveAgentSandboxSessionId,
  syncSandboxCommandChangesToProposals,
} from './server/buildModeEngine.ts';
import { AGENT_ENGINEERING_TRAINING } from './server/agentTrainingKnowledge.ts';
import { compactAgentConversationContents } from './server/contextCompactor.ts';
import { ACTIVE_HCE_TOOL_DECLARATIONS } from './server/toolRegistry.ts';
import { formatSourceCode } from './server/codeFormatter.ts';
import {
  buildChangedFilesSummary,
  buildGroundedFallbackReply,
  buildPostToolSynthesisPrompt,
  computeLineDeltaStats,
  MilestoneProgressTracker,
} from './server/agentLifecycle.ts';
import type {
  AgentExecutionEvent,
  ExecutionEventCategory,
  ExecutionEventStatus,
} from './src/types/ide.ts';
import {
  createRateLimiter,
  enforceSameOriginMutation,
  extractBearerToken,
  isAccessCodeRequired,
  isSameOriginOrNonBrowser,
  issueScopedToken,
  issueSessionToken,
  requireApiSession,
  validateWorkspaceRelativePath,
  verifyOptionalAccessCode,
  verifyScopedToken,
  verifySessionToken,
  type AuthenticatedRequest,
} from './server/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface IncomingWorkspaceFile {
  path: string;
  content: string;
  language: string;
}

interface IncomingWorkspace {
  name: string;
  folders: string[];
  files: IncomingWorkspaceFile[];
}

interface IncomingHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

interface IncomingAttachment {
  name: string;
  mimeType: string;
  kind: 'text' | 'binary';
  textContent?: string;
  base64Data?: string;
}

interface AgentChatRequest {
  requestId?: string;
  prompt: string;
  mode?: 'agent' | 'ask';
  buildMode?: boolean;
  reasoning?: 'fast' | 'deep';
  providerOverride?: 'auto' | 'openrouter' | 'groq' | 'gemini';
  modelOverride?: string;
  activeFilePath?: string | null;
  contextFiles?: string[];
  attachments?: IncomingAttachment[];
  history?: IncomingHistoryItem[];
  workspace: IncomingWorkspace;
  stream?: boolean;
}

interface StagedProposal {
  id: string;
  action:
    | 'edit'
    | 'create'
    | 'create_folder'
    | 'delete'
    | 'delete_bulk'
    | 'rename'
    | 'command'
    | 'firebase_setup';
  path: string;
  newPath?: string;
  isWorkspaceRoot?: boolean;
  deleteScope?: 'all' | 'folder';
  affectedCount?: number;
  command?: string;
  cwd?: string;
  commandOutput?: string;
  commandExitCode?: number;
  firebaseConfig?: {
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
  };
  rationale: string;
  originalContent: string;
  proposedContent: string;
  status: 'pending' | 'approved' | 'rejected';
  formatterUsed?: string;
}

interface TraceStep {
  id: string;
  tool: string;
  summary: string;
}



const HCE_APP_KNOWLEDGE = `
Hafiz Code Editor (HCE) Complete Product Knowledge (use this to answer any user question about HCE accurately):
Creator & Origins:
- Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University.
- When asked who created HCE, who built it, or about its origins, always state that it was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. Never claim or mention any external code editor.
1. Overview & Architecture:
   - HCE is a modern, high-performance web and desktop development environment powered by CodeMirror 6 + Lezer incremental syntax highlighting (capable of handling 15,000+ line files smoothly), an Express backend, an integrated sandboxed terminal, and a Gemini-powered AI coding agent with automatic multi-model failover.
2. Files, Folders & GitHub Repositories:
   - "Open Folder" mounts a local desktop directory (using the browser File System Access API so saves write back to disk, or folder import fallback).
   - "Accounts" (bottom-left Activity Bar) supports signing in to GitHub (OAuth or Personal Access Token).
   - Source Control supports staging (+), unstaging (-), committing, pulling, and pushing code to GitHub.
   - "Clone GitHub" accepts HTTPS URLs, branch URLs, SSH URLs, or owner/repo shorthand.
3. Search & Replace (Ctrl+H & Regexp):
   - Pressing Ctrl+H inside an open file opens Find & Replace; Ctrl+Shift+H opens Global Search & Replace across all project files.
4. Integrated Terminal:
   - Supports Bash & PowerShell parity commands (python3, python, node, npm, npx, git clone/pull/push/commit/add/status/branch/checkout/log/diff, ls/dir, tree, cat/type, grep/findstr, mkdir/md, touch, rm/del, cp/copy, mv/move, cd, pwd, echo, clear/cls).
5. Extensions Marketplace:
   - Open Extensions (Ctrl+Shift+X) to search and install extensions from the Open VSX Registry, apply themes (Obsidian, Tokyo Night, Dracula, GitHub Dark, One Dark Pro, Nordic Light, Warm Paper), and toggle formatters, linters, or Python IntelliSense & Runner.
6. Permission-Gated Autonomous AI Agent:
   - Agent mode supports multi-file attachments, speech-to-text microphone input, prompt queuing while working, long-running multi-step builds with automated self-verification, workspace folder creation, and Shariah (Islamic Law) compliance.
7. Free Website Hosting Platforms & Live Deployment:
   - HCE Agent can configure and deploy projects to free website hosting providers using \`deploy_to_free_hosting\`:
     * HCE Live Server Preview: instant preview and testing at \`/api/preview/<project>/index.html\` with built-in AI proxy and live reloads.
     * GitHub Pages: automated workflow \`.github/workflows/deploy.yml\` with free hosting at \`https://<user>.github.io/<project>/\`.
     * Vercel: free static and SPA hosting at \`https://<project>.vercel.app\` via \`vercel.json\` rewrites.
     * Netlify: free global CDN hosting at \`https://<project>.netlify.app\` via \`netlify.toml\` and drag-and-drop or CLI deploy.
     * Cloudflare Pages: free edge deployment at \`https://<project>.pages.dev\` via \`wrangler.toml\`.
     * Firebase Hosting: free Google global CDN hosting at \`https://<project>.web.app\` via \`firebase.json\`.
     * Render & Surge: zero-cost fast static publishing.
   - Always provide the user with the direct, clickable link to their live website or preview.
8. Packaging Applications for Any Operating System:
   - HCE includes \`build_deliverable_package\` supporting all major platforms:
     * Windows: \`.exe\` standalone binary or Python PyInstaller + InnoSetup installer kit (\`windows-exe\` or \`desktop-python\`).
     * macOS: \`.dmg\` drag-and-drop disk image installer (\`macos-dmg\`).
     * Linux: \`.AppImage\` self-contained executable runnable across all Linux distributions (\`linux-appimage\`).
     * Android: \`.apk\` installation package or complete Android Studio Gradle kit (\`android-apk\`).
     * Universal: \`.zip\` complete project archive with all dependencies and scripts (\`source-zip\`).
   - Use \`build_deliverable_package\` whenever the user asks to package, export, or generate an installer for any OS.

AI Feature Integration Standards (when the user asks to add AI features to their project):
- Implement real Gemini AI capabilities rather than fake/mock responses.
- IMPORTANT FOR HCE LIVE SERVER PREVIEW: HCE Live Server (\`/api/preview/*\`) serves static/client web files directly in the browser and does NOT boot a separate workspace Node server inside the iframe. Therefore, HCE natively hosts built-in Gemini AI gateway endpoints at \`POST /api/ai/chat\` (and \`POST /api/ai/generate\`) accepting JSON \`{ prompt, messages, history, systemInstruction, subject, context }\` and returning JSON \`{ ok: true, reply, answer, text, message, model }\`.
- Always call \`fetch('/api/ai/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt, messages, systemInstruction, subject }) })\` WITH a leading \`/\` from frontend HTML/JS/React apps so it works immediately in HCE Live Preview!
- Always handle \`fetch\` responses defensively: read \`const raw = await res.text()\`, parse JSON inside \`try { data = raw ? JSON.parse(raw) : {}; } catch {}\`, check \`if (!res.ok)\` and throw \`new Error(data.error || raw || 'AI request failed')\`. NEVER call blind \`await res.json()\` on unverified responses.
- When building a full-stack Node.js / Express project, ALSO include \`server.js\` / \`server.ts\` implementing that exact same \`POST /api/ai/chat\` endpoint using \`@google/genai\` (\`import { GoogleGenAI } from '@google/genai'\`, \`process.env.GEMINI_API_KEY\`, default \`gemini-4-hydrogen\` with automatic fallback across \`gemini-2.5-pro\`, \`gemini-flash-latest\`, \`gemini-3.8-flash\`, \`gemini-3.1-pro-preview\`, \`gemini-3-flash-preview\`, \`gemini-2.5-flash\`) + \`.env.example\` so both HCE Live Preview and standalone \`node server.js\` run cleanly.
- For Python apps: use \`google-genai\` (\`from google import genai\`, \`client = genai.Client(api_key=os.environ.get("GEMINI_API_KEY"))\`).
- NEVER use deprecated SDKs (\`@google/generative-ai\`, \`GoogleGenerativeAI\`, \`getGenerativeModel\`) or deprecated models (\`gemini-1.5-*\`, \`gemini-2.0-*\`, \`gemini-pro\`).
- NEVER expose \`GEMINI_API_KEY\` or instantiate Gemini clients in browser-side JS/React code, and NEVER build API-key input forms in the UI. Always read \`GEMINI_API_KEY\` from server environment variables and document \`GEMINI_API_KEY=\` in \`.env.example\`.

Rich UI & Follow-Up Debugging Standards:
- NEVER build a bare single-box form for multi-feature apps! For example, "social media app for students with AI chat for homework" MUST deliver a complete, polished multi-panel student social network (campus feed, create/like/comment posts, study groups/channels, student profile/saved posts) alongside an integrated Homework AI Tutor chat with subject presets and formatted answers.
- When the user reports an error, broken button, or incomplete UI on an existing workspace, inspect the files with \`list_directory_tree\` and \`read_file_lines\`, fix the actual API/fetch/JS bug AND enrich any stub UI, then run \`verify_workspace_project\` before replying.
`.trim();

function inferExtensionCategory(categories?: string[]): ExtensionItem['category'] {
  const joined = (categories ?? []).join(' ').toLowerCase();
  if (joined.includes('theme')) return 'Themes';
  if (joined.includes('format') || joined.includes('lint')) return 'Formatters & Linters';
  if (joined.includes('language')) return 'Languages';
  return 'Productivity';
}

function getAppOrigin(req: express.Request): string {
  const envUrl = process.env.APP_URL;
  if (envUrl && envUrl !== 'MY_APP_URL' && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'http';
  const host = (req.headers['x-forwarded-host'] as string) || req.get('host') || 'localhost:3000';
  return `${proto.split(',')[0].trim()}://${host.split(',')[0].trim()}`;
}

function escapeHtmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getPreviewMimeType(cleanPath: string): string {
  const lower = cleanPath.toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'text/html; charset=utf-8';
  if (lower.endsWith('.js') || lower.endsWith('.mjs')) return 'application/javascript; charset=utf-8';
  if (lower.endsWith('.css')) return 'text/css; charset=utf-8';
  if (lower.endsWith('.json')) return 'application/json; charset=utf-8';
  if (lower.endsWith('.svg')) return 'image/svg+xml; charset=utf-8';
  if (lower.endsWith('.png')) return 'image/png';
  return 'text/plain; charset=utf-8';
}

function isAllowedAutomatedTestCommand(cmd: string): boolean {
  try {
    const segments = parseCommandSegments(cmd);
    if (segments.length !== 1) return false;
    const seg = segments[0];
    if (seg.redirectOut) return false;
    if (seg.cmd === 'node' && seg.args.includes('--test')) return true;
    if ((seg.cmd === 'python3' || seg.cmd === 'python') && seg.args[0] === '-m' && (seg.args[1] === 'unittest' || seg.args[1] === 'pytest')) return true;
    if (seg.cmd === 'pytest') return true;
    if (seg.cmd === 'npm' && (seg.args[0] === 'test' || (seg.args[0] === 'run' && seg.args[1] === 'test'))) return true;
    if (seg.cmd === 'npx' && seg.args[0] === 'vitest' && seg.args[1] === 'run') return true;
    if (seg.cmd === 'gradle' && seg.args.some((a) => a === 'test' || a.includes('testDebugUnitTest'))) return true;
    return false;
  } catch {
    return false;
  }
}

export interface StartServerOptions {
  host?: string;
  port?: number;
  isProd?: boolean;
  distDir?: string;
  appRootDir?: string;
  userDataDir?: string;
  desktopMode?: boolean;
  aiClientFactory?: () => GoogleGenAI | null;
}

export interface StartedHceServer {
  app: express.Express;
  server: http.Server;
  port: number;
  host: string;
  shutdown: () => Promise<void>;
}

export async function startServer(options: StartServerOptions = {}): Promise<StartedHceServer> {
  const appRootDir = options.appRootDir
    ? path.resolve(options.appRootDir)
    : resolveAppRootDir(import.meta.url, __dirname);
  const userDataDir = options.userDataDir ? path.resolve(options.userDataDir) : undefined;
  const distDir = options.distDir
    ? path.resolve(options.distDir)
    : path.resolve(appRootDir, 'dist');
  const envLoadSummary = loadHceEnv({ appRootDir, userDataDir, cwd: process.cwd() });

  const isProd =
    options.isProd !== undefined ? options.isProd : process.env.NODE_ENV === 'production';
  const desktopMode = Boolean(options.desktopMode);
  const listenHost = desktopMode
    ? '127.0.0.1'
    : options.host ?? process.env.HOST ?? '0.0.0.0';

  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const serverPort =
    typeof options.port === 'number' && Number.isFinite(options.port) && options.port >= 0
      ? options.port
      : Number.isFinite(cliPort) && cliPort > 0
        ? cliPort
        : isProd
          ? Number(process.env.PORT) || 3000
          : 3000;

  let resolvedListenPort = typeof serverPort === 'number' && serverPort > 0 ? serverPort : 3000;
  const actualPortForTool = () => resolvedListenPort;
  const resolveAiClient = options.aiClientFactory ?? createGeminiClient;

  if (envLoadSummary.loadedFiles.length > 0) {
    const provList =
      envLoadSummary.configuredProviders.length > 0
        ? envLoadSummary.configuredProviders.join(', ')
        : 'none';
    console.log(`[HCE] Loaded .env configuration (configured providers: ${provList})`);
  }

  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', enforceSameOriginMutation);

  const authRateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'auth' });
  const aiRateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'ai' });
  const execRateLimiter = createRateLimiter({ windowMs: 60_000, max: 30, keyPrefix: 'exec' });
  const gitRateLimiter = createRateLimiter({ windowMs: 60_000, max: 25, keyPrefix: 'git' });
  const buildRateLimiter = createRateLimiter({ windowMs: 60_000, max: 15, keyPrefix: 'build' });

  const buildOwners = new Map<string, string>();
  const usedOAuthStateNonces = new Map<string, number>();
  const localWorkspaceRootsBySid = new Map<string, string>();

  const isLoopbackRequest = (req: express.Request): boolean => {
    const xff = req.headers['x-forwarded-for'];
    if (xff && String(xff).trim()) return false;
    const remote = req.socket.remoteAddress || '';
    return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  };

  const canBindLocalWorkspace = (req: express.Request): boolean =>
    desktopMode || isLoopbackRequest(req) || process.env.HCE_ALLOW_LOCAL_WORKSPACE === 'true';

  const resolveAuthorizedLocalRoot = (req: express.Request, sid: string): string | undefined => {
    const sessionBound = localWorkspaceRootsBySid.get(sid);
    if (sessionBound && canBindLocalWorkspace(req)) {
      return sessionBound;
    }
    const envRoot = process.env.HCE_WORKSPACE_ROOT?.trim();
    return envRoot || undefined;
  };

  interface ActiveAgentRun {
    requestId: string;
    sid: string;
    abortController: AbortController;
    cancelled: boolean;
    cancelReason?: string;
    sandboxSid: string;
    cancel: (reason?: string) => void;
  }
  const activeAgentRuns = new Map<string, ActiveAgentRun>();

  interface IsolatedPreviewSession {
    id: string;
    ownerSid: string;
    files: Map<string, string>;
    updatedAt: number;
  }
  const previewSessions = new Map<string, IsolatedPreviewSession>();
  const PREVIEW_TTL_MS = 4 * 60 * 60 * 1000;
  const MAX_PREVIEW_SESSIONS = 100;
  const MAX_PREVIEW_FILES = 500;
  const MAX_PREVIEW_TOTAL_BYTES = 25 * 1024 * 1024;

  const prunePreviewSessions = () => {
    const now = Date.now();
    for (const [id, sess] of previewSessions.entries()) {
      if (now - sess.updatedAt > PREVIEW_TTL_MS) {
        previewSessions.delete(id);
      }
    }
    while (previewSessions.size > MAX_PREVIEW_SESSIONS) {
      const oldestKey = previewSessions.keys().next().value;
      if (!oldestKey) break;
      previewSessions.delete(oldestKey);
    }
  };

  const attachDownloadToken = (deliverable: BuildDeliverableMeta, ownerSid: string): BuildDeliverableMeta => {
    if (buildOwners.size > 500) {
      const firstKey = buildOwners.keys().next().value;
      if (firstKey) buildOwners.delete(firstKey);
    }
    buildOwners.set(deliverable.buildId, ownerSid);
    const dlToken = issueScopedToken({
      typ: 'download',
      sid: ownerSid,
      buildId: deliverable.buildId,
      filename: deliverable.filename,
    });
    const sep = deliverable.url.includes('?') ? '&' : '?';
    return {
      ...deliverable,
      url: `${deliverable.url}${sep}token=${encodeURIComponent(dlToken)}`,
    };
  };

  app.get('/api/health', (_req, res) => {
    const providerSnapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({
      ok: true,
      service: 'hafiz-code-editor',
      geminiConfigured: !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY),
      configuredProviders: Object.values(providerSnapshot.providers)
        .filter((p) => p.configured)
        .map((p) => p.providerId),
    });
  });

  app.get('/api/auth/session/config', (_req, res) => {
    res.json({ accessCodeRequired: isAccessCodeRequired() });
  });

  app.post('/api/auth/session', authRateLimiter, (req, res) => {
    const accessCode = (req.body as { accessCode?: unknown } | undefined)?.accessCode;
    if (!verifyOptionalAccessCode(accessCode)) {
      res.status(401).json({
        error: 'Valid workspace access code is required.',
        requiresAccessCode: true,
      });
      return;
    }
    const issued = issueSessionToken();
    res.json({ ok: true, ...issued });
  });

  app.get('/api/config/gemini', requireApiSession, (_req, res) => {
    const status = getGeminiConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...status });
  });

  app.post('/api/config/gemini', requireApiSession, authRateLimiter, (req, res) => {
    try {
      const apiKey = (req.body as { apiKey?: unknown } | undefined)?.apiKey;
      const status = saveGeminiApiKeyToEnv(apiKey, {
        appRootDir,
        userDataDir,
        cwd: process.cwd(),
      });
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to save Gemini API key.',
      });
    }
  });

  app.delete('/api/config/gemini', requireApiSession, authRateLimiter, (_req, res) => {
    const status = clearGeminiApiKeyFromEnv({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...status });
  });

  app.get('/api/config/providers', requireApiSession, (_req, res) => {
    const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...snapshot });
  });

  app.post('/api/config/providers/:providerId', requireApiSession, authRateLimiter, (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
      const provider = saveAiProviderCredentials(providerId, body, {
        appRootDir,
        userDataDir,
        cwd: process.cwd(),
      });
      const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
      res.json({ ok: true, provider, ...snapshot });
    } catch (err) {
      res.status(400).json({
        error: redactProviderSecrets(
          err instanceof Error ? err.message : 'Unable to save provider credentials.'
        ),
      });
    }
  });

  app.delete('/api/config/providers/:providerId', requireApiSession, authRateLimiter, (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    const provider = clearAiProviderCredentials(providerId, {
      appRootDir,
      userDataDir,
      cwd: process.cwd(),
    });
    const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, provider, ...snapshot });
  });

  app.post('/api/config/providers/:providerId/test', requireApiSession, authRateLimiter, async (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    try {
      const result = await testAiProviderConnection(providerId);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({
        error: redactProviderSecrets(
          err instanceof Error ? err.message : 'Unable to test provider connection.'
        ),
      });
    }
  });

  app.get('/api/config/routing', requireApiSession, (_req, res) => {
    const snapshot = getRoutingSnapshot({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...snapshot });
  });

  app.put('/api/config/routing', requireApiSession, authRateLimiter, (req, res) => {
    try {
      const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
        priorityOrder?: unknown;
        selectedProvider?: unknown;
        selectedModels?: unknown;
      };
      saveAiRoutingConfig(
        {
          priorityOrder: Array.isArray(body.priorityOrder)
            ? (body.priorityOrder.filter((x): x is string => typeof x === 'string') as Parameters<
                typeof saveAiRoutingConfig
              >[0]['priorityOrder'])
            : undefined,
          selectedProvider:
            body.selectedProvider === 'auto' ||
            (typeof body.selectedProvider === 'string' && isAiProviderId(body.selectedProvider))
              ? body.selectedProvider
              : undefined,
          selectedModels:
            body.selectedModels && typeof body.selectedModels === 'object'
              ? (body.selectedModels as Record<string, string>)
              : undefined,
        },
        { appRootDir, userDataDir, cwd: process.cwd() }
      );
      const snapshot = getRoutingSnapshot({ appRootDir, userDataDir, cwd: process.cwd() });
      res.json({ ok: true, ...snapshot });
    } catch (err) {
      res.status(400).json({
        error: redactProviderSecrets(
          err instanceof Error ? err.message : 'Unable to update AI routing configuration.'
        ),
      });
    }
  });

  app.delete('/api/config/routing', requireApiSession, authRateLimiter, (_req, res) => {
    resetAiRoutingConfig({ appRootDir, userDataDir, cwd: process.cwd() });
    const snapshot = getRoutingSnapshot({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...snapshot });
  });

  app.get('/api/config/models', requireApiSession, (_req, res) => {
    res.json({ ok: true, models: getProviderModelsCatalog() });
  });

  app.post('/api/agent/cancel', requireApiSession, async (req: AuthenticatedRequest, res) => {
    const sid = req.hceSession!.sid;
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as {
      requestId?: unknown;
    };
    const targetId = typeof body.requestId === 'string' ? body.requestId.trim() : '';
    const cancelledIds: string[] = [];

    for (const [id, run] of activeAgentRuns.entries()) {
      if (run.sid !== sid) continue;
      if (targetId && id !== targetId) continue;
      run.cancel('user_cancelled');
      await killWorkspaceProcess(run.sandboxSid).catch(() => undefined);
      cancelledIds.push(id);
    }

    res.json({
      ok: true,
      cancelled: cancelledIds.length > 0,
      cancelledCount: cancelledIds.length,
      requestIds: cancelledIds,
    });
  });

  app.get('/api/toolchain/status', requireApiSession, async (req: AuthenticatedRequest, res) => {
    try {
      const localRoot = req.hceSession ? resolveAuthorizedLocalRoot(req, req.hceSession.sid) : undefined;
      const report = await detectInstalledToolchains(localRoot);
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect installed toolchains.',
      });
    }
  });

  app.get('/api/terminal/environment', requireApiSession, async (req: AuthenticatedRequest, res) => {
    try {
      const sid = req.hceSession!.sid;
      const localWorkspaceRoot = resolveAuthorizedLocalRoot(req, sid);
      const report = await detectInstalledToolchains(localWorkspaceRoot);
      res.json({
        ok: true,
        platform: process.platform,
        osLabel: getPlatformOsLabel(process.platform),
        arch: process.arch,
        hostname: os.hostname(),
        desktopMode,
        allowLocalWorkspace: canBindLocalWorkspace(req),
        executionMode: localWorkspaceRoot ? 'local' : 'cloud-sandbox',
        localWorkspaceRoot: localWorkspaceRoot ?? null,
        sandboxBaseDir: getSandboxBaseDir(),
        defaultShellId: report.defaultShellId,
        shells: report.shells,
        venv: report.venv,
        pythonDiagnostics: report.pythonDiagnostics,
        toolchains: report.toolchains,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect terminal environment.',
      });
    }
  });

  app.post('/api/terminal/local-workspace', requireApiSession, execRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      if (!canBindLocalWorkspace(req)) {
        res.status(403).json({
          error:
            'Local filesystem workspace binding is only available on localhost/desktop sessions. Remote web sessions run in the isolated cloud sandbox.',
        });
        return;
      }
      const sid = req.hceSession!.sid;
      const body = req.body as { directoryPath?: unknown } | undefined;
      const rawDir = typeof body?.directoryPath === 'string' ? body.directoryPath.trim() : '';
      if (!rawDir) {
        localWorkspaceRootsBySid.delete(sid);
        res.json({ ok: true, executionMode: 'cloud-sandbox', localWorkspaceRoot: null });
        return;
      }
      const resolved = path.resolve(rawDir);
      const st = await fs.promises.stat(resolved).catch(() => null);
      if (!st || !st.isDirectory()) {
        res.status(400).json({ error: `Directory does not exist: ${resolved}` });
        return;
      }
      const real = await fs.promises.realpath(resolved);
      localWorkspaceRootsBySid.set(sid, real);
      res.json({
        ok: true,
        executionMode: 'local',
        localWorkspaceRoot: real,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to bind local workspace directory.',
      });
    }
  });

  app.get('/api/terminal/sessions', requireApiSession, (req: AuthenticatedRequest, res) => {
    const sessions = terminalSessionManager.listSessions(req.hceSession!.sid);
    res.json({ ok: true, sessions });
  });

  app.post('/api/terminal/sessions', requireApiSession, execRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const sid = req.hceSession!.sid;
      const body = req.body as {
        workspaceSessionKey?: unknown;
        workspaceName?: unknown;
        shellId?: unknown;
        title?: unknown;
        initialRelCwd?: unknown;
        cols?: unknown;
        rows?: unknown;
        files?: unknown;
        folders?: unknown;
      };
      const filesList: Array<{ path: string; content: string }> = [];
      const rawFiles = body?.files;
      const entries = Array.isArray(rawFiles)
        ? rawFiles
        : rawFiles && typeof rawFiles === 'object'
          ? Object.values(rawFiles as Record<string, unknown>)
          : [];
      for (const item of entries) {
        if (item && typeof item === 'object') {
          const f = item as { path?: unknown; content?: unknown };
          if (typeof f.path === 'string' && typeof f.content === 'string') {
            const checked = validateWorkspaceRelativePath(f.path);
            if (!checked.ok) {
              res.status(400).json({ error: `Invalid file path: ${checked.error}` });
              return;
            }
            filesList.push({ path: checked.path, content: f.content });
          }
        }
      }
      const folders: string[] = [];
      if (Array.isArray(body?.folders)) {
        for (const f of body.folders) {
          if (typeof f === 'string') {
            const checked = validateWorkspaceRelativePath(f, { allowEmpty: true });
            if (checked.ok && checked.path) folders.push(checked.path);
          }
        }
      }
      const session = await terminalSessionManager.createSession({
        ownerSid: sid,
        workspaceSessionKey:
          typeof body?.workspaceSessionKey === 'string' && body.workspaceSessionKey.trim()
            ? `${sid}:${body.workspaceSessionKey.trim()}`
            : `${sid}:interactive`,
        workspaceName:
          typeof body?.workspaceName === 'string' && body.workspaceName.trim()
            ? body.workspaceName.trim()
            : 'workspace',
        localWorkspaceRoot: resolveAuthorizedLocalRoot(req, sid),
        shellId: typeof body?.shellId === 'string' ? (body.shellId as ShellId) : undefined,
        title: typeof body?.title === 'string' ? body.title : undefined,
        initialRelCwd: typeof body?.initialRelCwd === 'string' ? body.initialRelCwd : undefined,
        cols: typeof body?.cols === 'number' ? body.cols : undefined,
        rows: typeof body?.rows === 'number' ? body.rows : undefined,
        files: filesList,
        folders,
      });
      res.json({ ok: true, session });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to create interactive terminal session.',
      });
    }
  });

  app.delete('/api/terminal/sessions/:id', requireApiSession, async (req: AuthenticatedRequest, res) => {
    const killed = await terminalSessionManager.killSession(req.params.id || '', req.hceSession!.sid);
    res.json({ ok: true, killed });
  });

  app.post('/api/terminal/sync', requireApiSession, execRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const sid = req.hceSession!.sid;
      const body = req.body as {
        sessionId?: unknown;
        files?: unknown;
        folders?: unknown;
      };
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
      if (!sessionId) {
        res.status(400).json({ error: 'sessionId is required.' });
        return;
      }

      let filesList: Array<{ path: string; content: string }> | undefined;
      if (body?.files !== undefined) {
        filesList = [];
        const entries = Array.isArray(body.files)
          ? body.files
          : body.files && typeof body.files === 'object'
            ? Object.values(body.files as Record<string, unknown>)
            : [];
        for (const item of entries) {
          if (item && typeof item === 'object') {
            const f = item as { path?: unknown; content?: unknown };
            if (typeof f.path === 'string' && typeof f.content === 'string') {
              const checked = validateWorkspaceRelativePath(f.path);
              if (checked.ok) {
                filesList.push({ path: checked.path, content: f.content });
              }
            }
          }
        }
      }
      const folders: string[] | undefined = Array.isArray(body?.folders)
        ? body.folders
            .filter((f): f is string => typeof f === 'string')
            .map((f) => validateWorkspaceRelativePath(f, { allowEmpty: true }))
            .filter((r): r is { ok: true; path: string } => r.ok && Boolean(r.path))
            .map((r) => r.path)
        : undefined;

      const synced = await terminalSessionManager.syncSessionFiles({
        sessionId,
        ownerSid: sid,
        files: filesList,
        folders,
      });
      if (!synced) {
        res.status(404).json({ error: 'Interactive terminal session not found.' });
        return;
      }
      res.json({ ok: true, ...synced });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to sync terminal files.',
      });
    }
  });

  app.get('/api/desktop/installer-kit', requireApiSession, buildRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const origin = getAppOrigin(req);
      const rawDeliverable = await buildHcePythonDesktopInstallerKit(origin);
      const deliverable = attachDownloadToken(rawDeliverable, req.hceSession!.sid);
      res.json({ ok: true, deliverable });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Python desktop installer kit.',
      });
    }
  });

  app.post('/api/builds/package', requireApiSession, buildRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as {
        target?: unknown;
        appName?: unknown;
        packageId?: unknown;
        entryPath?: unknown;
        files?: unknown;
      };
      const rawTarget = typeof body?.target === 'string' ? body.target.trim() : 'windows-exe';
      const validTargets: DeliverableTarget[] = [
        'android-apk',
        'windows-exe',
        'desktop-python',
        'macos-dmg',
        'linux-appimage',
        'source-zip',
      ];
      if (!validTargets.includes(rawTarget as DeliverableTarget)) {
        res.status(400).json({ error: `Unsupported build target: ${rawTarget}` });
        return;
      }
      const target = rawTarget as DeliverableTarget;

      const filesMap = new Map<string, string>();
      const addValidatedFile = (rawPath: unknown, content: string): string | null => {
        const checked = validateWorkspaceRelativePath(rawPath);
        if (!checked.ok) return checked.error;
        filesMap.set(checked.path, content);
        return null;
      };

      if (Array.isArray(body?.files)) {
        for (const item of body.files) {
          if (item && typeof item === 'object') {
            const rec = item as { path?: unknown; content?: unknown };
            if (typeof rec.path === 'string' && typeof rec.content === 'string') {
              const pathErr = addValidatedFile(rec.path, rec.content);
              if (pathErr) {
                res.status(400).json({ error: pathErr });
                return;
              }
            }
          }
        }
      } else if (body?.files && typeof body.files === 'object') {
        for (const [k, v] of Object.entries(body.files as Record<string, unknown>)) {
          if (typeof v === 'string') {
            const pathErr = addValidatedFile(k, v);
            if (pathErr) {
              res.status(400).json({ error: pathErr });
              return;
            }
          } else if (v && typeof v === 'object' && typeof (v as { content?: unknown }).content === 'string') {
            const pathErr = addValidatedFile(k, (v as { content: string }).content);
            if (pathErr) {
              res.status(400).json({ error: pathErr });
              return;
            }
          }
        }
      }

      if (filesMap.size === 0) {
        res.status(400).json({ error: 'Workspace has no files to package.' });
        return;
      }

      const result = await buildDeliverablePackage({
        filesMap,
        target,
        appName: typeof body?.appName === 'string' ? body.appName : 'HCE App',
        packageId: typeof body?.packageId === 'string' ? body.packageId : undefined,
        entryPath: typeof body?.entryPath === 'string' ? body.entryPath : undefined,
      });
      if (result.ok && result.deliverable) {
        result.deliverable = attachDownloadToken(result.deliverable, req.hceSession!.sid);
      }
      res.status(result.ok ? 200 : 422).json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Packaging failed.',
      });
    }
  });

  app.get('/api/builds/:buildId/download/:filename', (req, res) => {
    const { buildId, filename } = req.params;
    const ownerSid = buildOwners.get(buildId);
    const bearerPayload = verifySessionToken(extractBearerToken(req));
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const dlPayload = verifyScopedToken(queryToken, 'download');

    const authorizedViaBearer = Boolean(bearerPayload && (!ownerSid || ownerSid === bearerPayload.sid));
    const authorizedViaToken = Boolean(
      dlPayload &&
        dlPayload.buildId === buildId &&
        dlPayload.filename === filename &&
        (!ownerSid || ownerSid === dlPayload.sid)
    );

    if (!authorizedViaBearer && !authorizedViaToken) {
      res.status(401).json({ error: 'Unauthorized download request.' });
      return;
    }

    const safePath = resolveSafeBuildArtifactPath(buildId, filename);
    if (!safePath || !fs.existsSync(safePath)) {
      res.status(404).json({ error: 'Build artifact not found or expired.' });
      return;
    }
    res.download(safePath, path.basename(safePath));
  });

  app.get('/api/updates/check', async (_req, res) => {
    let currentVersion = '1.0.0';
    try {
      const pkgRaw = fs.readFileSync(path.resolve(appRootDir, 'package.json'), 'utf8');
      const pkg = JSON.parse(pkgRaw) as { version?: string };
      if (pkg.version && pkg.version !== '0.0.0') {
        currentVersion = pkg.version;
      }
    } catch {
      // keep default version fallback
    }

    const githubRepo = (process.env.HCE_GITHUB_REPO || '').trim();
    if (githubRepo && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(githubRepo)) {
      try {
        const ghRes = await fetch(`https://api.github.com/repos/${githubRepo}/releases/latest`, {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'Hafiz-Code-Editor',
          },
          signal: AbortSignal.timeout(4500),
        });
        if (ghRes.ok) {
          const release = (await ghRes.json()) as {
            tag_name?: string;
            html_url?: string;
            body?: string;
          };
          const latestVersion = (release.tag_name || '').replace(/^v/i, '') || currentVersion;
          const updateAvailable = isNewerSemver(latestVersion, currentVersion);
          res.json({
            currentVersion,
            latestVersion,
            updateAvailable,
            source: 'release-feed',
            releaseUrl: release.html_url,
            releaseNotes: typeof release.body === 'string' ? release.body.slice(0, 600) : undefined,
          });
          return;
        }
      } catch {
        // fall through to local version state
      }
    }

    res.json({
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      source: 'local',
    });
  });

  // Extensions Marketplace search (Open VSX Registry + curated catalog)
  app.get('/api/extensions/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'All';

    const curatedMatches = EXTENSIONS_MARKETPLACE_CURATED.filter((ext) => {
      if (category !== 'All' && ext.category !== category) return false;
      if (!q) return true;
      const lower = q.toLowerCase();
      return (
        ext.name.toLowerCase().includes(lower) ||
        ext.id.toLowerCase().includes(lower) ||
        ext.publisher.toLowerCase().includes(lower) ||
        ext.description.toLowerCase().includes(lower)
      );
    });

    if (!q) {
      res.json({ extensions: curatedMatches, source: 'curated' });
      return;
    }

    try {
      const apiUrl = `https://open-vsx.org/api/-/search?query=${encodeURIComponent(q)}&size=24`;
      const upstream = await fetch(apiUrl, {
        headers: { Accept: 'application/json', 'User-Agent': 'Hafiz-Code-Editor' },
        signal: AbortSignal.timeout(4500),
      });
      if (!upstream.ok) {
        res.json({ extensions: curatedMatches, source: 'curated-fallback' });
        return;
      }
      const data = (await upstream.json()) as {
        extensions?: Array<{
          namespace?: string;
          name?: string;
          displayName?: string;
          version?: string;
          description?: string;
          downloadCount?: number;
          files?: { icon?: string };
          categories?: string[];
        }>;
      };

      const seen = new Set<string>(curatedMatches.map((e) => e.id.toLowerCase()));
      const remoteItems: ExtensionItem[] = [];
      for (const item of data.extensions ?? []) {
        if (!item.namespace || !item.name) continue;
        const id = `${item.namespace}.${item.name}`;
        if (seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        const mappedCat = inferExtensionCategory(item.categories);
        if (category !== 'All' && mappedCat !== category) continue;
        remoteItems.push({
          id,
          name: item.displayName || item.name,
          publisher: item.namespace,
          version: item.version || '1.0.0',
          category: mappedCat,
          description: item.description || `${item.namespace}.${item.name} from Open VSX Registry.`,
          installed: false,
          enabled: false,
          iconUrl: item.files?.icon,
          downloadCount: item.downloadCount,
          marketplaceUrl: `https://open-vsx.org/extension/${item.namespace}/${item.name}`,
          source: 'marketplace',
        });
      }

      res.json({
        extensions: [...curatedMatches, ...remoteItems],
        source: 'open-vsx',
      });
    } catch {
      res.json({ extensions: curatedMatches, source: 'curated-fallback' });
    }
  });

  // GitHub Authentication (OAuth + PAT)
  app.get('/api/auth/github/config', (_req, res) => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    res.json({
      oauthAvailable: Boolean(clientId && clientSecret),
    });
  });

  app.get('/api/auth/github/url', requireApiSession, authRateLimiter, (req: AuthenticatedRequest, res) => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({
        error: 'GitHub OAuth App is not configured (GITHUB_CLIENT_ID missing). Sign in with a GitHub Personal Access Token instead.',
      });
      return;
    }
    const origin = getAppOrigin(req);
    const redirectUri = `${origin}/auth/callback`;
    const state = issueScopedToken(
      {
        typ: 'oauth_state',
        sid: req.hceSession!.sid,
        nonce: crypto.randomBytes(12).toString('hex'),
      },
      10 * 60_000
    );
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'repo read:user user:email',
      state,
    });
    res.json({
      url: `https://github.com/login/oauth/authorize?${params.toString()}`,
    });
  });

  const handleGitHubOAuthCallback = async (req: express.Request, res: express.Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
        ? req.query.error
        : '';
    const expectedOrigin = getAppOrigin(req);

    const renderCallbackHtml = (payload: Record<string, unknown>) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      const safeTargetOrigin = JSON.stringify(expectedOrigin).replace(/</g, '\\u003c');
      return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>GitHub Sign-In — HCE</title></head>
  <body style="font-family:sans-serif;background:#0d1117;color:#e6edf3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;">
      <p>Completing GitHub authentication...</p>
      <script>
        try {
          if (window.opener) {
            window.opener.postMessage(${safeJson}, ${safeTargetOrigin});
          }
        } catch (e) {}
        window.close();
      </script>
    </div>
  </body>
</html>`;
    };

    const now = Date.now();
    for (const [k, exp] of usedOAuthStateNonces.entries()) {
      if (exp <= now) usedOAuthStateNonces.delete(k);
    }

    const verifiedState = verifyScopedToken(state, 'oauth_state');
    if (!verifiedState || !verifiedState.nonce || usedOAuthStateNonces.has(verifiedState.nonce)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.status(400).send(
        renderCallbackHtml({
          type: 'HCE_GITHUB_AUTH_ERROR',
          error: 'Invalid or expired OAuth state parameter. Please try signing in again.',
        })
      );
      return;
    }
    usedOAuthStateNonces.set(verifiedState.nonce, verifiedState.exp);

    if (oauthError || !code) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(renderCallbackHtml({ type: 'HCE_GITHUB_AUTH_ERROR', error: oauthError || 'GitHub authorization cancelled.' }));
      return;
    }

    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(renderCallbackHtml({ type: 'HCE_GITHUB_AUTH_ERROR', error: 'GitHub OAuth credentials missing on server.' }));
      return;
    }

    try {
      const origin = getAppOrigin(req);
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: `${origin}/auth/callback`,
        }),
      });
      const tokenData = (await tokenRes.json()) as { access_token?: string; error_description?: string };
      if (!tokenData.access_token) {
        throw new Error(tokenData.error_description || 'Failed to exchange OAuth code for token.');
      }
      const user = await verifyGitHubToken(tokenData.access_token);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        renderCallbackHtml({
          type: 'HCE_GITHUB_AUTH',
          account: {
            ...user,
            token: tokenData.access_token,
            authMethod: 'oauth',
          },
        })
      );
    } catch (err) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        renderCallbackHtml({
          type: 'HCE_GITHUB_AUTH_ERROR',
          error: err instanceof Error ? err.message : 'GitHub OAuth error.',
        })
      );
    }
  };

  app.get('/auth/callback', handleGitHubOAuthCallback);
  app.get('/auth/callback/', handleGitHubOAuthCallback);

  app.post('/api/git/auth/verify', requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body as { token?: unknown };
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      const user = await verifyGitHubToken(token);
      res.json({
        account: {
          ...user,
          token,
          authMethod: 'pat',
        },
      });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'GitHub token verification failed.',
      });
    }
  });

  app.post('/api/git/repos', requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body as { token?: unknown };
      const githubTokenHeader = req.headers['x-github-token'];
      const token =
        (typeof body?.token === 'string' ? body.token.trim() : '') ||
        (typeof githubTokenHeader === 'string' ? githubTokenHeader.trim() : '');
      const repos = await listGitHubRepositories(token);
      res.json({ repos });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Unable to list GitHub repositories.',
      });
    }
  });

  app.post('/api/preview/sync', requireApiSession, execRateLimiter, (req: AuthenticatedRequest, res) => {
    try {
      prunePreviewSessions();
      const body = req.body as {
        previewId?: unknown;
        replace?: boolean;
        files?: Array<{ path: string; content: string }> | Record<string, string>;
      };

      const requestedId =
        typeof body?.previewId === 'string' && /^[a-f0-9]{16,32}$/.test(body.previewId.trim())
          ? body.previewId.trim()
          : '';
      const existingSess = requestedId ? previewSessions.get(requestedId) : undefined;
      const canReuse = Boolean(existingSess && existingSess.ownerSid === req.hceSession!.sid);
      const previewId = canReuse ? existingSess!.id : crypto.randomBytes(12).toString('hex');
      const session: IsolatedPreviewSession =
        canReuse && body?.replace !== false
          ? { id: previewId, ownerSid: req.hceSession!.sid, files: new Map(), updatedAt: Date.now() }
          : canReuse
            ? existingSess!
            : { id: previewId, ownerSid: req.hceSession!.sid, files: new Map(), updatedAt: Date.now() };

      const entriesToSet: Array<[string, string]> = [];
      if (Array.isArray(body?.files)) {
        for (const f of body.files) {
          if (f && typeof f.path === 'string' && typeof f.content === 'string') {
            entriesToSet.push([f.path, f.content]);
          }
        }
      } else if (body?.files && typeof body.files === 'object') {
        for (const [k, v] of Object.entries(body.files)) {
          if (typeof v === 'string') {
            entriesToSet.push([k, v]);
          }
        }
      }

      let totalBytes = 0;
      for (const content of session.files.values()) {
        totalBytes += Buffer.byteLength(content, 'utf8');
      }

      for (const [rawPath, content] of entriesToSet) {
        const checked = validateWorkspaceRelativePath(rawPath);
        if (!checked.ok) {
          res.status(400).json({ error: `Invalid preview file path: ${checked.error}` });
          return;
        }
        if (session.files.size >= MAX_PREVIEW_FILES && !session.files.has(checked.path)) {
          res.status(400).json({ error: `Preview file limit (${MAX_PREVIEW_FILES}) exceeded.` });
          return;
        }
        const prev = session.files.get(checked.path);
        const nextBytes =
          totalBytes -
          (prev !== undefined ? Buffer.byteLength(prev, 'utf8') : 0) +
          Buffer.byteLength(content, 'utf8');
        if (nextBytes > MAX_PREVIEW_TOTAL_BYTES) {
          res.status(413).json({ error: 'Preview session size limit exceeded.' });
          return;
        }
        totalBytes = nextBytes;
        session.files.set(checked.path, content);
      }

      session.updatedAt = Date.now();
      previewSessions.set(previewId, session);
      const previewToken = issueScopedToken({
        typ: 'preview',
        sid: req.hceSession!.sid,
        previewId,
      });
      res.json({ ok: true, previewId, previewToken, count: session.files.size });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to sync preview files.' });
    }
  });

  function extractPreviewAccess(req: AuthenticatedRequest): { previewId?: string; sid?: string } | null {
    const bearer = verifySessionToken(extractBearerToken(req));
    if (bearer) {
      return { sid: bearer.sid };
    }
    const headerToken = typeof req.headers['x-hce-preview-token'] === 'string' ? req.headers['x-hce-preview-token'] : '';
    const queryToken = typeof req.query.pt === 'string' ? req.query.pt : '';
    let refererToken = '';
    if (typeof req.headers.referer === 'string' && req.headers.referer.trim()) {
      try {
        const refUrl = new URL(req.headers.referer);
        const reqHost = req.get('host');
        if (!reqHost || refUrl.host === reqHost) {
          refererToken = refUrl.searchParams.get('pt') || '';
        }
      } catch {
        // ignore invalid referer
      }
    }
    const candidate = headerToken || queryToken || refererToken;
    const verified = verifyScopedToken(candidate, 'preview');
    if (!verified || !verified.previewId) return null;
    const sess = previewSessions.get(verified.previewId);
    if (!sess || sess.ownerSid !== verified.sid) return null;
    return { previewId: verified.previewId, sid: verified.sid };
  }

  function requirePreviewOrApiSession(
    req: AuthenticatedRequest,
    res: express.Response,
    next: express.NextFunction
  ): void {
    const access = extractPreviewAccess(req);
    if (!access) {
      res.status(401).json({ error: 'Authentication required. Missing or expired session or preview token.' });
      return;
    }
    req.hceSession = {
      typ: 'session',
      sid: access.sid || 'preview',
      iat: Date.now(),
      exp: Date.now() + 60_000,
    };
    next();
  }

  async function handlePreviewAiRequest(req: express.Request, res: express.Response) {
    try {
      const parsed = extractAiPromptPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }

      const shariahCheck = checkShariahCompliance(parsed.userPrompt);
      if (!shariahCheck.allowed) {
        res.status(403).json({
          error: shariahCheck.reason ?? 'Request declined due to Islamic Law (Shariah) compliance.',
        });
        return;
      }

      const result = await generateWithProviderRouting({
        customGeminiClient: options.aiClientFactory ? resolveAiClient() : null,
        forceInjectedGeminiClient: Boolean(options.aiClientFactory),
        envOptions: { appRootDir, userDataDir, cwd: process.cwd() },
        contents: parsed.contents,
        systemInstruction: parsed.systemInstruction,
        tools: undefined,
        needsTools: false,
        reasoning: parsed.reasoning,
        mode: 'ask',
      });

      const answerText = (result.response.text ?? '').trim();
      if (!answerText) {
        res.status(502).json({
          error: 'AI returned an empty response. Please try rephrasing your question.',
        });
        return;
      }

      res.json(formatPreviewAiResponse(answerText, result.model.label));
    } catch (err) {
      if (err instanceof AiProviderRoutingError) {
        res.status(err.statusCode).json({ error: redactProviderSecrets(err.message) });
        return;
      }
      const parsedErr = parseGeminiError(err);
      const statusCode =
        parsedErr.status && parsedErr.status >= 400 && parsedErr.status < 600
          ? parsedErr.status
          : 500;
      console.error('[HCE Preview AI Gateway Error]', redactProviderSecrets(String(err)));
      res.status(statusCode).json({ error: redactProviderSecrets(parsedErr.message) });
    }
  }

  app.post(
    [
      '/api/ai',
      '/api/ai/*',
      '/api/gemini',
      '/api/gemini/*',
      '/api/chat',
      '/api/ask',
      '/api/homework',
      '/api/homework/*',
      '/api/tutor',
      '/api/tutor/*',
      '/api/preview/*',
    ],
    requirePreviewOrApiSession,
    aiRateLimiter,
    handlePreviewAiRequest
  );

  app.get('/api/preview-snap/:snapId/*', (req, res) => {
    const params = req.params as Record<string, string>;
    const snapId = params.snapId || '';
    const stToken = typeof req.query.st === 'string' ? req.query.st : '';
    if (!verifySnapshotToken(snapId, stToken)) {
      res.status(401).send('Unauthorized snapshot access.');
      return;
    }
    const subpath = params[0] || 'index.html';
    const checkedPath = validateWorkspaceRelativePath(subpath, { allowEmpty: true, allowDotDir: true });
    if (!checkedPath.ok) {
      res.status(400).send('Invalid snapshot file path.');
      return;
    }
    const cleanPath = checkedPath.path || 'index.html';
    const content = getSnapshotFile(snapId, cleanPath);
    if (content === undefined) {
      res.status(404).send('Snapshot not found.');
      return;
    }
    res.setHeader('Content-Type', getPreviewMimeType(cleanPath));
    res.send(content);
  });

  app.get('/api/agent/screenshots/:shotId', (req, res) => {
    const shotId = (req.params.shotId || '').trim();
    const token = typeof req.query.token === 'string' ? req.query.token : '';
    const verified = verifyScopedToken(token, 'screenshot');
    const artifact = getCapturedScreenshot(shotId);
    if (!verified || !artifact || verified.shotId !== shotId || verified.sid !== artifact.ownerSid) {
      res.status(401).send('Unauthorized screenshot access.');
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'no-store');
    res.send(artifact.pngBuffer);
  });

  const serveIsolatedPreviewSession = (
    req: AuthenticatedRequest,
    res: express.Response,
    previewId: string,
    rawSubpath: string
  ) => {
    if (!/^[a-f0-9]{16,32}$/.test(previewId)) {
      res.status(400).send('Invalid preview session ID.');
      return;
    }
    const session = previewSessions.get(previewId);
    if (!session) {
      res.status(404).send('Preview session not found or expired.');
      return;
    }

    const queryPt = typeof req.query.pt === 'string' ? req.query.pt : '';
    const ptPayload = verifyScopedToken(queryPt, 'preview');
    const bearerPayload = verifySessionToken(extractBearerToken(req));
    const accessFromRefOrHeader = extractPreviewAccess(req);
    const authorized =
      Boolean(ptPayload && ptPayload.previewId === previewId && ptPayload.sid === session.ownerSid) ||
      Boolean(bearerPayload && bearerPayload.sid === session.ownerSid) ||
      Boolean(
        accessFromRefOrHeader &&
          accessFromRefOrHeader.previewId === previewId &&
          accessFromRefOrHeader.sid === session.ownerSid
      );

    if (!authorized) {
      res.status(401).send('Unauthorized preview session access.');
      return;
    }

    const checked = validateWorkspaceRelativePath(rawSubpath, { allowEmpty: true, allowDotDir: true });
    if (!checked.ok) {
      res.status(400).send('Invalid preview path.');
      return;
    }
    const cleanPath = checked.path || 'index.html';
    session.updatedAt = Date.now();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'same-origin');

    const content = session.files.get(cleanPath) ?? session.files.get(`public/${cleanPath}`);
    if (content !== undefined) {
      res.setHeader('Content-Type', getPreviewMimeType(cleanPath));
      res.send(content);
      return;
    }

    const fallbackHtml = session.files.get('index.html') ?? session.files.get('public/index.html');
    if (fallbackHtml !== undefined && (cleanPath === 'index.html' || !path.extname(cleanPath))) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(fallbackHtml);
      return;
    }

    res.status(404).send(`
      <html>
        <head><title>HCE Live Server - 404 Not Found</title></head>
        <body style="font-family:sans-serif;padding:40px;background:#1e1e1e;color:#d4d4d4;">
          <h2 style="color:#f87171;">HCE Live Server: File Not Found</h2>
          <p>Could not find file: <code>${escapeHtmlText(cleanPath)}</code></p>
          <p>Make sure you have created an <code>index.html</code> file or selected the correct preview page in Hafiz Code Editor.</p>
        </body>
      </html>
    `);
  };

  app.get('/api/preview/s/:previewId', (req: AuthenticatedRequest, res) => {
    serveIsolatedPreviewSession(req, res, req.params.previewId || '', 'index.html');
  });

  app.get('/api/preview/s/:previewId/*', (req: AuthenticatedRequest, res) => {
    const params = req.params as Record<string, string>;
    serveIsolatedPreviewSession(req, res, params.previewId || '', params[0] || 'index.html');
  });

  app.get('/api/preview/*', (req: AuthenticatedRequest, res) => {
    const access = extractPreviewAccess(req);
    if (!access) {
      res.status(401).send('Authentication required for live preview.');
      return;
    }
    const params = req.params as Record<string, string>;
    if (access.previewId) {
      serveIsolatedPreviewSession(req, res, access.previewId, params[0] || 'index.html');
      return;
    }
    res.status(404).send('Use an isolated preview session URL (/api/preview/s/<previewId>/...).');
  });

  app.post('/api/git/clone', requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body as { repoUrl?: unknown; branch?: unknown; token?: unknown };
      const repoUrl = typeof body?.repoUrl === 'string' ? body.repoUrl : '';
      const branch = typeof body?.branch === 'string' ? body.branch : undefined;
      const token = typeof body?.token === 'string' ? body.token : undefined;
      if (!repoUrl.trim()) {
        res.status(400).json({ error: 'Repository URL or owner/repo is required.' });
        return;
      }
      const cloned = await cloneGitHubRepository(repoUrl, branch, token);
      res.json(cloned);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to clone repository.';
      const status =
        message.includes('HTTPS') ||
        message.includes('github.com') ||
        message.includes('Invalid') ||
        message.includes('valid GitHub') ||
        message.includes('unsupported') ||
        message.includes('include both')
          ? 400
          : 422;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/git/pull', requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body as {
        repoUrl?: unknown;
        branch?: unknown;
        token?: unknown;
        files?: unknown;
      };
      const repoUrl = typeof body?.repoUrl === 'string' ? body.repoUrl : '';
      const branch = typeof body?.branch === 'string' ? body.branch : undefined;
      const token = typeof body?.token === 'string' ? body.token : undefined;
      if (!repoUrl.trim()) {
        res.status(400).json({ error: 'Connected GitHub repository URL is required to pull.' });
        return;
      }
      const existingFiles: Record<
        string,
        { path: string; content: string; originalContent: string }
      > = {};
      if (body?.files && typeof body.files === 'object' && !Array.isArray(body.files)) {
        for (const [key, val] of Object.entries(body.files as Record<string, unknown>)) {
          if (val && typeof val === 'object') {
            const v = val as { path?: unknown; content?: unknown; originalContent?: unknown };
            if (typeof v.content === 'string') {
              const rawPath = typeof v.path === 'string' ? v.path : key;
              const checked = validateWorkspaceRelativePath(rawPath);
              if (!checked.ok) {
                res.status(400).json({ error: `Invalid file path: ${checked.error}` });
                return;
              }
              existingFiles[checked.path] = {
                path: checked.path,
                content: v.content,
                originalContent:
                  typeof v.originalContent === 'string' ? v.originalContent : v.content,
              };
            }
          }
        }
      }
      const pulled = await pullGitHubRepository({
        repoUrl,
        branch,
        token,
        existingFiles,
      });
      res.json(pulled);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to pull repository.';
      const status =
        message.includes('HTTPS') ||
        message.includes('github.com') ||
        message.includes('Invalid') ||
        message.includes('unsupported')
          ? 400
          : 422;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/git/push', requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body as {
        repoUrl?: unknown;
        branch?: unknown;
        token?: unknown;
        commitMessage?: unknown;
        authorName?: unknown;
        authorEmail?: unknown;
        files?: unknown;
      };
      const repoUrl = typeof body?.repoUrl === 'string' ? body.repoUrl : '';
      const branch = typeof body?.branch === 'string' ? body.branch : undefined;
      const token = typeof body?.token === 'string' ? body.token : '';
      const commitMessage = typeof body?.commitMessage === 'string' ? body.commitMessage : '';
      const authorName = typeof body?.authorName === 'string' ? body.authorName : undefined;
      const authorEmail = typeof body?.authorEmail === 'string' ? body.authorEmail : undefined;

      if (!repoUrl.trim()) {
        res.status(400).json({ error: 'GitHub repository URL is required to push.' });
        return;
      }
      if (!token.trim()) {
        res.status(401).json({ error: 'Please sign in to GitHub before pushing.' });
        return;
      }

      const filesList: Array<{ path: string; content: string }> = [];
      const rawFiles = body?.files;
      const entries = Array.isArray(rawFiles)
        ? rawFiles
        : rawFiles && typeof rawFiles === 'object'
          ? Object.values(rawFiles as Record<string, unknown>)
          : [];
      for (const item of entries) {
        if (item && typeof item === 'object') {
          const f = item as { path?: unknown; content?: unknown };
          if (typeof f.path === 'string' && typeof f.content === 'string') {
            const checked = validateWorkspaceRelativePath(f.path);
            if (!checked.ok) {
              res.status(400).json({ error: `Invalid file path: ${checked.error}` });
              return;
            }
            filesList.push({ path: checked.path, content: f.content });
          }
        }
      }

      const pushed = await pushGitHubRepository({
        repoUrl,
        branch,
        token,
        commitMessage,
        authorName,
        authorEmail,
        files: filesList,
      });
      res.json(pushed);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to push repository.';
      const status =
        message.includes('sign in') || message.includes('rejected')
          ? 401
          : message.includes('HTTPS') || message.includes('github.com') || message.includes('Invalid')
            ? 400
            : 422;
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/terminal/exec', requireApiSession, execRateLimiter, async (req: AuthenticatedRequest, res) => {
    const wantsStream = req.body?.stream === true;
    let streamStarted = false;
    const sendStreamEvent = (payload: Record<string, unknown>) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    try {
      const body = req.body as {
        sessionId?: unknown;
        workspaceName?: unknown;
        command?: unknown;
        cwd?: unknown;
        files?: unknown;
        folders?: unknown;
        gitContext?: unknown;
        timeoutMs?: unknown;
        stream?: unknown;
      };
      const command = typeof body?.command === 'string' ? body.command.trim() : '';
      if (!command) {
        res.status(400).json({ error: 'Command cannot be empty.' });
        return;
      }
      const clientSessionId =
        typeof body?.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : 'default';
      const sessionId = `${req.hceSession!.sid}:${clientSessionId}`;
      const workspaceName =
        typeof body?.workspaceName === 'string' && body.workspaceName.trim()
          ? body.workspaceName.trim()
          : 'workspace';
      const rawCwd = typeof body?.cwd === 'string' ? body.cwd : '';
      const checkedCwd = validateWorkspaceRelativePath(rawCwd, { allowEmpty: true, allowDotDir: true });
      if (!checkedCwd.ok) {
        res.status(400).json({ error: `Invalid cwd: ${checkedCwd.error}` });
        return;
      }
      const cwd = checkedCwd.path;

      const rawFiles = body?.files;
      const filesList: Array<{ path: string; content: string }> = [];
      const originalContents: Record<string, string> = {};
      const entries = Array.isArray(rawFiles)
        ? rawFiles
        : rawFiles && typeof rawFiles === 'object'
          ? Object.values(rawFiles as Record<string, unknown>)
          : [];
      for (const item of entries) {
        if (item && typeof item === 'object') {
          const f = item as { path?: unknown; content?: unknown; originalContent?: unknown };
          if (typeof f.path === 'string' && typeof f.content === 'string') {
            const checkedFile = validateWorkspaceRelativePath(f.path);
            if (!checkedFile.ok) {
              res.status(400).json({ error: `Invalid file path: ${checkedFile.error}` });
              return;
            }
            filesList.push({ path: checkedFile.path, content: f.content });
            originalContents[checkedFile.path] =
              typeof f.originalContent === 'string' ? f.originalContent : f.content;
          }
        }
      }
      const folders: string[] = [];
      if (Array.isArray(body?.folders)) {
        for (const f of body.folders) {
          if (typeof f === 'string') {
            const checkedFolder = validateWorkspaceRelativePath(f, { allowEmpty: true });
            if (!checkedFolder.ok) {
              res.status(400).json({ error: `Invalid folder path: ${checkedFolder.error}` });
              return;
            }
            if (checkedFolder.path) folders.push(checkedFolder.path);
          }
        }
      }
      let gitContext:
        | {
            repoUrl: string;
            branch?: string;
            token?: string;
            authorName?: string;
            authorEmail?: string;
            stagedPaths?: string[];
            commits?: Array<{ message: string; timestamp: number; commitHash?: string }>;
            originalContents?: Record<string, string>;
          }
        | undefined;
      if (body?.gitContext && typeof body.gitContext === 'object') {
        const gc = body.gitContext as {
          repoUrl?: unknown;
          branch?: unknown;
          token?: unknown;
          authorName?: unknown;
          authorEmail?: unknown;
          stagedPaths?: unknown;
          commits?: unknown;
        };
        const repoUrl = typeof gc.repoUrl === 'string' ? gc.repoUrl.trim() : '';
        const token = typeof gc.token === 'string' && gc.token.trim() ? gc.token.trim() : undefined;
        const stagedPaths = Array.isArray(gc.stagedPaths)
          ? gc.stagedPaths.filter((p): p is string => typeof p === 'string')
          : undefined;
        const commits = Array.isArray(gc.commits)
          ? gc.commits
              .filter((c): c is { message: string; timestamp: number; commitHash?: string } =>
                Boolean(c && typeof c === 'object' && typeof (c as { message?: unknown }).message === 'string')
              )
          : undefined;
        gitContext = {
          repoUrl,
          branch: typeof gc.branch === 'string' ? gc.branch : undefined,
          token,
          authorName: typeof gc.authorName === 'string' ? gc.authorName : undefined,
          authorEmail: typeof gc.authorEmail === 'string' ? gc.authorEmail : undefined,
          stagedPaths,
          commits,
          originalContents,
        };
      }

      const timeoutMs =
        typeof body?.timeoutMs === 'number' && Number.isFinite(body.timeoutMs)
          ? body.timeoutMs
          : undefined;
      const shellId =
        typeof (body as { shellId?: unknown })?.shellId === 'string'
          ? ((body as { shellId: string }).shellId as ShellId)
          : undefined;
      const requestedLocalRoot =
        typeof (body as { localWorkspaceRoot?: unknown })?.localWorkspaceRoot === 'string' &&
        canBindLocalWorkspace(req)
          ? (body as { localWorkspaceRoot: string }).localWorkspaceRoot.trim()
          : undefined;
      const effectiveLocalRoot =
        requestedLocalRoot || resolveAuthorizedLocalRoot(req, req.hceSession!.sid);

      if (wantsStream) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders?.();
        res.setTimeout?.(0);
        streamStarted = true;
      }

      const isAgentCall = clientSessionId.startsWith('agent-');
      const result = await runWorkspaceCommand({
        sessionId,
        workspaceName,
        command,
        cwd,
        files: filesList,
        folders,
        localWorkspaceRoot: effectiveLocalRoot,
        shellId,
        timeoutMs,
        gitContext,
        callerContext: isAgentCall ? 'agent' : 'human',
        callbacks: wantsStream
          ? {
              onStdout: (chunk) => sendStreamEvent({ type: 'stdout', data: chunk }),
              onStderr: (chunk) => sendStreamEvent({ type: 'stderr', data: chunk }),
            }
          : undefined,
      });

      if (wantsStream) {
        sendStreamEvent({ type: 'done', result });
        res.end();
      } else {
        res.json(result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Terminal execution failed.';
      if (streamStarted && !res.writableEnded) {
        sendStreamEvent({ type: 'error', error: message });
        res.end();
      } else {
        res.status(400).json({ error: message });
      }
    }
  });

  app.post('/api/terminal/kill', requireApiSession, execRateLimiter, async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as { sessionId?: unknown } | undefined;
      const clientSessionId =
        typeof body?.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : 'default';
      const scopedSessionId = `${req.hceSession!.sid}:${clientSessionId}`;
      const outcome = await killWorkspaceProcess(scopedSessionId);
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to stop running terminal process.',
      });
    }
  });

  app.post('/api/agent/transcribe', requireApiSession, aiRateLimiter, async (req, res) => {
    try {
      const body = req.body as { audioBase64?: unknown; mimeType?: unknown };
      const audioBase64 = typeof body?.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      const mimeType = typeof body?.mimeType === 'string' && body.mimeType.trim()
        ? body.mimeType.trim()
        : 'audio/webm';
      if (!audioBase64) {
        res.status(400).json({ error: 'Audio data is required.' });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error:
            'GEMINI_API_KEY is missing or unconfigured. Add it in HCE Settings -> AI & Backend Configuration or set GEMINI_API_KEY in your .env file.',
        });
        return;
      }
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-transcribe',
        contents: {
          parts: [
            { inlineData: { mimeType, data: audioBase64 } },
            { text: 'Transcribe this spoken coding prompt accurately into plain text.' },
          ],
        },
      });
      res.json({ text: (response.text ?? '').trim() });
    } catch (err) {
      const parsed = parseGeminiError(err);
      res.status(500).json({ error: parsed.message });
    }
  });

  app.post('/api/agent/inline-completion', requireApiSession, aiRateLimiter, async (req, res) => {
    try {
      const body = req.body as {
        filePath?: unknown;
        language?: unknown;
        prefix?: unknown;
        suffix?: unknown;
        workspaceSummary?: unknown;
      };
      const filePath = typeof body?.filePath === 'string' ? body.filePath : 'untitled.ts';
      const language = typeof body?.language === 'string' ? body.language : 'typescript';
      const prefix = typeof body?.prefix === 'string' ? body.prefix : '';
      const suffix = typeof body?.suffix === 'string' ? body.suffix : '';
      const workspaceSummary =
        typeof body?.workspaceSummary === 'string' ? body.workspaceSummary : undefined;

      if (!prefix.trim() && !suffix.trim()) {
        res.json({ completion: '' });
        return;
      }

      const envOptions = { appRootDir, userDataDir, cwd: process.cwd() };
      const providerSnapshot = getAllAiProviderConfigStatus(envOptions);
      const hasAnyProvider =
        Boolean(options.aiClientFactory) ||
        Object.values(providerSnapshot.providers).some((p) => p.configured);
      if (!hasAnyProvider) {
        res.json({ completion: '' });
        return;
      }

      const { systemInstruction, userPrompt } = buildInlineCompletionPrompt({
        filePath,
        language,
        prefix,
        suffix,
        workspaceSummary,
      });

      const result = await generateWithProviderRouting({
        customGeminiClient: options.aiClientFactory ? resolveAiClient() : null,
        forceInjectedGeminiClient: Boolean(options.aiClientFactory),
        envOptions,
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        systemInstruction,
        tools: undefined,
        needsTools: false,
        reasoning: 'fast',
        mode: 'ask',
        backoffMs: 250,
        maxPasses: 1,
      });

      const rawText = result.response.text ?? '';
      const completion = cleanInlineCompletionOutput(rawText, prefix, suffix);
      res.json({
        completion,
        modelUsed: result.model.label,
      });
    } catch (err) {
      if (err instanceof AiProviderRoutingError) {
        res.status(err.statusCode).json({
          completion: '',
          error: redactProviderSecrets(err.message),
        });
        return;
      }
      const parsed = parseGeminiError(err);
      res.status(parsed.status && parsed.status >= 400 && parsed.status < 600 ? parsed.status : 503).json({
        completion: '',
        error: redactProviderSecrets(parsed.message),
      });
    }
  });

  app.post('/api/agent/chat', requireApiSession, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
    const wantsStream = req.body?.stream !== false;
    let streamStarted = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Partial<AgentChatRequest>;
    const requestId =
      typeof rawBody.requestId === 'string' && rawBody.requestId.trim()
        ? rawBody.requestId.trim()
        : `req-${crypto.randomBytes(6).toString('hex')}`;
    const abortController = new AbortController();
    const envOptions = { appRootDir, userDataDir, cwd: process.cwd() };
    const initialWorkspaceName =
      typeof rawBody.workspace?.name === 'string' ? rawBody.workspace.name : 'workspace';
    const activeRun: ActiveAgentRun = {
      requestId,
      sid: req.hceSession!.sid,
      abortController,
      cancelled: false,
      sandboxSid: resolveAgentSandboxSessionId(
        req.hceSession!.sid,
        initialWorkspaceName,
        Boolean(rawBody.buildMode)
      ),
      cancel: (reason = 'user_cancelled') => {
        if (activeRun.cancelled) return;
        activeRun.cancelled = true;
        activeRun.cancelReason = reason;
        if (!abortController.signal.aborted) {
          abortController.abort(new Error('Operation cancelled by user.'));
        }
        void killWorkspaceProcess(activeRun.sandboxSid).catch(() => undefined);
      },
    };
    activeAgentRuns.set(requestId, activeRun);
    res.on('close', () => {
      if (!res.writableEnded) {
        activeRun.cancel('client_disconnected');
      }
    });

    const sendEvent = (payload: Record<string, unknown>) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    const body = rawBody;
    let traces: TraceStep[] = [];
    let proposals: StagedProposal[] = [];
    let executionEvents: AgentExecutionEvent[] = [];
    let executionChecklist: Array<{
      id: string;
      label: string;
      status: 'pending' | 'in_progress' | 'completed' | 'failed';
    }> = [];
    let deliverables: BuildDeliverableMeta[] = [];
    let capturedScreenshots: SerializedScreenshotArtifact[] = [];
    let activeModelLabel = DEFAULT_GEMINI_MODEL_LABEL;
    let requestStartedAt = Date.now();
    let suggestedWorkspaceName = '';
    let buildMode = Boolean(rawBody.buildMode);
    let ledger: AgentTaskLedger | null = null;
    let progressTracker: MilestoneProgressTracker | null = null;
    let workspace: IncomingWorkspace = { name: '', folders: [], files: [] };

    try {
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) {
        res.status(400).json({ error: 'Prompt cannot be empty.' });
        return;
      }
      if (!body.workspace || !Array.isArray(body.workspace.files)) {
        res.status(400).json({ error: 'Workspace context is required.' });
        return;
      }

      // Islamic Law (Shariah) compliance pre-check
      const shariahCheck = checkShariahCompliance(prompt);
      if (!shariahCheck.allowed) {
        if (wantsStream) {
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-transform');
          res.flushHeaders?.();
          sendEvent({
            type: 'done',
            reply: shariahCheck.reason,
            modelUsed: 'HCE Policy Guard',
            traces: [],
            proposals: [],
          });
          res.end();
        } else {
          res.json({
            reply: shariahCheck.reason,
            modelUsed: 'HCE Policy Guard',
            traces: [],
            proposals: [],
          });
        }
        return;
      }

      const injectedAi = options.aiClientFactory ? resolveAiClient() : null;
      const providerSnapshot = getAllAiProviderConfigStatus(envOptions);
      const hasAnyConfiguredProvider =
        Boolean(options.aiClientFactory && injectedAi) ||
        Object.values(providerSnapshot.providers).some((p) => p.configured);
      if (!hasAnyConfiguredProvider) {
        res.status(500).json({
          error:
            'No AI provider credentials configured. Open HCE Settings -> AI & Backend Configuration to save OpenRouter, Groq, Cloudflare Workers AI, or Google Gemini credentials.',
        });
        return;
      }

      if (wantsStream) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders?.();
        streamStarted = true;
        sendEvent({ type: 'status', message: 'Analyzing request & workspace...', step: 0, requestId });
        heartbeatTimer = setInterval(() => {
          sendEvent({ type: 'heartbeat', ts: Date.now() });
        }, 8000);
      }

      res.setTimeout?.(0);

      const mode = 'agent' as const;
      buildMode = Boolean(body.buildMode);
      const reasoning = 'deep' as const;
      const providerOverride =
        body.providerOverride === 'auto' ||
        (typeof body.providerOverride === 'string' && isAiProviderId(body.providerOverride))
          ? body.providerOverride
          : undefined;
      const modelOverride =
        typeof body.modelOverride === 'string' && body.modelOverride.trim() && body.modelOverride.trim() !== 'auto'
          ? body.modelOverride.trim()
      workspace = {
        name: typeof body.workspace.name === 'string' ? body.workspace.name : '',
        folders: Array.isArray(body.workspace.folders) ? body.workspace.folders : [],
        files: Array.isArray(body.workspace.files) ? body.workspace.files : [],
      };
      requestStartedAt = Date.now();
      const startedWithEmptyWorkspace =
        !workspace.name.trim() && workspace.files.length === 0;
      const buildIntent = detectProjectBuildIntent(prompt);
      const enforcePlanningLoops = !buildMode && requiresStructuredPlanningLoop(prompt);
      const planManager = new IterativePlanManager();
      let proposalSeq = 0;
      const nextProposalId = () => `prop-${Date.now()}-${++proposalSeq}`;

      for (const f of workspace.files) {
        const checked = validateWorkspaceRelativePath(f.path);
        if (!checked.ok) {
          res.status(400).json({ error: `Invalid workspace file path: ${checked.error}` });
          return;
        }
      }
      for (const fld of workspace.folders ?? []) {
        const checkedFld = validateWorkspaceRelativePath(fld, { allowEmpty: true });
        if (!checkedFld.ok) {
          res.status(400).json({ error: `Invalid workspace folder path: ${checkedFld.error}` });
          return;
        }
      }

      const fileMap = new Map<string, IncomingWorkspaceFile>();
      for (const f of workspace.files) {
        fileMap.set(f.path, f);
      }

      traces = [];
      proposals = [];
      executionEvents = [];
      progressTracker = new MilestoneProgressTracker();
      const recentBuildLogs: string[] = [];
      let latestDiagnostics: CompilerDiagnosticItem[] = [];
      executionChecklist = [];
      deliverables = [];
      capturedScreenshots = [];
      ledger = new AgentTaskLedger(prompt);
      let buildFailureLoops = 0;
      suggestedWorkspaceName = '';
      let workspaceRootAlias = '';
      const stripRedundantRootPrefix = (cleanPath: string): string => {
        if (!workspaceRootAlias) return cleanPath;
        if (cleanPath.startsWith(`${workspaceRootAlias}/`)) {
          const stripped = cleanPath.slice(workspaceRootAlias.length + 1);
          if (stripped && !fileMap.has(cleanPath)) {
            return stripped;
          }
        }
        return cleanPath;
      };
      let lastVerifyPassed = false;
      let lastVerifyAfterFinalEdit = false;
      let lastLaunchedUrl = '';
      let hasCapturedScreenshot = false;
      let hasInspectedScreenshot = false;
      let unresolvedVisualDefects = 0;
      let nudgesUsed = 0;
      let readFilesCount = (body.contextFiles ?? []).length;
      let hasPlan = false;
      let eventSeq = 0;
      let toolExecutionsCount = 0;
      let lastStepHadModelProse = false;

      const getMergedWorkspaceMap = () =>
        applyStagedChangesToVirtualMap(workspace.files, proposals);

      const getMergedWorkspaceFolders = () => {
        const set = new Set(workspace.folders);
        for (const p of proposals) {
          if (p.action === 'create_folder' && !p.isWorkspaceRoot && p.path) {
            set.add(p.path.replace(/^\/+|\/+$/g, ''));
          }
        }
        for (const key of getMergedWorkspaceMap().keys()) {
          const parts = key.split('/');
          for (let i = 1; i < parts.length; i++) {
            set.add(parts.slice(0, i).join('/'));
          }
        }
        return Array.from(set);
      };

      const getAgentSandboxSid = () => {
        const sid = resolveAgentSandboxSessionId(
          req.hceSession!.sid,
          suggestedWorkspaceName || workspace.name || 'workspace',
          buildMode
        );
        activeRun.sandboxSid = sid;
        return sid;
      };

      const pushTrace = (tool: string, summary: string) => {
        const trace: TraceStep = {
          id: `trace-${traces.length + 1}`,
          tool,
          summary,
        };
        traces.push(trace);
        sendEvent({ type: 'trace', trace });
      };

      const pushExecutionEvent = (params: {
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
        diagnostics?: Array<
          | { path?: string; line?: number; message: string; severity?: string }
          | CompilerDiagnosticItem
        >;
        proposalId?: string;
        additions?: number;
        deletions?: number;
        formatterUsed?: string;
      }) => {
        const normalizedDiagnostics = params.diagnostics?.map((d) =>
          'error_message' in d
            ? {
                path: d.file_path,
                line: d.line_number,
                message: d.error_message,
                severity: d.severity,
              }
            : d
        );
        const event: AgentExecutionEvent = {
          id: `evt-${Date.now()}-${++eventSeq}`,
          timestamp: Date.now(),
          ...params,
          diagnostics: normalizedDiagnostics,
          output: params.output ? params.output.slice(0, 12_000) : undefined,
        };
        executionEvents.push(event);
        sendEvent({ type: 'execution_event', event });

        const milestoneUpdate = progressTracker!.recordExecutionMilestone({
          category: event.category,
          status: event.status,
          title: event.title,
          detail: event.detail,
          hasModelSpokenThisStep: lastStepHadModelProse,
        });
        if (milestoneUpdate) {
          sendEvent({ type: 'progress', update: milestoneUpdate });
        }
      };

      const upsertFileProposal = (
        filePath: string,
        nextContent: string,
        rationale: string,
        formatterUsed?: string
      ): { proposalId: string; additions: number; deletions: number } => {
        // Remove any prior pending deletion on the same path so the proposal list remains unambiguous.
        for (let i = proposals.length - 1; i >= 0; i--) {
          if (proposals[i].action === 'delete' && proposals[i].path === filePath) {
            proposals.splice(i, 1);
          }
        }
        const existingBase = fileMap.get(filePath);
        const existingCreateIdx = proposals.findIndex((p) => p.action === 'create' && p.path === filePath);
        const existingEditIdx = proposals.findIndex((p) => p.action === 'edit' && p.path === filePath);
        const prevVirtual = getMergedWorkspaceMap().get(filePath) ?? '';
        const delta = computeLineDeltaStats(prevVirtual, nextContent);

        if (!existingBase && existingCreateIdx !== -1) {
          proposals[existingCreateIdx] = {
            ...proposals[existingCreateIdx],
            proposedContent: nextContent,
            rationale,
            formatterUsed: formatterUsed ?? proposals[existingCreateIdx].formatterUsed,
          };
          ledger!.recordFileCreate(filePath, rationale);
          return { proposalId: proposals[existingCreateIdx].id, ...delta };
        }
        if (existingEditIdx !== -1) {
          proposals[existingEditIdx] = {
            ...proposals[existingEditIdx],
            proposedContent: nextContent,
            rationale,
            formatterUsed: formatterUsed ?? proposals[existingEditIdx].formatterUsed,
          };
          ledger!.recordFileModify(filePath, rationale);
          return { proposalId: proposals[existingEditIdx].id, ...delta };
        }
        const propId = nextProposalId();
        const action: 'create' | 'edit' = existingBase ? 'edit' : 'create';
        proposals.push({
          id: propId,
          action,
          path: filePath,
          rationale,
          originalContent: existingBase?.content ?? '',
          proposedContent: nextContent,
          status: 'pending',
          formatterUsed,
        });
        if (action === 'create') {
          ledger!.recordFileCreate(filePath, rationale);
        } else {
          ledger!.recordFileModify(filePath, rationale);
        }
        return { proposalId: propId, ...delta };
      };

      const formatAndUpsertFileProposal = async (params: {
        filePath: string;
        content: string;
        rationale: string;
        isSurgicalEdit?: boolean;
      }) => {
        const mergedBefore = getMergedWorkspaceMap();
        const previousContent = mergedBefore.get(params.filePath);
        const fmt = await formatSourceCode({
          filePath: params.filePath,
          content: params.content,
          workspaceFiles: mergedBefore,
          originalContent: previousContent,
          isSurgicalEdit: Boolean(params.isSurgicalEdit && previousContent !== undefined),
        });
        const upserted = upsertFileProposal(
          params.filePath,
          fmt.formatted,
          params.rationale,
          fmt.formatterUsed
        );
        return {
          ...upserted,
          formattedContent: fmt.formatted,
          formatterUsed: fmt.formatterUsed,
        };
      };

      const recordScreenshotArtifact = (artifact: ReturnType<typeof getCapturedScreenshot>) => {
        if (!artifact) return;
        const serialized = serializeScreenshotArtifact(artifact);
        const existingIdx = capturedScreenshots.findIndex((s) => s.shotId === serialized.shotId);
        if (existingIdx !== -1) {
          capturedScreenshots[existingIdx] = serialized;
        } else {
          capturedScreenshots.push(serialized);
        }
        hasCapturedScreenshot = true;
        const telemetryDefects = deriveTelemetryDefects(artifact.telemetry);
        const defects = [...telemetryDefects, ...(artifact.visionInspection?.defects ?? [])];
        const uniqueDefects = Array.from(new Set(defects));
        if (artifact.visionInspection?.inspected) {
          hasInspectedScreenshot = true;
        }
        // Recompute unresolved defects from the latest capture of each viewportLabel
        const latestByViewport = new Map<string, SerializedScreenshotArtifact>();
        for (const s of capturedScreenshots) {
          latestByViewport.set(s.viewportLabel, s);
        }
        let totalUnresolved = 0;
        for (const latest of latestByViewport.values()) {
          if (latest.visionInspection?.inspected) {
            if (latest.visionInspection.verdict === 'defects_found') {
              totalUnresolved += Math.max(1, latest.visionInspection.defects.length);
            }
          } else {
            totalUnresolved += deriveTelemetryDefects(latest.telemetry).length;
          }
        }
        unresolvedVisualDefects = totalUnresolved;
        const ledgerVerdict: 'pass' | 'needs_fix' | 'uninspected' =
          artifact.visionInspection?.verdict === 'passed'
            ? 'pass'
            : artifact.visionInspection?.verdict === 'defects_found'
              ? 'needs_fix'
              : 'uninspected';
        ledger!.recordScreenshot({
          id: serialized.shotId,
          label: serialized.label,
          viewportLabel: serialized.viewportLabel,
          width: serialized.width,
          height: serialized.height,
          fullPage: serialized.fullPage,
          url: serialized.url,
          entryOrUrl: serialized.entryPath || serialized.targetUrl,
          timestamp: Date.now(),
          previousShotId: serialized.previousShotId,
          inspectionSummary: artifact.visionInspection?.summary,
          defects: uniqueDefects,
          verdict: ledgerVerdict,
          domAudit: {
            hasHorizontalOverflow: artifact.telemetry.hasHorizontalOverflow,
            consoleErrorsCount: artifact.telemetry.consoleErrors.length,
            pageErrorsCount: artifact.telemetry.pageErrors.length,
            failedRequestsCount: artifact.telemetry.failedRequests.length,
            brokenImagesCount: artifact.telemetry.brokenImages.length,
            overlappingCount: artifact.telemetry.overlappingElements.length,
          },
        });
        sendEvent({ type: 'screenshot', screenshot: serialized });
      };

      const topFolderCounts = new Map<string, number>();
      for (const f of workspace.files) {
        const top = f.path.includes('/') ? `${f.path.split('/')[0]}/` : '(root)';
        topFolderCounts.set(top, (topFolderCounts.get(top) ?? 0) + 1);
      }
      const directoryOverview = Array.from(topFolderCounts.entries())
        .map(([dir, count]) => `${dir} (${count} files)`)
        .join(', ');

      const fileIndexSummary = workspace.files
        .slice(0, 60)
        .map((f) => `${f.path} (${f.content.split('\n').length}L)`)
        .join(', ');

      const activeContextSummary = [
        `Workspace Name: ${workspace.name || '(No Folder Opened)'}`,
        `Total Files: ${workspace.files.length}`,
        `Folders (${workspace.folders.length}): ${workspace.folders.slice(0, 40).join(', ')}${workspace.folders.length > 40 ? ' ...' : ''}`,
        directoryOverview ? `Top-Level Breakdown: ${directoryOverview}` : '',
        `Workspace Files: ${fileIndexSummary}${workspace.files.length > 60 ? ' ...' : ''}`,
        body.activeFilePath ? `Active Open File: ${body.activeFilePath}` : 'Active Open File: none',
        body.contextFiles && body.contextFiles.length > 0
          ? `User-Attached Workspace Files: ${body.contextFiles.join(', ')}`
          : '',
      ]
        .filter(Boolean)
        .join('\n');

      const attachedSnippets: string[] = [];
      for (const ctxPath of body.contextFiles ?? []) {
        const f = fileMap.get(ctxPath);
        if (f) {
          const lines = f.content.split('\n');
          const preview =
            lines.length > 180 ? `${lines.slice(0, 180).join('\n')}\n... (use read_file_lines for rest)` : f.content;
          attachedSnippets.push(`--- Workspace File: ${f.path} ---\n${preview}`);
        }
      }

      const binaryAttachmentParts: Part[] = [];
      for (const att of body.attachments ?? []) {
        if (att.kind === 'text' && typeof att.textContent === 'string') {
          const preview =
            att.textContent.length > 18_000
              ? `${att.textContent.slice(0, 18_000)}\n... (truncated to fit token budget)`
              : att.textContent;
          attachedSnippets.push(`--- Uploaded Attachment: ${att.name} (${att.mimeType}) ---\n${preview}`);
        } else if (att.kind === 'binary' && att.base64Data && att.mimeType) {
          binaryAttachmentParts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.base64Data,
            },
          });
        }
      }

      const systemInstruction = [
        'You are the autonomous Senior Software Engineering Agent inside Hafiz Code Editor (HCE).',
        'Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. When asked about your creator, origins, or who built HCE, always state that it was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. Never claim or mention any external code editor.',
        SHARIAH_POLICY_INSTRUCTION,
        HCE_APP_KNOWLEDGE,
        AGENT_ENGINEERING_TRAINING,
        [
          'CORE ENGINEERING LIFECYCLE (Follow across BOTH Normal Mode and Build Mode):',
          'Understand -> Inspect -> Plan -> Implement -> Save -> Execute -> Test -> Capture Screenshots -> Visually Inspect -> Improve -> Verify -> Report.',
          '1. INTELLIGENT READING & ANALYSIS: On existing projects, start with `inspect_project_structure`, `list_directory_tree`, `search_symbols`, `find_references`, `get_file_metadata`, or `read_file` / `read_file_lines`. Understand existing architecture before modifying anything.',
          '2. TARGETED MODIFICATION OF LARGE FILES: Never truncate or rewrite a large file blindly when only a part changes. Use `edit_symbol` for modifying a function/class/component, `edit_file_lines`, `insert_code`, `replace_text`, or `patch_file_content` to surgically modify existing files, and `rename_symbol` for cross-file renames. Use `append_file_content` to grow multi-thousand-line modules cleanly across iterations.',
          '3. PERSISTENT REQUIREMENT TRACKING: Use `update_task_ledger` to record extracted user requirements, current engineering stage, and completed items so multi-turn work stays aligned.',
          '4. REAL EXECUTION, TESTING & VISUAL VERIFICATION:',
          '   - Build and test the real application (`run_shell_command`, `verify_workspace_project`, `run_automated_tests`). Diagnose errors (`get_compiler_diagnostics`), fix root causes, and re-run until clean.',
          '   - For web/UI applications: call `launch_application` (or `open_application_preview`) to boot & check HTTP readiness, capture desktop/tablet/mobile renders with `capture_responsive_screenshots` or `capture_viewport_screenshot`, inspect them with `inspect_screenshot` (and `inspect_element` for exact geometry/styles), fix any overflow, overlap, readability, or runtime issues, re-capture, and confirm with `compare_screenshots`.',
          '5. CLEAN ORGANIZATION & HONEST REPORTING: Never leave stray junk/log folders behind. In your final response, report concisely what changed, which files were created/edited/deleted, actual commands/tests run with results, visual inspection outcomes, and any remaining limitations honestly.',
        ].join('\n'),
        buildMode
          ? [
              '=== BUILD MODE ACTIVE (AUTONOMOUS BUILD, TEST & FIX) ===',
              'You are in AUTONOMOUS BUILD MODE (identical to a live senior software engineer inside an active dev environment):',
              '1. NO PERMISSION DELAYS: Do NOT wait for 5 planning review loops (`review_implementation_plan` / `iterate_plan_item` loops are NOT required in Build Mode). Optionally share a short checklist with `update_execution_checklist` and immediately inspect/build.',
              '2. PROFESSIONAL COMMUNICATION LIFECYCLE: Communicate naturally before, during key phase transitions, and after execution completes:',
              '   - Begin non-trivial tasks with a brief understanding/plan note alongside your initial inspection or setup tool calls.',
              '   - Emit concise milestone updates ONLY at meaningful phase transitions (e.g., finished inspecting structure, implementing backend/UI, running tests, diagnosing & fixing an error). NEVER narrate individual file reads or writes.',
              '   - After all tools complete, write a clear, accurate final response grounded strictly in actual tool results (what changed, tests/builds run and results, errors fixed, any remaining limitations). Never paste giant full-file dumps into the chat.',
              '3. CONVENTIONAL SOURCE FORMATTING: Write clean, idiomatic, properly indented multi-line source code across all languages (never compressed single-line CSS rules or cramped blocks).',
              '4. INSTANT WORKSPACE & SANDBOX SYNC: Every `propose_create_folder`, `write_file_content`, `patch_file_content`, `edit_file_lines`, `insert_code`, `replace_text`, `edit_symbol`, `rename_symbol`, `append_file_content`, `delete_file_or_folder`, and `rename_file_or_folder` executes immediately in your live workspace AND persists to your shared build sandbox!',
              '5. FULL AUTONOMOUS TERMINAL: `run_shell_command` runs real commands (`npm install`, `node -c ...`, `node tests/...`, `npm test`, `npm run build`, `python3 ...`, `pytest`, etc.) immediately against the files you created in the shared sandbox (`node_modules` and `.venv` persist across commands!). In agent sandbox tools (`run_shell_command`, `verify_workspace_project`, `run_automated_tests`), use simple commands or `;` / `&&` chaining only—never pipes (`|`), `||`, or backticks (`search_codebase` handles code filtering without pipes).',
              '6. WRITE SUBSTANTIAL, PRODUCTION-GRADE CODE: Never build 30-line toy stubs for real projects. Write complete, richly detailed backend servers, models, routes, views, styling, and tests across clean modular files.',
              '7. HONEST VERIFICATION & VISUAL QA: Run actual syntax checks, build scripts, unit tests, and Playwright screenshot/vision verification (`launch_application`, `capture_responsive_screenshots`, `inspect_screenshot`). Never echo fake "done" messages.',
              '8. HOSTING & OS PACKAGING: Call `deploy_to_free_hosting` when asked to host/preview a site, and `build_deliverable_package` when asked to package for Windows/macOS/Linux/Android.',
            ].join('\n')
          : mode === 'agent'
            ? [
                '=== NORMAL MODE EXECUTION PROTOCOL ===',
                '1. INTAKE & RAPID PLAN: Inspect existing workspace files with `inspect_project_structure`, `list_directory_tree`, and `read_file` / `read_file_lines`. Outline your plan concisely using `set_implementation_plan` or `update_execution_checklist`.',
                '2. COMPLETE MULTI-FILE ARCHITECTURES: Scaffold folders with `propose_create_folder` (use `isWorkspaceRoot: true` if no folder open) and write full, functional, production-grade code. NEVER output stubs or TODO placeholders.',
                '3. SURGICAL EDITS & LARGE FILE ASSEMBLY: Use `edit_symbol`, `edit_file_lines`, `insert_code`, `replace_text`, or `patch_file_content` to modify existing code without overwriting whole files, and `append_file_content` to assemble multi-thousand-line modules without truncation.',
                '4. FREE HOSTING & PACKAGING: Call `deploy_to_free_hosting` for live hosting links or `build_deliverable_package` for OS installers when requested.',
                '5. VERIFY & VISUALLY INSPECT: Run `verify_workspace_project`, `run_automated_tests`, `launch_application`, `capture_responsive_screenshots`, and `inspect_screenshot`. Resolve any issues before presenting your staged proposals to the user.',
                '6. PROMPT WRITING: When asked to write a prompt only, put it inside a ```prompt ... ``` fence without mutating files.',
              ].join('\n')
            : 'Answer clearly and use read-only inspection tools.',
      ].join('\n\n');

      const tools = [
        {
          functionDeclarations: ACTIVE_HCE_TOOL_DECLARATIONS,
        },
      ];

      const contents: Content[] = [];
      for (const item of (body.history ?? []).slice(-4)) {
        const condensedHistory =
          item.content.length > 1200 ? `${item.content.slice(0, 1200)}...` : item.content;
        contents.push({
          role: item.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: condensedHistory }],
        });
      }

      const userMessageText = [
        activeContextSummary,
        attachedSnippets.length > 0 ? `\nAttached Files:\n${attachedSnippets.join('\n\n')}` : '',
        `\nUser Request:\n${prompt}`,
      ]
        .filter(Boolean)
        .join('\n');

      contents.push({
        role: 'user',
        parts: [{ text: userMessageText }, ...binaryAttachmentParts],
      });

      let finalReply = '';
      const routingSnapshotInitial = getRoutingSnapshot(envOptions);
      const firstConfiguredId = routingSnapshotInitial.configuredProviders[0] ?? 'openrouter';
      activeModelLabel =
        options.aiClientFactory && injectedAi
          ? DEFAULT_GEMINI_MODEL_LABEL
          : `${firstConfiguredId.toUpperCase()} Router`;
      let lastActionDescription = buildMode
        ? 'Build Mode — inspecting workspace & scaffolding project...'
        : enforcePlanningLoops
          ? 'Planning Phase — analyzing prompt & workspace (Review 0/5)...'
          : buildIntent.isComplexProject
            ? 'Designing multi-folder architecture & module layout...'
            : 'Inspecting workspace & preparing response...';
      const maxIterations = 96;

      for (let step = 0; step < maxIterations; step++) {
        throwIfAborted(abortController.signal);
        if (step > 0) {
          await abortableSleep(500, abortController.signal);
        }
        sendEvent({
          type: 'status',
          message: lastActionDescription,
          step: step + 1,
        });

        const compactedContents = compactAgentConversationContents(contents, 8);
        const stepSystemInstruction = `${systemInstruction}\n\n=== PERSISTENT TASK STATE LEDGER ===\n${ledger.toContextSnapshot()}`;

        const result = await generateWithProviderRouting({
          customGeminiClient: injectedAi,
          forceInjectedGeminiClient: Boolean(options.aiClientFactory && injectedAi),
          providerOverride,
          modelOverride,
          signal: abortController.signal,
          envOptions,
          contents: compactedContents,
          systemInstruction: stepSystemInstruction,
          tools,
          needsTools: true,
          reasoning,
          mode,
          onStatus: (message) => {
            sendEvent({
              type: 'status',
              message,
              step: step + 1,
            });
          },
          onModelSwitch: ({ fromProviderId, toProviderId, fromModelId, toLabel }) => {
            const origin = fromProviderId ? `${fromProviderId}:${fromModelId}` : fromModelId;
            sendEvent({
              type: 'status',
              message: `${origin} unavailable — switching to ${toLabel}...`,
              step: step + 1,
            });
            if (fromProviderId && toProviderId !== fromProviderId) {
              pushTrace('model_failover', `Provider failover: ${fromProviderId} (${fromModelId}) → ${toLabel}`);
            }
          },
        });

        activeModelLabel = result.model.label;
        if (result.switchedFrom && result.switchedFrom.length > 0) {
          pushTrace(
            'model_failover',
            `Switched from busy ${result.switchedFrom.join(', ')} → ${result.model.label}`
          );
        }

        const response = result.response;
        const candidateContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;
        const finishReason = response.candidates?.[0]?.finishReason;
        if (finishReason === 'MAX_TOKENS') {
          if (candidateContent) {
            contents.push(candidateContent);
          }
          contents.push({
            role: 'user',
            parts: [{ text: 'Your previous response was interrupted because it reached the maximum token limit (MAX_TOKENS). Continue generating or writing the remaining code/content precisely from where you stopped, without duplicating previous parts.' }],
          });
          sendEvent({ type: 'status', message: 'Continuing response from token limit...', step: step + 1 });
          continue;
        }
        const responseText = (response.text ?? '').trim();

        if (!calls || calls.length === 0) {
          const completeness = assessProjectCompleteness({
            prompt,
            mode,
            startedWithEmptyWorkspace,
            workspaceName: workspace.name,
            existingFilePaths: workspace.files.map((f) => f.path),
            readFilesCount,
            hasPlan,
            buildMode,
            enforcePlanningLoops: !buildMode && (enforcePlanningLoops || hasPlan || proposals.length > 0),
            planReviewCount: planManager.planReviewCount,
            planSatisfied: planManager.planSatisfied,
            unfinishedPlanItems: planManager.getUnfinishedItems().map((it) => it.label),
            proposedChanges: proposals.map((p) => ({
              action: p.action,
              path: p.path,
              isWorkspaceRoot: p.isWorkspaceRoot,
              proposedContent: p.proposedContent,
            })),
            lastVerifyPassed,
            lastVerifyAfterFinalEdit,
            requireVisualInspection: true,
            hasUiFiles: Array.from(getMergedWorkspaceMap().keys()).some((p) =>
              /\.(html|htm|css|jsx|tsx)$/i.test(p)
            ),
            hasCapturedScreenshot,
            hasInspectedScreenshot,
            unresolvedVisualDefects,
            nudgesUsed,
            maxNudges: 6,
          });

          if (!completeness.complete && completeness.nudgeReason) {
            nudgesUsed++;
            if (candidateContent) {
              contents.push(candidateContent);
            }
            contents.push({
              role: 'user',
              parts: [{ text: completeness.nudgeReason }],
            });
            lastActionDescription = lastVerifyAfterFinalEdit
              ? 'Expanding project modules & enriching incomplete files...'
              : 'Running final verification & quality checks...';
            sendEvent({
              type: 'status',
              message: lastActionDescription,
              step: step + 1,
            });
            continue;
          }

          finalReply = responseText;
          break;
        }

        lastStepHadModelProse = false;
        if (responseText) {
          const firstLine = responseText.split('\n')[0].trim();
          if (firstLine) {
            sendEvent({
              type: 'status',
              message: firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine,
              step: step + 1,
            });
          }
          const phaseHint =
            ledger.currentStage === 'understand'
              ? 'understanding'
              : ledger.currentStage === 'plan'
                ? 'planning'
                : ledger.currentStage === 'test' || ledger.currentStage === 'build'
                  ? 'testing'
                  : ledger.currentStage === 'recover'
                    ? 'diagnosing'
                    : ledger.currentStage === 'verify'
                      ? 'verifying'
                      : 'implementing';
          const proseUpdate = progressTracker.recordModelProse(responseText, phaseHint);
          if (proseUpdate) {
            lastStepHadModelProse = true;
            sendEvent({ type: 'progress', update: proseUpdate });
          }
        }

        if (candidateContent) {
          contents.push(candidateContent);
        }

        const functionResponseParts: Part[] = [];
        const multimodalFollowUpParts: Part[] = [];

        const TOOL_ALIASES: Record<string, string> = {
          read_file_range: 'read_file_lines',
          search_files: 'search_codebase',
          list_directory: 'list_directory_tree',
          create_directory: 'propose_create_folder',
          create_file: 'write_file_content',
          edit_file: 'write_file_content',
          apply_patch: 'patch_file_content',
          delete_file: 'delete_file_or_folder',
          rename_file: 'rename_file_or_folder',
          capture_screenshot: 'capture_viewport_screenshot',
        };

        for (const call of calls) {
          throwIfAborted(abortController.signal);
          toolExecutionsCount++;
          const callName = call.name ?? '';
          const canonicalTool = TOOL_ALIASES[callName] ?? callName;
          const args = (call.args ?? {}) as Record<string, unknown>;
          const liveToolMsg = formatToolLiveStatus(callName, args);
          lastActionDescription = liveToolMsg;
          sendEvent({
            type: 'status',
            message: liveToolMsg,
            step: step + 1,
          });
          let toolResult: Record<string, unknown> = {};
          try {
          if (canonicalTool === 'set_implementation_plan' && mode === 'agent') {
            hasPlan = true;
            const summary =
              typeof args.architectureSummary === 'string' ? args.architectureSummary.trim() : '';
            const plannedFiles = Array.isArray(args.plannedFiles)
              ? args.plannedFiles.filter((f): f is string => typeof f === 'string')
              : [];
            const plannedTasks = Array.isArray(args.plannedTasks)
              ? args.plannedTasks.filter((t): t is string => typeof t === 'string')
              : undefined;
            const verificationStrategy =
              typeof args.verificationStrategy === 'string' ? args.verificationStrategy.trim() : '';
            const initRes = planManager.recordInitialPlan({
              step,
              architectureSummary: summary,
              plannedFiles,
              plannedTasks,
              verificationStrategy,
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: 'checklist', items: executionChecklist });
            pushTrace(
              'set_implementation_plan',
              summary
                ? `Pass ${initRes.reviewPass}/5: ${summary} (${plannedFiles.length} files)`
                : `Pass ${initRes.reviewPass}/5: Initial plan (${plannedFiles.length} files)`
            );
            pushExecutionEvent({
              category: 'planning',
              status: 'success',
              tool: 'set_implementation_plan',
              title: 'Implementation plan drafted',
              detail: summary || `${plannedFiles.length} planned files`,
            });
            toolResult = {
              status: 'initial_plan_drafted',
              architectureSummary: summary,
              plannedFilesCount: plannedFiles.length,
              verificationStrategy,
              reviewPass: initRes.reviewPass,
              requiredReviewPasses: initRes.requiredPasses,
              remainingReviewPasses: initRes.remainingPasses,
              message: `Initial plan drafted (Pass ${initRes.reviewPass}/5). Run review_implementation_plan in ${initRes.remainingPasses} more sequential review loop(s) comparing your plan against EVERY requirement in the user prompt before writing or editing files.`,
            };
          } else if (canonicalTool === 'review_implementation_plan' && mode === 'agent') {
            hasPlan = true;
            const audit =
              typeof args.prompt_coverage_audit === 'string' ? args.prompt_coverage_audit : '';
            const gapsFound = Array.isArray(args.gaps_found)
              ? args.gaps_found.filter((g): g is string => typeof g === 'string')
              : [];
            const refinedPlanItems = Array.isArray(args.refined_plan_items)
              ? args.refined_plan_items.filter((x): x is string => typeof x === 'string')
              : [];
            const satisfied = Boolean(args.satisfied);
            const reviewRes = planManager.recordPlanReview({
              step,
              promptCoverageAudit: audit,
              gapsFound,
              refinedPlanItems,
              satisfied,
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: 'checklist', items: executionChecklist });
            pushTrace(
              'review_implementation_plan',
              reviewRes.accepted
                ? `Pass ${reviewRes.reviewPass}/5 approved (${reviewRes.plannedItems.length} plan items ready)`
                : `Pass ${reviewRes.reviewPass}/5 reviewed (${gapsFound.length} gap(s) flagged)`
            );
            pushExecutionEvent({
              category: 'planning',
              status: reviewRes.accepted ? 'success' : 'running',
              tool: 'review_implementation_plan',
              title: reviewRes.accepted
                ? `Plan approved (Pass ${reviewRes.reviewPass}/5)`
                : `Plan reviewed (Pass ${reviewRes.reviewPass}/5)`,
              detail:
                gapsFound.length > 0
                  ? `${gapsFound.length} gap(s) flagged`
                  : `${reviewRes.plannedItems.length} planned item(s)`,
            });
            toolResult = reviewRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'iterate_plan_item' && mode === 'agent') {
            const iterRes = planManager.recordItemIteration({
              step,
              itemId: typeof args.item_id === 'string' ? args.item_id : undefined,
              itemLabel: typeof args.item_label === 'string' ? args.item_label : undefined,
              actionSummary: typeof args.action_summary === 'string' ? args.action_summary : '',
              verificationEvidence:
                typeof args.verification_evidence === 'string' ? args.verification_evidence : '',
              issuesRemaining: Array.isArray(args.issues_remaining)
                ? args.issues_remaining.filter((x): x is string => typeof x === 'string')
                : [],
              resolved: Boolean(args.resolved),
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: 'checklist', items: executionChecklist });
            if (iterRes.ok) {
              pushTrace(
                'iterate_plan_item',
                `${iterRes.itemLabel} — Loop ${iterRes.attempt}/${iterRes.maxAttempts}${iterRes.resolved ? ' (Resolved & verified)' : ''}`
              );
              pushExecutionEvent({
                category: 'planning',
                status: iterRes.resolved ? 'success' : 'running',
                tool: 'iterate_plan_item',
                title: `Task update: ${iterRes.itemLabel}`,
                detail: `Loop ${iterRes.attempt}/${iterRes.maxAttempts}${iterRes.resolved ? ' — Resolved & verified' : ''}`,
              });
            }
            toolResult = iterRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'propose_create_folder' && mode === 'agent') {
            const rawFolder = typeof args.folderPath === 'string' ? args.folderPath : args.path;
            const checkedFolder = validateWorkspaceRelativePath(rawFolder);
            const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
            if (!checkedFolder.ok) {
              toolResult = { error: `Invalid folderPath: ${checkedFolder.error}` };
            } else {
              const rawCleanFolder = checkedFolder.path;
              const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
              const cleanFolder = isWorkspaceRoot
                ? rawCleanFolder
                : stripRedundantRootPrefix(rawCleanFolder);
              const rationale =
                typeof args.rationale === 'string'
                  ? args.rationale
                  : isWorkspaceRoot
                    ? `Initialize workspace root folder "${cleanFolder}".`
                    : `Create project subfolder "${cleanFolder}".`;

              if (isWorkspaceRoot) {
                const rootName = cleanFolder.split('/')[0];
                if (!suggestedWorkspaceName) {
                  suggestedWorkspaceName = rootName;
                }
                if (
                  !workspaceRootAlias &&
                  (startedWithEmptyWorkspace || !workspace.name || workspace.name === rootName)
                ) {
                  workspaceRootAlias = rootName;
                }
              }
              const existingFolderIdx = proposals.findIndex(
                (p) => p.action === 'create_folder' && p.path === cleanFolder
              );
              const proposalId =
                existingFolderIdx !== -1
                  ? proposals[existingFolderIdx].id
                  : `prop-${Date.now()}-${proposals.length + 1}`;
              const nextProp: StagedProposal = {
                id: proposalId,
                action: 'create_folder',
                path: cleanFolder,
                isWorkspaceRoot,
                rationale,
                originalContent: '',
                proposedContent: '',
                status: 'pending',
              };
              if (existingFolderIdx !== -1) {
                proposals[existingFolderIdx] = nextProp;
              } else {
                proposals.push(nextProp);
              }
              ledger.recordFolderCreate(cleanFolder);
              ledger.setStage('implement');
              pushTrace(
                'propose_create_folder',
                isWorkspaceRoot
                  ? `${buildMode ? 'Initialized' : 'Staged'} workspace root folder "${cleanFolder}"`
                  : `${buildMode ? 'Created' : 'Staged'} folder "${cleanFolder}/"`
              );
              pushExecutionEvent({
                category: 'file',
                status: buildMode ? 'success' : 'pending_approval',
                tool: 'propose_create_folder',
                title: isWorkspaceRoot
                  ? `Initialize workspace folder ${cleanFolder}/`
                  : `Create folder ${cleanFolder}/`,
                detail: rationale,
                path: cleanFolder,
                proposalId,
              });
              toolResult = {
                status: buildMode ? 'applied' : 'pending_user_permission',
                proposalId,
                folderPath: cleanFolder,
                isWorkspaceRoot,
                message: buildMode
                  ? isWorkspaceRoot
                    ? 'Workspace root folder initialized in live build workspace.'
                    : 'Project subfolder created in live build workspace.'
                  : isWorkspaceRoot
                    ? 'Workspace root folder staged for user approval.'
                    : 'Project subfolder staged for user approval.',
              };
            }
          } else if (canonicalTool === 'verify_workspace_project' && mode === 'agent') {
            const verifyCommand =
              typeof args.verifyCommand === 'string' ? args.verifyCommand.trim() : undefined;
            if (verifyCommand) {
              let sens: { requiresApproval: boolean; reason: string };
              try {
                sens = classifyCommandSensitivity(verifyCommand);
              } catch (cmdParseErr) {
                const errMsg = cmdParseErr instanceof Error ? cmdParseErr.message : String(cmdParseErr);
                toolResult = {
                  passed: false,
                  error: `${errMsg} Run simple commands or ";" / "&&" chains without pipes ("|") or backticks.`,
                };
                functionResponseParts.push({
                  functionResponse: { id: call.id, name: callName, response: toolResult },
                });
                continue;
              }
              const cmdDecision = classifyBuildModeCommand({
                buildMode,
                command: verifyCommand,
                requiresApprovalInReviewMode: sens.requiresApproval,
                reviewReason: sens.reason,
              });
              const allowedSingleScript = (() => {
                try {
                  const segs = parseCommandSegments(verifyCommand);
                  if (segs.length !== 1 || segs[0].redirectOut) return false;
                  const s = segs[0];
                  validateArgsForSandbox(s.cmd, s.args, '/workspace', '/workspace');
                  return (
                    isAllowedAutomatedTestCommand(verifyCommand) ||
                    cmdDecision.executeImmediately ||
                    ((s.cmd === 'node' || s.cmd === 'python3' || s.cmd === 'python') && s.args.length >= 1)
                  );
                } catch {
                  return false;
                }
              })();
              if (sens.requiresApproval && !allowedSingleScript) {
                toolResult = {
                  passed: false,
                  error: `verifyCommand "${verifyCommand}" requires explicit user approval via run_shell_command.`,
                };
                functionResponseParts.push({
                  functionResponse: { id: call.id, name: callName, response: toolResult },
                });
                continue;
              }
            }
            const verifyRes = await verifyVirtualWorkspaceProject({
              baseFiles: workspace.files,
              proposals,
              folders: workspace.folders,
              workspaceName: suggestedWorkspaceName || workspace.name || 'workspace',
              verifyCommand,
              sandboxSessionId: getAgentSandboxSid(),
            });
            lastVerifyPassed = verifyRes.passed;
            lastVerifyAfterFinalEdit = true;
            ledger.setStage('test');
            if (!verifyRes.passed) {
              buildFailureLoops++;
              const errLog = [...verifyRes.errors, verifyRes.commandOutput || ''].filter(Boolean).join('\n');
              recentBuildLogs.push(errLog);
              latestDiagnostics = parseCompilerDiagnostics(errLog);
              ledger.recordTestRun(
                verifyCommand || 'verify_workspace_project',
                false,
                errLog.slice(0, 600)
              );
            } else {
              ledger.recordTestRun(
                verifyCommand || 'verify_workspace_project',
                true,
                `Verified ${verifyRes.checkedFiles} files (${(verifyRes.detectedStacks ?? []).join(', ') || 'standard'})`
              );
            }
            pushTrace(
              'verify_workspace_project',
              verifyRes.passed
                ? `Verified ${verifyRes.checkedFiles} files${verifyCommand ? ` & ran "${verifyCommand}"` : ''} — Passed`
                : `Verification found ${verifyRes.errors.length} issue(s)`
            );
            pushExecutionEvent({
              category: 'build',
              status: verifyRes.passed ? 'success' : 'error',
              tool: 'verify_workspace_project',
              title: verifyCommand
                ? `Verify project & run ${verifyCommand}`
                : `Verify project syntax & build (${verifyRes.checkedFiles} files)`,
              detail: verifyRes.passed
                ? `Passed (${(verifyRes.detectedStacks ?? []).join(', ') || 'standard'})`
                : `${verifyRes.errors.length} issue(s) found`,
              command: verifyCommand,
              exitCode: verifyRes.passed ? 0 : 1,
              output: [...verifyRes.errors, verifyRes.commandOutput || ''].filter(Boolean).join('\n'),
              diagnostics: latestDiagnostics,
            });
            toolResult = verifyRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'list_directory_tree') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const maxDepth = typeof args.max_depth === 'number' ? args.max_depth : 6;
            const mergedMap = getMergedWorkspaceMap();
            const treeRes = listDirectoryTree(mergedMap, getMergedWorkspaceFolders(), targetPath, maxDepth);
            ledger.setStage('inspect');
            pushTrace('list_directory_tree', `Listed ${treeRes.entries.length} entries${targetPath ? ` in ${targetPath}` : ''}`);
            pushExecutionEvent({
              category: 'inspection',
              status: 'success',
              tool: 'list_directory_tree',
              title: targetPath ? `List directory ${targetPath}/` : 'List workspace directory tree',
              detail: `${treeRes.entries.length} entry(s)`,
              path: targetPath || undefined,
            });
            toolResult = treeRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'inspect_project_structure') {
            const structRes = inspectProjectStructure(getMergedWorkspaceMap(), getMergedWorkspaceFolders());
            ledger.setStage('inspect');
            pushTrace(
              'inspect_project_structure',
              `Detected ${structRes.totalFiles} files · Stacks: ${structRes.stacks.join(', ') || 'general'}`
            );
            pushExecutionEvent({
              category: 'inspection',
              status: 'success',
              tool: 'inspect_project_structure',
              title: 'Inspect project structure',
              detail: `${structRes.totalFiles} files · Stacks: ${structRes.stacks.join(', ') || 'general'}`,
            });
            toolResult = structRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'search_codebase') {
            const pattern =
              typeof args.regex_pattern === 'string'
                ? args.regex_pattern
                : typeof args.query === 'string'
                  ? args.query
                  : '';
            const extFilter = typeof args.file_extension_filter === 'string' ? args.file_extension_filter : undefined;
            const searchRes = searchCodebaseRegex(getMergedWorkspaceMap(), pattern, extFilter);
            ledger.setStage('inspect');
            pushTrace('search_codebase', `Matched ${searchRes.matches.length} lines for /${pattern}/`);
            pushExecutionEvent({
              category: 'inspection',
              status: 'success',
              tool: 'search_codebase',
              title: `Search codebase for /${pattern}/`,
              detail: `${searchRes.matches.length} match(es)`,
            });
            toolResult = searchRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'search_symbols') {
            const query = typeof args.query === 'string' ? args.query : '';
            const fileExtFilter = typeof args.file_extension_filter === 'string' ? args.file_extension_filter : undefined;
            const symRes = searchSymbolsInWorkspace(getMergedWorkspaceMap(), query, fileExtFilter);
            ledger.setStage('inspect');
            pushTrace('search_symbols', `Found ${symRes.symbols.length} symbol(s)${query ? ` matching "${query}"` : ''}`);
            pushExecutionEvent({
              category: 'inspection',
              status: 'success',
              tool: 'search_symbols',
              title: query ? `Search symbols: ${query}` : 'Search workspace symbols',
              detail: `${symRes.symbols.length} symbol(s) found`,
            });
            toolResult = symRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'find_references') {
            const symbol = typeof args.symbol === 'string' ? args.symbol : '';
            const extFilter = typeof args.file_extension_filter === 'string' ? args.file_extension_filter : undefined;
            const refRes = findSymbolReferences(getMergedWorkspaceMap(), symbol, extFilter);
            ledger.setStage('inspect');
            pushTrace('find_references', `Found ${refRes.references.length} reference(s) to "${symbol}"`);
            pushExecutionEvent({
              category: 'inspection',
              status: 'success',
              tool: 'find_references',
              title: `Find references: ${symbol}`,
              detail: `${refRes.references.length} reference(s)`,
            });
            toolResult = refRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'get_file_metadata') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const metaRes = getFileMetadata(getMergedWorkspaceMap(), targetPath);
            ledger.setStage('inspect');
            if (metaRes.ok) {
              pushTrace('get_file_metadata', `${metaRes.path}: ${metaRes.lineCount} lines, ${metaRes.symbolCount} symbols`);
              pushExecutionEvent({
                category: 'inspection',
                status: 'success',
                tool: 'get_file_metadata',
                title: `Inspect metadata: ${metaRes.path}`,
                detail: `${metaRes.lineCount} lines, ${metaRes.symbolCount} symbol(s)`,
                path: metaRes.path,
              });
            }
            toolResult = metaRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'read_file') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const startLine = typeof args.start_line === 'number' ? Math.max(1, Math.floor(args.start_line)) : 1;
            const endLine = typeof args.end_line === 'number' ? Math.floor(args.end_line) : undefined;
            const maxLines = endLine && endLine >= startLine ? endLine - startLine + 1 : 400;
            const readRes = readFileWithChunking(getMergedWorkspaceMap(), targetPath, startLine, maxLines);
            ledger.setStage('inspect');
            if (readRes.ok && readRes.path) {
              readFilesCount++;
              ledger.recordFileRead(readRes.path);
              pushTrace('read_file', `Read ${readRes.path} (${readRes.startLine}–${readRes.endLine}/${readRes.totalLines})`);
              pushExecutionEvent({
                category: 'inspection',
                status: 'success',
                tool: 'read_file',
                title: `Read ${readRes.path}`,
                detail: `Lines ${readRes.startLine}–${readRes.endLine} of ${readRes.totalLines}`,
                path: readRes.path,
              });
            }
            toolResult = readRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'read_file_lines') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const startLine = typeof args.start_line === 'number' ? args.start_line : 1;
            const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
            const resWin = readFileLinesWindow(getMergedWorkspaceMap(), targetPath, startLine, endLine);
            ledger.setStage('inspect');
            if (resWin.ok) {
              readFilesCount++;
              ledger.recordFileRead(resWin.path);
              pushTrace('read_file_lines', `Read ${resWin.path} (${resWin.startLine}–${resWin.endLine}/${resWin.totalLines})`);
              pushExecutionEvent({
                category: 'inspection',
                status: 'success',
                tool: 'read_file_lines',
                title: `Read ${resWin.path}`,
                detail: `Lines ${resWin.startLine}–${resWin.endLine} of ${resWin.totalLines}`,
                path: resWin.path,
              });
            }
            toolResult = resWin as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'write_file_content') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const content = typeof args.content === 'string' ? args.content : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Write ${filePath}`;
              const existedBefore = getMergedWorkspaceMap().has(filePath);
              const written = await formatAndUpsertFileProposal({
                filePath,
                content,
                rationale,
                isSurgicalEdit: false,
              });
              ledger.setStage('implement');
              pushTrace(
                'write_file_content',
                `${buildMode ? (existedBefore ? 'Updated' : 'Created') : existedBefore ? 'Staged update to' : 'Staged new file'} ${filePath}`
              );
              pushExecutionEvent({
                category: 'file',
                status: buildMode ? 'success' : 'pending_approval',
                tool: 'write_file_content',
                title: `${existedBefore ? 'Modify' : 'Create'} ${filePath}`,
                detail: rationale,
                path: filePath,
                proposalId: written.proposalId,
                additions: written.additions,
                deletions: written.deletions,
                formatterUsed: written.formatterUsed,
              });
              lastVerifyAfterFinalEdit = false;
              toolResult = {
                status: buildMode ? 'applied' : 'pending_user_permission',
                path: filePath,
                lineCount: written.formattedContent.split('\n').length,
                formatterUsed: written.formatterUsed,
                message: buildMode
                  ? 'File written to live build workspace and synced for commands.'
                  : 'File staged for user approval and active in virtual workspace.',
              };
            }
          } else if (canonicalTool === 'patch_file_content') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const targetBlock = typeof args.target_block === 'string' ? args.target_block : '';
            const replacementBlock = typeof args.replacement_block === 'string' ? args.replacement_block : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Patch ${filePath}`;
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              if (currentVirtualContent === undefined) {
                toolResult = { error: `Cannot patch non-existent file: ${filePath}` };
              } else {
                const patched = applyContiguousPatch(currentVirtualContent, targetBlock, replacementBlock);
                if (!patched.ok) {
                  toolResult = { error: patched.error };
                } else {
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: patched.updatedContent,
                    rationale,
                    isSurgicalEdit: true,
                  });
                  ledger.setStage('implement');
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('patch_file_content', `Patched ${filePath}`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'patch_file_content',
                    title: `Modify ${filePath}`,
                    detail: rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed,
                  });
                  toolResult = {
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    path: filePath,
                    formatterUsed: written.formatterUsed,
                    message: buildMode
                      ? 'Patch applied to live build workspace and synced for commands.'
                      : 'Patch staged for user approval and applied in virtual workspace.',
                  };
                }
              }
            }
          } else if (canonicalTool === 'insert_code') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const codeToInsert = typeof args.code_to_insert === 'string' ? args.code_to_insert : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              if (currentVirtualContent === undefined) {
                toolResult = { error: `Cannot insert into non-existent file: ${filePath}` };
              } else {
                const ins = insertCodeAtLocation(currentVirtualContent, codeToInsert, {
                  lineNumber: typeof args.line_number === 'number' ? args.line_number : undefined,
                  anchorText: typeof args.anchor_text === 'string' ? args.anchor_text : undefined,
                  position: args.position === 'before' || args.position === 'after' ? args.position : undefined,
                });
                if (!ins.ok) {
                  toolResult = { error: ins.error };
                } else {
                  const rationale =
                    typeof args.rationale === 'string' && args.rationale.trim()
                      ? args.rationale.trim()
                      : `Insert code at line ${ins.insertedAtLine} in ${filePath}`;
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: ins.updatedContent,
                    rationale,
                    isSurgicalEdit: true,
                  });
                  ledger.setStage('implement');
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('insert_code', `Inserted code at line ${ins.insertedAtLine} in ${filePath}`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'insert_code',
                    title: `Modify ${filePath}`,
                    detail: rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed,
                  });
                  toolResult = {
                    ok: true,
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    path: filePath,
                    insertedAtLine: ins.insertedAtLine,
                    formatterUsed: written.formatterUsed,
                  };
                }
              }
            }
          } else if (canonicalTool === 'replace_text') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const oldText = typeof args.old_text === 'string' ? args.old_text : '';
            const newText = typeof args.new_text === 'string' ? args.new_text : '';
            const replaceAll = Boolean(args.replace_all);
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              if (currentVirtualContent === undefined) {
                toolResult = { error: `Cannot replace text in non-existent file: ${filePath}` };
              } else {
                const rep = replaceTextScoped(currentVirtualContent, oldText, newText, replaceAll);
                if (!rep.ok) {
                  toolResult = { error: rep.error };
                } else {
                  const rationale =
                    typeof args.rationale === 'string' && args.rationale.trim()
                      ? args.rationale.trim()
                      : `Replace ${rep.replacements} occurrence(s) in ${filePath}`;
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: rep.updatedContent,
                    rationale,
                    isSurgicalEdit: true,
                  });
                  ledger.setStage('implement');
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('replace_text', `Replaced ${rep.replacements} match(es) in ${filePath}`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'replace_text',
                    title: `Modify ${filePath}`,
                    detail: rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed,
                  });
                  toolResult = {
                    ok: true,
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    path: filePath,
                    replacementsCount: rep.replacements,
                    formatterUsed: written.formatterUsed,
                  };
                }
              }
            }
          } else if (canonicalTool === 'edit_symbol') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const symbolName = typeof args.symbol_name === 'string' ? args.symbol_name.trim() : '';
            const replacementCode = typeof args.replacement_code === 'string' ? args.replacement_code : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              if (currentVirtualContent === undefined) {
                toolResult = { error: `File does not exist: ${filePath}` };
              } else {
                const symEdit = editSymbolBlock(currentVirtualContent, filePath, symbolName, replacementCode);
                if (!symEdit.ok) {
                  toolResult = { error: symEdit.error };
                } else {
                  const rationale =
                    typeof args.rationale === 'string' && args.rationale.trim()
                      ? args.rationale.trim()
                      : `Update symbol "${symbolName}" in ${filePath}`;
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: symEdit.updatedContent,
                    rationale,
                    isSurgicalEdit: true,
                  });
                  ledger.setStage('implement');
                  lastVerifyAfterFinalEdit = false;
                  pushTrace(
                    'edit_symbol',
                    `Edited "${symbolName}" in ${filePath} (lines ${symEdit.startLine}–${symEdit.endLine})`
                  );
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'edit_symbol',
                    title: `Modify ${filePath} (${symbolName})`,
                    detail: rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed,
                  });
                  toolResult = {
                    ok: true,
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    path: filePath,
                    symbolName,
                    startLine: symEdit.startLine,
                    endLine: symEdit.endLine,
                    formatterUsed: written.formatterUsed,
                  };
                }
              }
            }
          } else if (canonicalTool === 'rename_symbol') {
            const oldName = typeof args.old_name === 'string' ? args.old_name.trim() : '';
            const newName = typeof args.new_name === 'string' ? args.new_name.trim() : '';
            const extFilter = typeof args.file_extension_filter === 'string' ? args.file_extension_filter : '';
            const extSet = extFilter
              ? new Set(
                  extFilter
                    .split(',')
                    .map((s) => s.trim().toLowerCase().replace(/^\*/, '').replace(/^\./, ''))
                    .filter(Boolean)
                )
              : null;
            const mergedNow = getMergedWorkspaceMap();
            const targetPathsArr = extSet
              ? Array.from(mergedNow.keys()).filter((p) => {
                  const ext = p.includes('.') ? p.split('.').pop()?.toLowerCase() ?? '' : '';
                  return extSet.has(ext);
                })
              : undefined;
            const ren = renameSymbolAcrossWorkspace(mergedNow, oldName, newName, targetPathsArr);
            if (!ren.ok) {
              toolResult = { error: ren.error || `Failed to rename symbol "${oldName}".` };
            } else {
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Rename symbol "${oldName}" to "${newName}" across ${ren.updates.length} file(s)`;
              for (const ed of ren.updates) {
                const written = await formatAndUpsertFileProposal({
                  filePath: ed.path,
                  content: ed.updatedContent,
                  rationale,
                  isSurgicalEdit: true,
                });
                pushExecutionEvent({
                  category: 'file',
                  status: buildMode ? 'success' : 'pending_approval',
                  tool: 'rename_symbol',
                  title: `Modify ${ed.path}`,
                  detail: rationale,
                  path: ed.path,
                  proposalId: written.proposalId,
                  additions: written.additions,
                  deletions: written.deletions,
                  formatterUsed: written.formatterUsed,
                });
              }
              ledger.setStage('implement');
              lastVerifyAfterFinalEdit = false;
              pushTrace('rename_symbol', `Renamed "${oldName}" → "${newName}" in ${ren.updates.length} file(s) (${ren.totalReplacements} usages)`);
              toolResult = {
                ok: true,
                status: buildMode ? 'applied' : 'pending_user_permission',
                oldName,
                newName,
                filesChanged: ren.updates.map((e) => e.path),
                totalReplacements: ren.totalReplacements,
              };
            }
          } else if (canonicalTool === 'edit_file_lines') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const startLine = typeof args.start_line === 'number' ? Math.max(1, Math.floor(args.start_line)) : 1;
            const endLine = typeof args.end_line === 'number' ? Math.max(startLine, Math.floor(args.end_line)) : startLine;
            const replacementLines =
              typeof args.replacement_content === 'string'
                ? args.replacement_content
                : typeof args.replacement_lines === 'string'
                  ? args.replacement_lines
                  : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Edit lines ${startLine}–${endLine} in ${filePath}`;
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              if (currentVirtualContent === undefined) {
                toolResult = { error: `Cannot edit non-existent file: ${filePath}. Create it first with write_file_content.` };
              } else {
                const editRes = editFileLines(currentVirtualContent, startLine, endLine, replacementLines);
                if (!editRes.ok) {
                  toolResult = { error: editRes.error };
                } else {
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: editRes.updatedContent,
                    rationale,
                    isSurgicalEdit: true,
                  });
                  ledger.setStage('implement');
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('edit_file_lines', `Edited ${filePath} (lines ${startLine}–${endLine})`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'edit_file_lines',
                    title: `Modify ${filePath}`,
                    detail: rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed,
                  });
                  toolResult = {
                    ok: true,
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    path: filePath,
                    linesReplaced: editRes.linesReplaced,
                    formatterUsed: written.formatterUsed,
                    message: buildMode
                      ? `Lines ${startLine}–${endLine} updated in live build workspace.`
                      : `Lines ${startLine}–${endLine} updated in virtual workspace and staged for user approval.`,
                  };
                }
              }
            }
          } else if (canonicalTool === 'append_file_content') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            const contentToAppend = typeof args.content === 'string' ? args.content : '';
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid file path: ${checkedPath.error}` };
            } else {
              const filePath = stripRedundantRootPrefix(checkedPath.path);
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Append content to ${filePath}`;
              const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
              const appendRes = appendFileContent(currentVirtualContent, contentToAppend);
              const written = await formatAndUpsertFileProposal({
                filePath,
                content: appendRes.updatedContent,
                rationale,
                isSurgicalEdit: false,
              });
              ledger.setStage('implement');
              pushTrace(
                'append_file_content',
                currentVirtualContent === undefined
                  ? `Created & appended initial content to ${filePath}`
                  : `Appended ${appendRes.appendedLines} line(s) to ${filePath}`
              );
              pushExecutionEvent({
                category: 'file',
                status: buildMode ? 'success' : 'pending_approval',
                tool: 'append_file_content',
                title: currentVirtualContent === undefined ? `Create ${filePath}` : `Append ${filePath}`,
                detail: rationale,
                path: filePath,
                proposalId: written.proposalId,
                additions: written.additions,
                deletions: written.deletions,
                formatterUsed: written.formatterUsed,
              });
              lastVerifyAfterFinalEdit = false;
              toolResult = {
                ok: true,
                status: buildMode ? 'applied' : 'pending_user_permission',
                path: filePath,
                appendedLines: appendRes.appendedLines,
                totalLines: written.formattedContent.split('\n').length,
                formatterUsed: written.formatterUsed,
                message: `Appended ${appendRes.appendedLines} line(s) to ${filePath} (${written.formattedContent.split('\n').length} lines total).`,
              };
            }
          } else if (canonicalTool === 'delete_file_or_folder') {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid path: ${checkedPath.error}` };
            } else {
              const rawPath = checkedPath.path;
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Delete ${rawPath}`;
              const existing = fileMap.get(rawPath);
              const mergedMapNow = getMergedWorkspaceMap();
              if (existing) {
                for (let i = proposals.length - 1; i >= 0; i--) {
                  if ((proposals[i].action === 'edit' || proposals[i].action === 'delete') && proposals[i].path === rawPath) {
                    proposals.splice(i, 1);
                  }
                }
                const proposalId = nextProposalId();
                proposals.push({
                  id: proposalId,
                  action: 'delete',
                  path: rawPath,
                  rationale,
                  originalContent: existing.content,
                  proposedContent: '',
                  status: 'pending',
                });
                ledger.recordFileDelete(rawPath, rationale);
                lastVerifyAfterFinalEdit = false;
                pushTrace('delete_file_or_folder', `${buildMode ? 'Deleted' : 'Staged deletion'} ${rawPath}`);
                pushExecutionEvent({
                  category: 'file',
                  status: buildMode ? 'success' : 'pending_approval',
                  tool: 'delete_file_or_folder',
                  title: `Delete ${rawPath}`,
                  detail: rationale,
                  path: rawPath,
                  proposalId,
                  deletions: existing.content.split('\n').length,
                });
                toolResult = { status: buildMode ? 'applied' : 'pending_user_permission', proposalId, path: rawPath };
              } else if (mergedMapNow.has(rawPath)) {
                const filtered = proposals.filter((p) => !(p.action === 'create' && p.path === rawPath));
                proposals.splice(0, proposals.length, ...filtered);
                ledger.recordFileDelete(rawPath, rationale);
                lastVerifyAfterFinalEdit = false;
                pushTrace('delete_file_or_folder', `Removed ${rawPath} from build workspace`);
                pushExecutionEvent({
                  category: 'file',
                  status: 'success',
                  tool: 'delete_file_or_folder',
                  title: `Delete ${rawPath}`,
                  detail: rationale,
                  path: rawPath,
                });
                toolResult = { status: buildMode ? 'applied' : 'removed_staged_file', path: rawPath };
              } else {
                const folderFiles = Array.from(mergedMapNow.keys()).filter(
                  (p) => p === rawPath || p.startsWith(`${rawPath}/`)
                );
                const folderMatch = getMergedWorkspaceFolders().some(
                  (fld) => fld === rawPath || fld.startsWith(`${rawPath}/`)
                );
                if (folderFiles.length === 0 && !folderMatch) {
                  toolResult = { error: `No file or folder found matching "${rawPath}".` };
                } else {
                  const proposalId = nextProposalId();
                  proposals.push({
                    id: proposalId,
                    action: 'delete_bulk',
                    path: rawPath,
                    deleteScope: 'folder',
                    affectedCount: folderFiles.length,
                    rationale,
                    originalContent: folderFiles.slice(0, 30).join('\n'),
                    proposedContent: '',
                    status: 'pending',
                  });
                  for (const df of folderFiles) {
                    ledger.recordFileDelete(df, rationale);
                  }
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('delete_file_or_folder', `${buildMode ? 'Deleted' : 'Staged deletion'} ${rawPath}/ (${folderFiles.length} files)`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'delete_file_or_folder',
                    title: `Delete folder ${rawPath}/ (${folderFiles.length} files)`,
                    detail: rationale,
                    path: rawPath,
                    proposalId,
                  });
                  toolResult = {
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    proposalId,
                    path: rawPath,
                    affectedFiles: folderFiles.length,
                  };
                }
              }
            }
          } else if (canonicalTool === 'rename_file_or_folder') {
            const checkedOld = validateWorkspaceRelativePath(args.path);
            const checkedNew = validateWorkspaceRelativePath(args.new_name);
            if (!checkedOld.ok) {
              toolResult = { error: `Invalid path: ${checkedOld.error}` };
            } else if (!checkedNew.ok) {
              toolResult = { error: `Invalid new_name: ${checkedNew.error}` };
            } else {
              const oldPath = checkedOld.path;
              const newRaw = checkedNew.path;
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Rename ${oldPath} to ${newRaw}`;
              const mergedNow = getMergedWorkspaceMap();
              const hasExact = mergedNow.has(oldPath);
              const hasPrefix = Array.from(mergedNow.keys()).some((k) => k.startsWith(`${oldPath}/`));
              if (!hasExact && !hasPrefix) {
                toolResult = { error: `Cannot rename missing file or folder: "${oldPath}".` };
              } else {
                const targetNewPath =
                  !newRaw.includes('/') && oldPath.includes('/')
                    ? `${oldPath.slice(0, oldPath.lastIndexOf('/'))}/${newRaw}`
                    : newRaw;
                const checkedTargetNew = validateWorkspaceRelativePath(targetNewPath);
                if (!checkedTargetNew.ok) {
                  toolResult = { error: `Invalid target path: ${checkedTargetNew.error}` };
                } else {
                  const proposalId = nextProposalId();
                  proposals.push({
                    id: proposalId,
                    action: 'rename',
                    path: oldPath,
                    newPath: checkedTargetNew.path,
                    rationale,
                    originalContent: oldPath,
                    proposedContent: checkedTargetNew.path,
                    status: 'pending',
                  });
                  ledger.recordFileModify(checkedTargetNew.path, `Renamed from ${oldPath}`);
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('rename_file_or_folder', `${buildMode ? 'Renamed' : 'Staged rename'} ${oldPath} → ${checkedTargetNew.path}`);
                  pushExecutionEvent({
                    category: 'file',
                    status: buildMode ? 'success' : 'pending_approval',
                    tool: 'rename_file_or_folder',
                    title: `Rename ${oldPath} -> ${checkedTargetNew.path}`,
                    detail: rationale,
                    path: oldPath,
                    newPath: checkedTargetNew.path,
                    proposalId,
                  });
                  toolResult = {
                    status: buildMode ? 'applied' : 'pending_user_permission',
                    proposalId,
                    oldPath,
                    newPath: checkedTargetNew.path,
                  };
                }
              }
            }
          } else if (canonicalTool === 'run_shell_command') {
            const command = typeof args.command === 'string' ? args.command.trim() : '';
            const rawCwd = typeof args.working_directory === 'string' ? args.working_directory.trim() : '';
            const rationale =
              typeof args.rationale === 'string' && args.rationale.trim()
                ? args.rationale.trim()
                : '';
            const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : 25000;
            const checkedCwd = validateWorkspaceRelativePath(rawCwd, { allowEmpty: true, allowDotDir: true });

            if (!command) {
              toolResult = { error: 'command cannot be empty.' };
            } else if (!checkedCwd.ok) {
              toolResult = { error: `Invalid working_directory: ${checkedCwd.error}` };
            } else {
              const safeCwd = checkedCwd.path;
              try {
                const segments = parseCommandSegments(command);
                const cwdAbs = safeCwd ? resolveConfinedWorkspacePath('/workspace', safeCwd) : '/workspace';
                for (const seg of segments) {
                  validateArgsForSandbox(seg.cmd, seg.args, '/workspace', cwdAbs);
                }

                const sensitivity = classifyCommandSensitivity(command);
                const cmdDecision = classifyBuildModeCommand({
                  buildMode,
                  command,
                  requiresApprovalInReviewMode: sensitivity.requiresApproval,
                  reviewReason: sensitivity.reason,
                });

                if (!cmdDecision.executeImmediately) {
                  const proposalId = nextProposalId();
                  proposals.push({
                    id: proposalId,
                    action: 'command',
                    path: safeCwd || workspace.name || '.',
                    command,
                    cwd: safeCwd,
                    rationale: rationale || cmdDecision.reason,
                    originalContent: '',
                    proposedContent: command,
                    status: 'pending',
                  });
                  pushTrace('run_shell_command', `Staged command "${command}" for explicit user approval`);
                  pushExecutionEvent({
                    category: 'command',
                    status: 'pending_approval',
                    tool: 'run_shell_command',
                    title: `Command pending approval: ${command}`,
                    detail: rationale || cmdDecision.reason,
                    command,
                    cwd: safeCwd || '.',
                    proposalId,
                  });
                  toolResult = {
                    status: 'pending_user_permission',
                    proposalId,
                    command,
                    cwd: safeCwd || '.',
                    requiresApproval: true,
                    reason: cmdDecision.reason,
                    message: 'Command staged for explicit user approval before execution.',
                  };
                } else {
                  const mergedMap = getMergedWorkspaceMap();
                  const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
                  const execRes = await runWorkspaceCommand({
                    sessionId: getAgentSandboxSid(),
                    workspaceName: suggestedWorkspaceName || workspace.name || 'workspace',
                    command,
                    cwd: safeCwd,
                    files: filesForRunner,
                    folders: getMergedWorkspaceFolders(),
                    timeoutMs,
                  });
                  const combinedLog = [execRes.stdout, execRes.stderr].filter(Boolean).join('\n').trim();
                  if (combinedLog) recentBuildLogs.push(combinedLog);
                  latestDiagnostics = parseCompilerDiagnostics(combinedLog);

                  const syncedProposals = syncSandboxCommandChangesToProposals({
                    proposals,
                    baseFilesMap: fileMap,
                    updatedFiles: execRes.updatedFiles,
                    deletedPaths: execRes.deletedPaths,
                    createdFolders: execRes.createdFolders,
                    buildMode: false,
                    createProposalId: () => nextProposalId(),
                  });
                  proposals.splice(0, proposals.length, ...syncedProposals);

                  ledger.setStage('build');
                  ledger.recordCommandRun(
                    command,
                    safeCwd || '.',
                    execRes.exitCode,
                    combinedLog ? combinedLog.slice(0, 200) : `Exit code ${execRes.exitCode}`
                  );

                  const isTestCmd = /\b(test|vitest|jest|unittest|pytest|node\s+--test)\b/i.test(command);
                  const isBuildCmd = /\b(build|tsc|eslint|lint|node\s+-c|py_compile|vite|javac|gcc|g\+\+)\b/i.test(
                    command
                  );

                  if (execRes.exitCode !== 0) {
                    buildFailureLoops++;
                    lastVerifyPassed = false;
                  } else {
                    if (sensitivity.requiresApproval && (isTestCmd || isBuildCmd)) {
                      lastVerifyPassed = true;
                      lastVerifyAfterFinalEdit = true;
                    }
                  }

                  let cmdProposalId: string | undefined;
                  if (sensitivity.requiresApproval) {
                    cmdProposalId = nextProposalId();
                    proposals.push({
                      id: cmdProposalId,
                      action: 'command',
                      path: safeCwd || workspace.name || '.',
                      command,
                      cwd: safeCwd,
                      rationale: rationale || cmdDecision.reason,
                      originalContent: '',
                      proposedContent: command,
                      commandOutput: combinedLog || `(exit code ${execRes.exitCode})`,
                      commandExitCode: execRes.exitCode,
                      status: 'approved',
                    });
                  }

                  pushTrace(
                    'run_shell_command',
                    `Ran "${command}" (exit ${execRes.exitCode})${execRes.exitCode === 0 ? '' : ' — failed'}`
                  );
                  const errDiag = execRes.exitCode !== 0 ? classifyExecutionError(combinedLog, command) : null;
                  pushExecutionEvent({
                    category: isTestCmd ? 'test' : isBuildCmd ? 'build' : 'command',
                    status: execRes.exitCode === 0 ? 'success' : 'error',
                    tool: 'run_shell_command',
                    title: command,
                    detail:
                      execRes.exitCode === 0
                        ? `Exited cleanly (0)`
                        : errDiag?.recoveryHint || `Failed with exit code ${execRes.exitCode}`,
                    command,
                    cwd: safeCwd || '.',
                    exitCode: execRes.exitCode,
                    output: combinedLog || `(exit code ${execRes.exitCode})`,
                    diagnostics: latestDiagnostics,
                    proposalId: cmdProposalId,
                  });
                  toolResult = {
                    exitCode: execRes.exitCode,
                    stdout: execRes.stdout,
                    stderr: execRes.stderr,
                    updatedFilesCount: execRes.updatedFiles.length,
                    createdFoldersCount: execRes.createdFolders.length,
                    diagnosticsCount: latestDiagnostics.length,
                    errorDiagnosis: errDiag,
                    retryAttemptsRemaining: Math.max(0, 5 - buildFailureLoops),
                  };
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                recentBuildLogs.push(msg);
                latestDiagnostics = parseCompilerDiagnostics(msg);
                buildFailureLoops++;
                ledger.recordCommandRun(command, safeCwd || '.', 1, msg);
                pushExecutionEvent({
                  category: 'command',
                  status: 'error',
                  tool: 'run_shell_command',
                  title: command,
                  detail: msg,
                  command,
                  cwd: safeCwd || '.',
                  exitCode: 1,
                  output: msg,
                  diagnostics: latestDiagnostics,
                });
                toolResult = {
                  exitCode: 1,
                  stdout: '',
                  stderr: msg,
                  error: msg,
                  errorDiagnosis: classifyExecutionError(msg, command),
                };
              }
            }
          } else if (canonicalTool === 'get_compiler_diagnostics') {
            const joinedLogs = recentBuildLogs.slice(-5).join('\n');
            latestDiagnostics = parseCompilerDiagnostics(joinedLogs);
            pushTrace('get_compiler_diagnostics', `Parsed ${latestDiagnostics.length} compiler diagnostic(s)`);
            pushExecutionEvent({
              category: 'diagnostic',
              status: latestDiagnostics.length > 0 ? 'error' : 'success',
              tool: 'get_compiler_diagnostics',
              title: `Compiler & build diagnostics (${latestDiagnostics.length})`,
              detail:
                latestDiagnostics.length > 0
                  ? latestDiagnostics[0].error_message
                  : 'No compiler errors found in recent logs',
              output: joinedLogs.slice(-2500),
              diagnostics: latestDiagnostics,
            });
            toolResult = {
              diagnostics: latestDiagnostics,
              recentLogTail: joinedLogs.slice(-2500),
              retryAttemptsUsed: buildFailureLoops,
              maxRetries: 5,
            };
          } else if (canonicalTool === 'run_automated_tests') {
            const mergedMap = getMergedWorkspaceMap();
            const explicitCmd = typeof args.test_command === 'string' ? args.test_command.trim() : '';
            const hasPyTests = Array.from(mergedMap.keys()).some((k) => /test.*\.py$/i.test(k));
            const inferredCmd = explicitCmd || (hasPyTests ? 'python3 -m unittest' : 'node --test');
            let cmdSens: { requiresApproval: boolean; reason: string } = { requiresApproval: false, reason: '' };
            let cmdParseError: string | null = null;
            if (explicitCmd) {
              try {
                cmdSens = classifyCommandSensitivity(explicitCmd);
              } catch (err) {
                cmdParseError = err instanceof Error ? err.message : String(err);
              }
            }

            if (cmdParseError) {
              const msg = `${cmdParseError} Use a simple test command or ";" / "&&" chaining without "|" or backticks.`;
              buildFailureLoops++;
              lastVerifyPassed = false;
              ledger.recordTestRun(inferredCmd, false, msg);
              pushExecutionEvent({
                category: 'test',
                status: 'error',
                tool: 'run_automated_tests',
                title: `Run tests: ${inferredCmd}`,
                detail: msg,
                command: inferredCmd,
                cwd: '.',
                exitCode: 1,
                output: msg,
              });
              toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg, error: msg };
            } else {
              const buildTestAllowed =
                !explicitCmd ||
                isAllowedAutomatedTestCommand(explicitCmd) ||
                (buildMode &&
                  classifyBuildModeCommand({
                    buildMode,
                    command: explicitCmd,
                    requiresApprovalInReviewMode: cmdSens.requiresApproval,
                    reviewReason: cmdSens.reason,
                  }).executeImmediately);

              if (!buildTestAllowed) {
                toolResult = {
                  passed: false,
                  command: explicitCmd,
                  exitCode: 1,
                  output: 'Custom shell commands are not permitted in run_automated_tests. Stage custom commands with run_shell_command for user approval.',
                };
              } else {
                const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
                try {
                  const execRes = await runWorkspaceCommand({
                    sessionId: getAgentSandboxSid(),
                    workspaceName: suggestedWorkspaceName || workspace.name || 'workspace',
                    command: inferredCmd,
                    cwd: '',
                    files: filesForRunner,
                    folders: getMergedWorkspaceFolders(),
                    timeoutMs: 30000,
                  });
                  const combined = [execRes.stdout, execRes.stderr].filter(Boolean).join('\n').trim();
                  if (combined) recentBuildLogs.push(combined);
                  latestDiagnostics = parseCompilerDiagnostics(combined);
                  ledger.setStage('test');
                  ledger.recordTestRun(
                    inferredCmd,
                    execRes.exitCode === 0,
                    combined.slice(0, 240) || `Exit code ${execRes.exitCode}`
                  );
                  if (execRes.exitCode !== 0) {
                    buildFailureLoops++;
                    lastVerifyPassed = false;
                  } else {
                    lastVerifyPassed = true;
                    lastVerifyAfterFinalEdit = true;
                  }
                  pushTrace(
                    'run_automated_tests',
                    `Tests "${inferredCmd}" ${execRes.exitCode === 0 ? 'passed' : `failed (exit ${execRes.exitCode})`}`
                  );
                  pushExecutionEvent({
                    category: 'test',
                    status: execRes.exitCode === 0 ? 'success' : 'error',
                    tool: 'run_automated_tests',
                    title: `Run tests: ${inferredCmd}`,
                    detail: execRes.exitCode === 0 ? 'All tests passed' : `Tests failed (exit ${execRes.exitCode})`,
                    command: inferredCmd,
                    cwd: '.',
                    exitCode: execRes.exitCode,
                    output: combined || `(exit code ${execRes.exitCode})`,
                    diagnostics: latestDiagnostics,
                  });
                  toolResult = {
                    passed: execRes.exitCode === 0,
                    command: inferredCmd,
                    exitCode: execRes.exitCode,
                    output: combined,
                    diagnostics: latestDiagnostics,
                  };
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  buildFailureLoops++;
                  lastVerifyPassed = false;
                  ledger.recordTestRun(inferredCmd, false, msg);
                  pushExecutionEvent({
                    category: 'test',
                    status: 'error',
                    tool: 'run_automated_tests',
                    title: `Run tests: ${inferredCmd}`,
                    detail: msg,
                    command: inferredCmd,
                    cwd: '.',
                    exitCode: 1,
                    output: msg,
                  });
                  toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg };
                }
              }
            }
          } else if (canonicalTool === 'launch_application') {
            const startCommand = typeof args.start_command === 'string' ? args.start_command : undefined;
            const entryHtmlPath = typeof args.entry_html_path === 'string' ? args.entry_html_path : undefined;
            const healthPath = typeof args.health_path === 'string' ? args.health_path : undefined;
            const launchRes = await launchWorkspaceApplication({
              ownerSid: req.hceSession!.sid,
              sandboxSessionId: getAgentSandboxSid(),
              workspaceName: suggestedWorkspaceName || workspace.name || 'workspace',
              filesMap: getMergedWorkspaceMap(),
              folders: getMergedWorkspaceFolders(),
              startCommand,
              entryHtmlPath,
              healthPath,
            });
            ledger.setStage('visual_inspect');
            if (launchRes.ok && launchRes.url) {
              lastLaunchedUrl = launchRes.url;
              ledger.markCompletionFlag('launched');
              ledger.recordCommandRun(
                `launch_application (${launchRes.commandLabel})`,
                '.',
                0,
                `HTTP ${launchRes.httpStatus ?? 200} ready at ${launchRes.url}`
              );
              pushTrace('launch_application', `App running at ${launchRes.url} (${launchRes.commandLabel})`);
              pushExecutionEvent({
                category: 'build',
                status: 'success',
                tool: 'launch_application',
                title: `Launch application (${launchRes.commandLabel})`,
                detail: `HTTP ${launchRes.httpStatus ?? 200} ready at ${launchRes.url}`,
                command: launchRes.commandLabel,
              });
            } else {
              ledger.recordError('runtime_error', launchRes.error || 'App launch failed');
              pushTrace('launch_application', `App launch failed: ${launchRes.error}`);
              pushExecutionEvent({
                category: 'build',
                status: 'error',
                tool: 'launch_application',
                title: 'Launch application failed',
                detail: launchRes.error || 'App launch failed',
                output: launchRes.error,
              });
            }
            toolResult = launchRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'open_application_preview') {
            const merged = getMergedWorkspaceMap();
            const requestedEntry = typeof args.entry_path === 'string' ? args.entry_path.replace(/^\/+/, '') : '';
            const entryPath =
              (requestedEntry && merged.has(requestedEntry) ? requestedEntry : '') ||
              ['dist/index.html', 'index.html', 'public/index.html', 'web/index.html'].find((p) => merged.has(p)) ||
              Array.from(merged.keys()).find((p) => p.toLowerCase().endsWith('.html')) ||
              '';
            if (!entryPath) {
              toolResult = { ok: false, error: 'No HTML entry file found in workspace to open preview.' };
            } else {
              prunePreviewSessions();
              const previewId = crypto.randomBytes(12).toString('hex');
              previewSessions.set(previewId, {
                id: previewId,
                ownerSid: req.hceSession!.sid,
                files: new Map(merged),
                updatedAt: Date.now(),
              });
              const pt = issueScopedToken({
                typ: 'preview',
                sid: req.hceSession!.sid,
                previewId,
              });
              const previewUrl = `/api/preview/s/${previewId}/${entryPath.split('/').map(encodeURIComponent).join('/')}?pt=${encodeURIComponent(pt)}`;
              const fullLocalUrl = `http://127.0.0.1:${actualPortForTool()}${previewUrl}`;
              lastLaunchedUrl = fullLocalUrl;
              ledger.setStage('visual_inspect');
              pushTrace('open_application_preview', `Synced ${merged.size} files to live preview (${entryPath})`);
              pushExecutionEvent({
                category: 'build',
                status: 'success',
                tool: 'open_application_preview',
                title: `Open live preview (${entryPath})`,
                detail: `Synced ${merged.size} workspace files`,
                path: entryPath,
              });
              toolResult = {
                ok: true,
                previewId,
                entryPath,
                previewUrl,
                localUrl: fullLocalUrl,
                fileCount: merged.size,
              };
            }
          } else if (
            canonicalTool === 'capture_viewport_screenshot' ||
            canonicalTool === 'capture_full_page_screenshot' ||
            canonicalTool === 'capture_ui_screenshot'
          ) {
            const fullPage = canonicalTool === 'capture_full_page_screenshot';
            const targetUrl =
              typeof args.target_url === 'string' && args.target_url.trim()
                ? args.target_url.trim()
                : lastLaunchedUrl || undefined;
            const entryPath = typeof args.entry_path === 'string' ? args.entry_path : undefined;
            const vw =
              typeof args.viewport_width === 'number'
                ? args.viewport_width
                : fullPage
                  ? 1440
                  : 1280;
            const vh =
              typeof args.viewport_height === 'number'
                ? args.viewport_height
                : fullPage
                  ? 900
                  : 800;
            const label =
              typeof args.label === 'string' && args.label.trim()
                ? args.label.trim()
                : `${fullPage ? 'Full page' : 'Viewport'} (${vw}x${vh})`;
            const waitForSelector =
              typeof args.wait_for_selector === 'string' ? args.wait_for_selector.trim() : undefined;

            const cap = await captureApplicationScreenshot({
              ownerSid: req.hceSession!.sid,
              targetUrl,
              filesMap: getMergedWorkspaceMap(),
              entryPath,
              serverPort: actualPortForTool(),
              viewportWidth: vw,
              viewportHeight: vh,
              fullPage,
              label,
              waitForSelector,
            });
            ledger.setStage('visual_inspect');

            if (cap.captured && cap.artifact && cap.pngBuffer) {
              recordScreenshotArtifact(cap.artifact);
              multimodalFollowUpParts.push({
                inlineData: { mimeType: 'image/png', data: cap.pngBuffer.toString('base64') },
              });
              multimodalFollowUpParts.push({
                text: `Captured screenshot ${cap.artifact.shotId} (${cap.width}x${cap.height}, ${cap.entryPath}). Call inspect_screenshot(shot_id="${cap.artifact.shotId}") to verify visual quality and resolve any defects.`,
              });
            }
            const telemetryDefects = deriveTelemetryDefects(cap.telemetry);
            pushTrace(
              canonicalTool,
              cap.captured && cap.artifact
                ? `Captured ${cap.width}x${cap.height} (${cap.artifact.shotId})${telemetryDefects.length > 0 ? ` — ${telemetryDefects.length} DOM defect(s)` : ''}`
                : `Capture failed (${cap.error || 'browser unavailable'})`
            );
            pushExecutionEvent({
              category: 'screenshot',
              status: cap.captured ? 'success' : 'error',
              tool: canonicalTool,
              title: cap.captured ? `Screenshot ${label}` : `Screenshot capture failed`,
              detail: cap.captured
                ? `${cap.width}x${cap.height} · ${telemetryDefects.length} DOM issue(s)`
                : cap.error || 'Browser unavailable',
            });
            toolResult = {
              captured: cap.captured,
              shotId: cap.artifact?.shotId,
              screenshotUrl: cap.artifact?.url,
              entryPath: cap.entryPath,
              width: cap.width,
              height: cap.height,
              fullPage,
              telemetry: cap.telemetry,
              telemetryDefects,
              layoutAudit: cap.layoutAudit,
              error: cap.error,
            };
          } else if (canonicalTool === 'capture_responsive_screenshots') {
            const targetUrl =
              typeof args.target_url === 'string' && args.target_url.trim()
                ? args.target_url.trim()
                : lastLaunchedUrl || undefined;
            const entryPath = typeof args.entry_path === 'string' ? args.entry_path : undefined;
            const fullPage = args.full_page !== false;
            const labelPrefix = typeof args.label_prefix === 'string' ? args.label_prefix.trim() : undefined;

            const suite = await captureResponsiveSuite({
              ownerSid: req.hceSession!.sid,
              targetUrl,
              filesMap: getMergedWorkspaceMap(),
              entryPath,
              serverPort: actualPortForTool(),
              fullPage,
              labelPrefix,
            });
            ledger.setStage('visual_inspect');

            const shotSummaries: Array<Record<string, unknown>> = [];
            for (const cap of suite.captures) {
              if (cap.captured && cap.artifact && cap.pngBuffer) {
                recordScreenshotArtifact(cap.artifact);
                multimodalFollowUpParts.push({
                  inlineData: { mimeType: 'image/png', data: cap.pngBuffer.toString('base64') },
                });
                multimodalFollowUpParts.push({
                  text: `Responsive ${cap.artifact.viewportLabel} screenshot ${cap.artifact.shotId} (${cap.width}x${cap.height}).`,
                });
                shotSummaries.push({
                  shotId: cap.artifact.shotId,
                  viewport: cap.artifact.viewportLabel,
                  width: cap.width,
                  height: cap.height,
                  url: cap.artifact.url,
                  defects: deriveTelemetryDefects(cap.telemetry),
                });
              }
            }
            pushTrace(
              'capture_responsive_screenshots',
              suite.ok
                ? `Captured ${shotSummaries.length} responsive screenshots (desktop, tablet, mobile)`
                : `Responsive capture failed: ${suite.error || 'browser unavailable'}`
            );
            pushExecutionEvent({
              category: 'screenshot',
              status: suite.ok ? 'success' : 'error',
              tool: 'capture_responsive_screenshots',
              title: `Responsive screenshots (${shotSummaries.length})`,
              detail: suite.ok ? 'Desktop, tablet, and mobile captured' : suite.error || 'Capture failed',
            });
            toolResult = {
              ok: suite.ok,
              shots: shotSummaries,
              error: suite.error,
            };
          } else if (canonicalTool === 'inspect_screenshot') {
            const shotId = typeof args.shot_id === 'string' ? args.shot_id.trim() : '';
            const question = typeof args.question === 'string' ? args.question.trim() : undefined;
            const visRes = await inspectScreenshotWithVision({
              shotId,
              ownerSid: req.hceSession!.sid,
              question,
              aiClient: injectedAi,
              forceInjectedGeminiClient: Boolean(options.aiClientFactory && injectedAi),
              providerOverride,
              signal: abortController.signal,
              envOptions,
            });
            ledger.setStage('visual_inspect');
            if (visRes.artifact) {
              const latestArt = getCapturedScreenshot(shotId);
              if (latestArt) recordScreenshotArtifact(latestArt);
            }
            if (visRes.pngBuffer) {
              multimodalFollowUpParts.push({
                inlineData: { mimeType: 'image/png', data: visRes.pngBuffer.toString('base64') },
              });
              multimodalFollowUpParts.push({
                text: `Visual inspection of ${shotId}: verdict=${visRes.inspection.verdict}. ${visRes.inspection.summary}`,
              });
            }
            if (visRes.inspection.verdict !== 'inspection_unavailable') {
              ledger.recordVisionInspection(
                shotId,
                visRes.inspection.summary,
                visRes.inspection.defects,
                visRes.inspection.verdict === 'passed' ? 'pass' : 'needs_fix'
              );
            } else if (visRes.inspection.defects.length > 0) {
              ledger.recordError('visual_defect', `${shotId}: ${visRes.inspection.defects.join('; ')}`);
            }
            pushTrace(
              'inspect_screenshot',
              `Inspected ${shotId}: ${visRes.inspection.verdict} (${visRes.inspection.defects.length} defect(s))`
            );
            pushExecutionEvent({
              category: 'screenshot',
              status: visRes.inspection.verdict === 'defects_found' ? 'error' : 'success',
              tool: 'inspect_screenshot',
              title: `Vision QA: ${visRes.inspection.verdict}`,
              detail: visRes.inspection.summary,
            });
            toolResult = {
              ok: visRes.ok,
              shotId,
              inspection: visRes.inspection,
              artifact: visRes.artifact,
            };
          } else if (canonicalTool === 'compare_screenshots') {
            const beforeShotId = typeof args.before_shot_id === 'string' ? args.before_shot_id.trim() : '';
            const afterShotId = typeof args.after_shot_id === 'string' ? args.after_shot_id.trim() : '';
            const goal = typeof args.goal === 'string' ? args.goal.trim() : undefined;
            const cmpRes = await compareScreenshotsWithVision({
              beforeShotId,
              afterShotId,
              ownerSid: req.hceSession!.sid,
              goal,
              aiClient: injectedAi,
              forceInjectedGeminiClient: Boolean(options.aiClientFactory && injectedAi),
              providerOverride,
              signal: abortController.signal,
              envOptions,
            });
            ledger.setStage('visual_inspect');
            const afterArt = getCapturedScreenshot(afterShotId);
            if (afterArt) {
              recordScreenshotArtifact(afterArt);
            }
            if (cmpRes.improved && cmpRes.remainingDefects.length === 0) {
              hasInspectedScreenshot = true;
              unresolvedVisualDefects = 0;
              ledger.recordVisionInspection(afterShotId, cmpRes.summary, [], 'pass');
            }
            pushTrace(
              'compare_screenshots',
              `Compared ${beforeShotId} → ${afterShotId}: ${cmpRes.improved ? 'Improved' : 'Needs refinement'} (${cmpRes.remainingDefects.length} remaining)`
            );
            pushExecutionEvent({
              category: 'screenshot',
              status: cmpRes.remainingDefects.length > 0 ? 'error' : 'success',
              tool: 'compare_screenshots',
              title: `Compare screenshots (${beforeShotId} → ${afterShotId})`,
              detail: cmpRes.summary,
            });
            toolResult = cmpRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'inspect_element') {
            const selector = typeof args.selector === 'string' ? args.selector.trim() : '';
            const targetUrl =
              typeof args.target_url === 'string' && args.target_url.trim()
                ? args.target_url.trim()
                : lastLaunchedUrl || undefined;
            const entryPath = typeof args.entry_path === 'string' ? args.entry_path : undefined;
            const vw = typeof args.viewport_width === 'number' ? args.viewport_width : 1280;
            const vh = typeof args.viewport_height === 'number' ? args.viewport_height : 800;
            const elemRes = await inspectPageElement({
              selector,
              targetUrl,
              filesMap: getMergedWorkspaceMap(),
              entryPath,
              serverPort: actualPortForTool(),
              viewportWidth: vw,
              viewportHeight: vh,
            });
            pushTrace(
              'inspect_element',
              elemRes.ok
                ? `Inspected "${selector}": ${elemRes.info?.foundCount ?? 0} match(es)`
                : `Element inspection failed (${elemRes.error})`
            );
            pushExecutionEvent({
              category: 'screenshot',
              status: elemRes.ok ? 'success' : 'error',
              tool: 'inspect_element',
              title: `Inspect DOM element "${selector}"`,
              detail: elemRes.ok ? `${elemRes.info?.foundCount ?? 0} match(es)` : elemRes.error || 'Inspection failed',
            });
            toolResult = elemRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'update_task_ledger') {
            const reqs = Array.isArray(args.requirements)
              ? args.requirements.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
              : [];
            if (reqs.length > 0) {
              ledger.upsertRequirements(
                reqs.map((label, idx) => ({
                  id: `req-${idx + 1}`,
                  label: label.trim(),
                  status: 'pending' as const,
                }))
              );
            }
            const completedReq =
              typeof args.completed_requirement === 'string' ? args.completed_requirement.trim() : '';
            if (completedReq) {
              ledger.upsertRequirements([
                {
                  id: `req-${completedReq.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 24)}`,
                  label: completedReq,
                  status: 'completed',
                  evidence: typeof args.summary === 'string' ? args.summary : undefined,
                },
              ]);
            }
            const stageRaw = typeof args.stage === 'string' ? args.stage.trim().toLowerCase() : '';
            const stageAliases: Record<string, EngineeringStage> = {
              intake: 'understand',
              understand: 'understand',
              inspecting: 'inspect',
              inspect: 'inspect',
              planning: 'plan',
              plan: 'plan',
              implementing: 'implement',
              implement: 'implement',
              building: 'build',
              build: 'build',
              testing: 'test',
              test: 'test',
              visual_qa: 'visual_inspect',
              visual_inspect: 'visual_inspect',
              recover: 'recover',
              verified: 'verify',
              verify: 'verify',
              reporting: 'report',
              report: 'report',
            };
            const mappedStage = stageAliases[stageRaw];
            if (mappedStage) {
              ledger.setStage(mappedStage);
            }
            pushTrace('update_task_ledger', `Updated task ledger (stage: ${ledger.currentStage})`);
            toolResult = {
              ok: true,
              stage: ledger.currentStage,
              snapshot: ledger.toContextSnapshot(),
            };
          } else if (canonicalTool === 'search_package_registry') {
            const ecosystem = typeof args.ecosystem === 'string' ? args.ecosystem : 'npm';
            const query = typeof args.query === 'string' ? args.query : '';
            const pkgRes = await searchPackageRegistry(ecosystem, query);
            pushTrace('search_package_registry', `Found ${pkgRes.packages.length} ${pkgRes.ecosystem} package(s) for "${pkgRes.query}"`);
            toolResult = pkgRes as unknown as Record<string, unknown>;
          } else if (canonicalTool === 'update_execution_checklist') {
            const rawItems = Array.isArray(args.items) ? args.items : [];
            const normalized = rawItems
              .filter((x): x is { id?: string; label?: string; status?: string } => Boolean(x && typeof x === 'object'))
              .slice(0, 8)
              .map((item, idx) => {
                const rawStatus = String(item.status || 'pending').toLowerCase();
                const status: 'pending' | 'in_progress' | 'completed' | 'failed' =
                  rawStatus === 'completed' || rawStatus === 'done'
                    ? 'completed'
                    : rawStatus === 'in_progress' || rawStatus === 'active'
                      ? 'in_progress'
                      : rawStatus === 'failed' || rawStatus === 'error'
                        ? 'failed'
                        : 'pending';
                return {
                  id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `step-${idx + 1}`,
                  label: typeof item.label === 'string' ? item.label.trim() : `Step ${idx + 1}`,
                  status,
                };
              });
            if (normalized.length > 0) {
              executionChecklist = normalized;
              sendEvent({ type: 'checklist', items: executionChecklist });
              pushTrace('update_execution_checklist', `Updated ${executionChecklist.length}-step progress checklist`);
            }
            toolResult = { ok: true, count: executionChecklist.length };
          } else if (canonicalTool === 'build_deliverable_package') {
            const rawTarget = typeof args.target === 'string' ? args.target.trim() : '';
            const validTargets: DeliverableTarget[] = [
              'android-apk',
              'windows-exe',
              'desktop-python',
              'macos-dmg',
              'linux-appimage',
              'source-zip',
            ];
            if (!validTargets.includes(rawTarget as DeliverableTarget)) {
              toolResult = {
                ok: false,
                errors: [`Unsupported build target "${rawTarget}". Valid targets: ${validTargets.join(', ')}.`],
              };
            } else {
              const target = rawTarget as DeliverableTarget;
              const buildRes = await buildDeliverablePackage({
                filesMap: getMergedWorkspaceMap(),
                target,
                appName:
                  (typeof args.app_name === 'string' && args.app_name.trim()) ||
                  suggestedWorkspaceName ||
                  workspace.name ||
                  'HCE App',
                packageId: typeof args.package_id === 'string' ? args.package_id : undefined,
                entryPath: typeof args.entry_path === 'string' ? args.entry_path : undefined,
              });
              if (buildRes.ok && buildRes.deliverable) {
                buildRes.deliverable = attachDownloadToken(buildRes.deliverable, req.hceSession!.sid);
                deliverables.push(buildRes.deliverable);
                sendEvent({ type: 'deliverables', items: deliverables });
                lastVerifyPassed = true;
                lastVerifyAfterFinalEdit = true;
                pushTrace('build_deliverable_package', `Packaged ${buildRes.deliverable.filename}`);
                pushExecutionEvent({
                  category: 'build',
                  status: 'success',
                  tool: 'build_deliverable_package',
                  title: `Package deliverable: ${buildRes.deliverable.filename}`,
                  detail: buildRes.deliverable.summary,
                  output: buildRes.commandOutput,
                });
              } else {
                buildFailureLoops++;
                if (buildRes.commandOutput) recentBuildLogs.push(buildRes.commandOutput);
                latestDiagnostics = buildRes.diagnostics;
                pushTrace('build_deliverable_package', `Packaging failed (${buildRes.errors.length} error(s))`);
                pushExecutionEvent({
                  category: 'build',
                  status: 'error',
                  tool: 'build_deliverable_package',
                  title: `Package deliverable (${target}) failed`,
                  detail: buildRes.errors[0] || `${buildRes.errors.length} error(s)`,
                  output: [buildRes.errors.join('\n'), buildRes.commandOutput || ''].filter(Boolean).join('\n'),
                  diagnostics: latestDiagnostics,
                });
              }
              toolResult = buildRes as unknown as Record<string, unknown>;
            }
          } else if (canonicalTool === 'replan_task') {
            hasPlan = true;
            const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
            const rootCause = typeof args.root_cause === 'string' ? args.root_cause.trim() : '';
            const nextPart =
              typeof args.next_part_to_execute === 'string' ? args.next_part_to_execute.trim() : '';
            const parts = Array.isArray(args.divide_and_conquer_parts)
              ? args.divide_and_conquer_parts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
              : [];
            const rawUpdatedChecklist = Array.isArray(args.updated_checklist) ? args.updated_checklist : [];
            if (rawUpdatedChecklist.length > 0) {
              executionChecklist = rawUpdatedChecklist
                .filter((x): x is { id?: string; label?: string; status?: string } => Boolean(x && typeof x === 'object'))
                .slice(0, 8)
                .map((item, idx) => {
                  const rawStatus = String(item.status || 'pending').toLowerCase();
                  const status: 'pending' | 'in_progress' | 'completed' | 'failed' =
                    rawStatus === 'completed' || rawStatus === 'done'
                      ? 'completed'
                      : rawStatus === 'in_progress' || rawStatus === 'active'
                        ? 'in_progress'
                        : rawStatus === 'failed' || rawStatus === 'error'
                          ? 'failed'
                          : 'pending';
                  return {
                    id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `step-${idx + 1}`,
                    label: typeof item.label === 'string' ? item.label.trim() : `Step ${idx + 1}`,
                    status,
                  };
                });
              sendEvent({ type: 'checklist', items: executionChecklist });
            } else if (parts.length > 0) {
              executionChecklist = parts.slice(0, 8).map((label, idx) => ({
                id: `part-${idx + 1}`,
                label: label.trim(),
                status: idx === 0 ? 'in_progress' : 'pending',
              }));
              sendEvent({ type: 'checklist', items: executionChecklist });
            }
            if (parts.length > 0 && !planManager.planSatisfied) {
              planManager.recordPlanReview({
                step,
                promptCoverageAudit: rootCause || goal || 'Divide-and-conquer replan',
                gapsFound: [],
                refinedPlanItems: parts,
                satisfied: planManager.planReviewCount + 1 >= planManager.requiredReviewLoops,
              });
              executionChecklist = planManager.getChecklistItems();
              sendEvent({ type: 'checklist', items: executionChecklist });
            }
            pushTrace(
              'replan_task',
              `${rootCause ? `Root cause: ${rootCause} · ` : ''}Next: ${nextPart || goal || 'Updated divide-and-conquer plan'} (${parts.length} sub-parts)`
            );
            pushExecutionEvent({
              category: 'planning',
              status: 'running',
              tool: 'replan_task',
              title: 'Replanned task breakdown',
              detail: rootCause ? `Root cause: ${rootCause}` : nextPart || goal || `${parts.length} sub-part(s)`,
            });
            toolResult = {
              ok: true,
              goal,
              rootCause,
              subPartsCount: parts.length,
              nextPartToExecute: nextPart,
            };
          } else if (canonicalTool === 'propose_firebase_setup' && mode === 'agent') {
            const rawProjectId =
              typeof args.project_id === 'string' ? args.project_id.trim().toLowerCase() : '';
              const projectId = rawProjectId.replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '') || 'hce-firebase-app';
              const projectName =
                typeof args.project_name === 'string' && args.project_name.trim()
                  ? args.project_name.trim()
                  : projectId;
              const rawPlatform = typeof args.platform === 'string' ? args.platform.trim().toLowerCase() : 'web';
              const platform: 'web' | 'android' | 'python' | 'fullstack' =
                rawPlatform === 'android' || rawPlatform === 'python' || rawPlatform === 'fullstack'
                  ? rawPlatform
                  : 'web';
              const databaseId =
                typeof args.database_id === 'string' && args.database_id.trim()
                  ? args.database_id.trim()
                  : '(default)';
              const firestoreRules =
                typeof args.firestore_rules === 'string' ? args.firestore_rules.trim() : '';
              const blueprintJson =
                typeof args.blueprint_json === 'string' ? args.blueprint_json.trim() : undefined;
              const firebaseJson =
                typeof args.firebase_json === 'string' && args.firebase_json.trim()
                  ? args.firebase_json.trim()
                  : JSON.stringify(
                      {
                        firestore: {
                          rules: 'firestore.rules',
                          indexes: 'firestore.indexes.json',
                        },
                      },
                      null,
                      2
                    );
              const firebasercJson = JSON.stringify({ projects: { default: projectId } }, null, 2);

              let sdkInitPath: string | undefined;
              if (typeof args.sdk_init_path === 'string' && args.sdk_init_path.trim()) {
                const checkedSdk = validateWorkspaceRelativePath(args.sdk_init_path);
                if (!checkedSdk.ok) {
                  toolResult = { error: `Invalid sdk_init_path: ${checkedSdk.error}` };
                  functionResponseParts.push({
                    functionResponse: { id: call.id, name: callName, response: toolResult },
                  });
                  continue;
                }
                sdkInitPath = checkedSdk.path;
              }
              const sdkInitContent =
                typeof args.sdk_init_content === 'string' ? args.sdk_init_content : undefined;

              const rawCfgPath =
                typeof args.config_file_path === 'string' && args.config_file_path.trim()
                  ? args.config_file_path
                  : 'firebase-applet-config.json';
              const checkedCfg = validateWorkspaceRelativePath(rawCfgPath);
              if (!checkedCfg.ok) {
                toolResult = { error: `Invalid config_file_path: ${checkedCfg.error}` };
                functionResponseParts.push({
                  functionResponse: { id: call.id, name: callName, response: toolResult },
                });
                continue;
              }
              const configFilePath = checkedCfg.path;

              const configFileContent =
                typeof args.config_file_content === 'string' && args.config_file_content.trim()
                  ? args.config_file_content.trim()
                  : JSON.stringify(
                      {
                        projectId,
                        appId: `1:000000000000:${platform}:${projectId}`,
                        apiKey: '',
                        authDomain: `${projectId}.firebaseapp.com`,
                        firestoreDatabaseId: databaseId,
                        storageBucket: `${projectId}.firebasestorage.app`,
                      },
                      null,
                      2
                    );
              const cliCommands = Array.isArray(args.cli_commands)
                ? args.cli_commands.filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
                : [
                    'npx firebase-tools login',
                    `npx firebase-tools projects:create ${projectId} --display-name "${projectName}"`,
                    `npx firebase-tools use ${projectId}`,
                    'npx firebase-tools deploy --only firestore:rules',
                  ];
              const rationale =
                typeof args.rationale === 'string' && args.rationale.trim()
                  ? args.rationale.trim()
                  : `Configure Firebase project "${projectId}" and deploy Firestore Security Rules with explicit user agreement.`;

              if (!firestoreRules) {
                toolResult = { error: 'firestore_rules is required so the user can review and agree to the security rules before connecting.' };
              } else {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                proposals.push({
                  id: proposalId,
                  action: 'firebase_setup',
                  path: projectId,
                  firebaseConfig: {
                    projectId,
                    projectName,
                    platform,
                    databaseId,
                    firestoreRules,
                    blueprintJson,
                    firebaseJson,
                    firebasercJson,
                    sdkInitPath,
                    sdkInitContent,
                    configFilePath,
                    configFileContent,
                    cliCommands,
                  },
                  rationale,
                  originalContent: '',
                  proposedContent: firestoreRules,
                  status: 'pending',
                });
                lastVerifyAfterFinalEdit = false;
                pushTrace('propose_firebase_setup', `Staged Firebase project "${projectId}" & Firestore Rules for user agreement`);
                pushExecutionEvent({
                  category: 'planning',
                  status: 'pending_approval',
                  tool: 'propose_firebase_setup',
                  title: `Stage Firebase setup (${projectId})`,
                  detail: 'Awaiting explicit user agreement for Firestore security rules',
                  proposalId,
                });
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId,
                  projectId,
                  message:
                    'Firebase project configuration and firestore.rules staged for explicit user agreement before creating/writing config files.',
                };
              }
          } else if (canonicalTool === 'deploy_to_free_hosting') {
            const provider = (typeof args.provider === 'string' ? args.provider.trim().toLowerCase() : 'hce-live-preview') as FreeHostingProvider;
            const projectName = typeof args.project_name === 'string' && args.project_name.trim() ? args.project_name.trim() : (suggestedWorkspaceName || workspace.name || 'my-project');
            const repoUrl = typeof args.repo_url === 'string' ? args.repo_url.trim() : undefined;
            const entryHtmlPath = typeof args.entry_html_path === 'string' ? args.entry_html_path.trim() : undefined;
            const buildOutputDir = typeof args.build_output_dir === 'string' ? args.build_output_dir.trim() : undefined;

            const deployRes = stageFreeHostingDeployment({
              provider,
              projectName,
              repoUrl,
              entryHtmlPath,
              buildOutputDir,
            });

            for (const fileToStage of deployRes.filesToCreate) {
              const checked = validateWorkspaceRelativePath(fileToStage.path);
              if (checked.ok) {
                const filePath = checked.path;
                const written = await formatAndUpsertFileProposal({
                  filePath,
                  content: fileToStage.content,
                  rationale: fileToStage.rationale,
                  isSurgicalEdit: false,
                });
                pushExecutionEvent({
                  category: 'file',
                  status: buildMode ? 'success' : 'pending_approval',
                  tool: 'deploy_to_free_hosting',
                  title: `Configure ${filePath}`,
                  detail: fileToStage.rationale,
                  path: filePath,
                  proposalId: written.proposalId,
                  additions: written.additions,
                  deletions: written.deletions,
                  formatterUsed: written.formatterUsed,
                });
              }
            }
            lastVerifyAfterFinalEdit = false;
            pushTrace('deploy_to_free_hosting', `Configured ${provider} free hosting (${deployRes.liveUrl})`);
            toolResult = {
              ok: true,
              status: buildMode ? 'applied' : 'pending_user_permission',
              provider: deployRes.provider,
              liveUrl: deployRes.liveUrl,
              previewUrl: deployRes.previewUrl,
              filesStaged: deployRes.filesToCreate.map((f) => f.path),
              instructions: deployRes.instructions,
              message: deployRes.message,
            };
          } else {
            toolResult = { error: `Tool "${callName}" is unavailable or unsupported.` };
          }
          } catch (toolErr) {
            const toolMsg = toolErr instanceof Error ? toolErr.message : String(toolErr);
            recentBuildLogs.push(toolMsg);
            buildFailureLoops++;
            pushExecutionEvent({
              category: 'command',
              status: 'error',
              tool: canonicalTool,
              title: `${callName} failed`,
              detail: toolMsg,
              output: toolMsg,
            });
            toolResult = { error: toolMsg };
          }

          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: callName,
              response: toolResult,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: [...functionResponseParts, ...multimodalFollowUpParts],
        });
      }

      ledger.setStage('report');
      const executionReport = ledger.buildVerifiedChangeReport();
      const changedFilesSummary = buildChangedFilesSummary(proposals, buildMode);

      // CRITICAL: Never terminate the agent communication lifecycle immediately after tool calls
      // without giving the model a final grounded synthesis turn to write a natural-language response.
      if (
        toolExecutionsCount > 0 &&
        (!finalReply ||
          finalReply.trim().length < 20 ||
          (executionReport.outstandingIssues.length > 0 && finalReply.trim().length < 80))
      ) {
        sendEvent({
          type: 'status',
          message: 'Summarizing verified execution results and preparing final response...',
          step: maxIterations,
        });
        try {
          const synthPrompt = buildPostToolSynthesisPrompt({
            prompt,
            report: executionReport,
            executionEvents,
            changedFilesSummary,
            hitMaxIterations: !finalReply,
          });
          const synthContents = compactAgentConversationContents(
            [
              ...contents,
              {
                role: 'user',
                parts: [{ text: synthPrompt }],
              },
            ],
            8
          );
          const synthRes = await generateWithProviderRouting({
            customGeminiClient: injectedAi,
            forceInjectedGeminiClient: Boolean(options.aiClientFactory && injectedAi),
            providerOverride,
            modelOverride,
            signal: abortController.signal,
            envOptions,
            contents: synthContents,
            systemInstruction: `${systemInstruction}\n\n=== FINAL RESPONSE SYNTHESIS ===\nAll tool calls have completed. Write a grounded final natural-language response based strictly on verified execution results.`,
            tools: undefined,
            needsTools: false,
            reasoning: 'deep',
            mode,
          });
          const synthText = (synthRes.response.text ?? '').trim();
          if (synthText) {
            finalReply = synthText;
            activeModelLabel = synthRes.model.label;
          }
        } catch (synthErr) {
          if (activeRun.cancelled || abortController.signal.aborted || isAbortLikeError(synthErr)) {
            throw synthErr;
          }
          console.warn('[HCE Agent Final Synthesis Fallback]', redactProviderSecrets(String(synthErr)));
        }
      }

      if (!finalReply) {
        finalReply = buildGroundedFallbackReply({
          report: executionReport,
          changedFilesSummary,
          executionEvents,
        });
      }

      const resolvedSuggestedWorkspaceName =
        suggestedWorkspaceName ||
        (!workspace.name.trim() && proposals.some((p) => p.action === 'create')
          ? 'hce-project'
          : '');
      const durationMs = Math.max(0, Date.now() - requestStartedAt);

      if (heartbeatTimer) clearInterval(heartbeatTimer);

      const progressUpdates = progressTracker.getUpdates();

      if (wantsStream) {
        sendEvent({ type: 'report', report: executionReport });
        sendEvent({
          type: 'done',
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          buildMode,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || undefined,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
          screenshots: capturedScreenshots,
          executionReport,
          progressUpdates,
          executionEvents,
          changedFilesSummary,
        });
        res.end();
      } else {
        res.json({
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          buildMode,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || undefined,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
          screenshots: capturedScreenshots,
          executionReport,
          progressUpdates,
          executionEvents,
          changedFilesSummary,
        });
      }
    } catch (err) {
      if (heartbeatTimer) clearInterval(heartbeatTimer);

      if (activeRun.cancelled || abortController.signal.aborted || isAbortLikeError(err)) {
        const durationMs = Math.max(0, Date.now() - requestStartedAt);
        const executionReport = ledger ? ledger.buildVerifiedChangeReport() : undefined;
        const changedFilesSummary = buildChangedFilesSummary(proposals, buildMode);
        const resolvedSuggestedWorkspaceName =
          suggestedWorkspaceName ||
          (!workspace.name.trim() && proposals.some((p) => p.action === 'create')
            ? 'hce-project'
            : '');
        const cancelReply =
          proposals.length > 0
            ? `Task cancelled by user after ${proposals.length} workspace update${proposals.length === 1 ? '' : 's'}. Completed work was preserved.`
            : 'Task cancelled by user.';
        const cancelledPayload = {
          type: 'cancelled',
          cancelled: true,
          requestId,
          reply: cancelReply,
          modelUsed: activeModelLabel,
          durationMs,
          buildMode,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || undefined,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
          screenshots: capturedScreenshots,
          executionReport,
          progressUpdates: progressTracker?.getUpdates() ?? [],
          executionEvents,
          changedFilesSummary,
        };
        if (wantsStream && !res.writableEnded) {
          sendEvent(cancelledPayload);
          res.end();
        } else if (!res.writableEnded) {
          res.status(499).json(cancelledPayload);
        }
        return;
      }

      if (err instanceof AiProviderRoutingError) {
        const cleanMsg = redactProviderSecrets(err.message);
        console.error('[HCE Provider Routing Error]', cleanMsg);
        if (streamStarted && !res.writableEnded) {
          sendEvent({ type: 'error', error: cleanMsg });
          res.end();
        } else if (!res.writableEnded) {
          res.status(err.statusCode).json({ error: cleanMsg });
        }
        return;
      }

      const parsed = parseGeminiError(err);
      const statusCode =
        typeof (err as { statusCode?: number })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : parsed.status && parsed.status >= 400 && parsed.status < 600
            ? parsed.status
            : 500;
      console.error('[HCE Agent Error]', redactProviderSecrets(err instanceof Error ? err.stack || err.message : String(err)));
      if (streamStarted && !res.writableEnded) {
        sendEvent({ type: 'error', error: redactProviderSecrets(parsed.message) });
        res.end();
      } else if (!res.writableEnded) {
        res.status(statusCode).json({ error: redactProviderSecrets(parsed.message) });
      }
    } finally {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      activeAgentRuns.delete(requestId);
    }
  });

  app.all('/api/*', (req, res) => {
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.path}`,
    });
  });

  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (req.path.startsWith('/api/')) {
      const msg = err instanceof Error ? err.message : 'Invalid API request.';
      res.status(400).json({ error: msg });
      return;
    }
    next(err);
  });

  const sockets = new Set<Socket>();
  const httpServer = http.createServer(app);
  httpServer.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  let viteMiddlewareServer: { close: () => Promise<void> } | null = null;

  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === 'true';
    if (disableHmr) {
      const noOpViteClient = `
const sheetsMap = new Map();
const linkSheetsMap = new Map();
if ("document" in globalThis) {
  document.querySelectorAll("style[data-vite-dev-id]").forEach((el) => {
    const id = el.getAttribute("data-vite-dev-id");
    if (id) sheetsMap.set(id, el);
  });
  document.querySelectorAll('link[rel="stylesheet"][data-vite-dev-id]').forEach((el) => {
    const id = el.getAttribute("data-vite-dev-id");
    if (id) linkSheetsMap.set(id, el);
  });
}
export function updateStyle(id, content) {
  if (linkSheetsMap.has(id)) return;
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement("style");
    style.setAttribute("type", "text/css");
    style.setAttribute("data-vite-dev-id", id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  if (linkSheetsMap.has(id)) {
    document.querySelectorAll(\`link[rel="stylesheet"][data-vite-dev-id="\${CSS.escape(id)}"]\`).forEach((el) => el.remove());
    linkSheetsMap.delete(id);
  }
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return {
    data: {},
    accept: noop,
    acceptExports: noop,
    dispose: noop,
    prune: noop,
    decline: noop,
    invalidate: noop,
    on: noop,
    off: noop,
    send: noop,
  };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== "." && url[0] !== "/") return url;
  const pathname = url.replace(/[?#].*$/, "");
  const { search, hash } = new URL(url, "http://vite.dev");
  return \`\${pathname}?\${queryToInject}\${search ? "&" + search.slice(1) : ""}\${hash || ""}\`;
}
export class ErrorOverlay {}
`;
      app.get('/@vite/client', (_req, res) => {
        res.type('application/javascript; charset=utf-8').send(noOpViteClient);
      });
    }
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : true,
        ws: disableHmr ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    viteMiddlewareServer = vite;
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  const terminalWss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    if (reqUrl.pathname !== '/api/terminal/ws') {
      // Leave other upgrade paths (such as Vite HMR) untouched
      return;
    }

    const originHeader = req.headers.origin;
    const expectedHost = (
      (Array.isArray(req.headers['x-forwarded-host'])
        ? req.headers['x-forwarded-host'][0]
        : req.headers['x-forwarded-host']) ||
      req.headers.host ||
      ''
    )
      .split(',')[0]
      .trim()
      .toLowerCase();

    if (typeof originHeader === 'string' && originHeader.trim()) {
      try {
        const parsedOrigin = new URL(originHeader.trim());
        if (!expectedHost || parsedOrigin.host.toLowerCase() !== expectedHost) {
          socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    terminalWss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
      const sendJson = (payload: unknown) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      };

      const initialToken = reqUrl.searchParams.get('token') || '';
      let authenticatedSid: string | null = null;
      if (initialToken) {
        const verified = verifySessionToken(initialToken);
        if (!verified) {
          sendJson({ type: 'error', message: 'Invalid or expired HCE session token.' });
          ws.close(4401, 'Unauthorized');
          return;
        }
        authenticatedSid = verified.sid;
      }

      const attachedDetachers = new Map<string, () => void>();
      const attachToSession = (sessionId: string) => {
        if (!authenticatedSid) return;
        if (attachedDetachers.has(sessionId)) return;
        const attached = terminalSessionManager.attachListener(sessionId, authenticatedSid, (ev) => {
          sendJson(ev);
        });
        if (!attached) {
          sendJson({ type: 'error', sessionId, message: 'Terminal session not found.' });
          return;
        }
        attachedDetachers.set(sessionId, attached.detach);
        sendJson({ type: 'ready', session: attached.session, scrollback: attached.scrollback });
      };

      const authTimeout = authenticatedSid
        ? null
        : setTimeout(() => {
            if (!authenticatedSid) {
              sendJson({ type: 'error', message: 'WebSocket authentication timeout.' });
              ws.close(4401, 'Unauthorized');
            }
          }, 5000);

      ws.on('message', (rawData) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(rawData.toString()) as Record<string, unknown>;
        } catch {
          sendJson({ type: 'error', message: 'Invalid JSON payload.' });
          return;
        }

        const type = typeof msg.type === 'string' ? msg.type : '';
        if (type === 'auth') {
          const token = typeof msg.token === 'string' ? msg.token : '';
          const verified = verifySessionToken(token);
          if (!verified) {
            sendJson({ type: 'error', message: 'Invalid or expired HCE session token.' });
            ws.close(4401, 'Unauthorized');
            return;
          }
          authenticatedSid = verified.sid;
          if (authTimeout) clearTimeout(authTimeout);
          sendJson({ type: 'authenticated', sid: verified.sid });
          return;
        }

        if (!authenticatedSid) {
          sendJson({ type: 'error', message: 'Authenticate first.' });
          return;
        }

        if (type === 'attach') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (sessionId) {
            attachToSession(sessionId);
            if (typeof msg.cols === 'number' && typeof msg.rows === 'number') {
              terminalSessionManager.resize(sessionId, authenticatedSid, msg.cols, msg.rows);
            }
          }
          return;
        }

        if (type === 'create') {
          const rawFiles = Array.isArray(msg.files)
            ? (msg.files as Array<{ path?: unknown; content?: unknown }>)
                .filter((f) => typeof f?.path === 'string' && typeof f?.content === 'string')
                .map((f) => ({ path: f.path as string, content: f.content as string }))
            : [];
          const rawFolders = Array.isArray(msg.folders)
            ? (msg.folders as unknown[]).filter((f): f is string => typeof f === 'string')
            : [];
          void terminalSessionManager
            .createSession({
              ownerSid: authenticatedSid,
              workspaceSessionKey:
                typeof msg.workspaceSessionKey === 'string' && msg.workspaceSessionKey.trim()
                  ? `${authenticatedSid}:${msg.workspaceSessionKey.trim()}`
                  : `${authenticatedSid}:interactive`,
              workspaceName:
                typeof msg.workspaceName === 'string' && msg.workspaceName.trim()
                  ? msg.workspaceName.trim()
                  : 'workspace',
              localWorkspaceRoot:
                (typeof msg.localWorkspaceRoot === 'string' &&
                  canBindLocalWorkspace(req as unknown as express.Request) &&
                  msg.localWorkspaceRoot.trim()) ||
                localWorkspaceRootsBySid.get(authenticatedSid) ||
                process.env.HCE_WORKSPACE_ROOT?.trim() ||
                undefined,
              shellId: typeof msg.shellId === 'string' ? (msg.shellId as ShellId) : undefined,
              title: typeof msg.title === 'string' ? msg.title : undefined,
              initialRelCwd: typeof msg.initialRelCwd === 'string' ? msg.initialRelCwd : undefined,
              cols: typeof msg.cols === 'number' ? msg.cols : undefined,
              rows: typeof msg.rows === 'number' ? msg.rows : undefined,
              files: rawFiles,
              folders: rawFolders,
            })
            .then((created) => {
              attachToSession(created.id);
            })
            .catch((err) => {
              sendJson({
                type: 'error',
                message: err instanceof Error ? err.message : 'Failed to create terminal session.',
              });
            });
          return;
        }

        if (type === 'input') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          const data = typeof msg.data === 'string' ? msg.data : '';
          if (sessionId && data) {
            terminalSessionManager.writeInput(sessionId, authenticatedSid, data);
          }
          return;
        }

        if (type === 'resize') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          const cols = typeof msg.cols === 'number' ? msg.cols : 100;
          const rows = typeof msg.rows === 'number' ? msg.rows : 28;
          if (sessionId) {
            terminalSessionManager.resize(sessionId, authenticatedSid, cols, rows);
          }
          return;
        }

        if (type === 'signal') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (sessionId) {
            void terminalSessionManager.interruptForeground(sessionId, authenticatedSid);
          }
          return;
        }

        if (type === 'sync') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          const rawFiles = Array.isArray(msg.files)
            ? (msg.files as Array<{ path?: unknown; content?: unknown }>)
                .filter((f) => typeof f?.path === 'string' && typeof f?.content === 'string')
                .map((f) => ({ path: f.path as string, content: f.content as string }))
            : undefined;
          const rawFolders = Array.isArray(msg.folders)
            ? (msg.folders as unknown[]).filter((f): f is string => typeof f === 'string')
            : undefined;
          if (sessionId) {
            void terminalSessionManager
              .syncSessionFiles({
                sessionId,
                ownerSid: authenticatedSid,
                files: rawFiles,
                folders: rawFolders,
              })
              .then((synced) => {
                if (synced) {
                  sendJson({ type: 'synced', sessionId, ...synced });
                }
              });
          }
          return;
        }

        if (type === 'close') {
          const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId : '';
          if (sessionId) {
            attachedDetachers.get(sessionId)?.();
            attachedDetachers.delete(sessionId);
            void terminalSessionManager.killSession(sessionId, authenticatedSid);
          }
        }
      });

      ws.on('close', () => {
        if (authTimeout) clearTimeout(authTimeout);
        for (const detach of attachedDetachers.values()) {
          detach();
        }
        attachedDetachers.clear();
      });
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('error', onError);
      reject(err);
    };
    httpServer.once('error', onError);
    httpServer.listen(serverPort, listenHost, () => {
      httpServer.off('error', onError);
      const boundAddr = httpServer.address();
      if (typeof boundAddr === 'object' && boundAddr && boundAddr.port > 0) {
        resolvedListenPort = boundAddr.port;
      }
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : serverPort;
  resolvedListenPort = actualPort;
  const displayHost = listenHost === '0.0.0.0' ? 'localhost' : listenHost;
  console.log(`Hafiz Code Editor (HCE) server running at http://${displayHost}:${actualPort}`);

  let closed = false;
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    await Promise.all([
      killAllWorkspaceProcesses().catch(() => undefined),
      shutdownAllInteractiveTerminals().catch(() => undefined),
      shutdownAllLaunchedApps().catch(() => undefined),
    ]);
    await new Promise<void>((resolve) => {
      terminalWss.close(() => resolve());
    }).catch(() => undefined);
    if (viteMiddlewareServer) {
      await viteMiddlewareServer.close().catch(() => undefined);
    }
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {
        // ignore socket destroy failures
      }
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  };

  return {
    app,
    server: httpServer,
    port: actualPort,
    host: listenHost,
    shutdown,
  };
}

function isDirectCliEntry(): boolean {
  const invokedPath = process.argv[1];
  if (!invokedPath) return false;
  try {
    const resolvedInvoked = fs.existsSync(invokedPath)
      ? fs.realpathSync(invokedPath)
      : path.resolve(invokedPath);
    const resolvedSelf = fs.existsSync(__filename)
      ? fs.realpathSync(__filename)
      : path.resolve(__filename);
    if (process.platform === 'win32') {
      return resolvedInvoked.toLowerCase() === resolvedSelf.toLowerCase();
    }
    return resolvedInvoked === resolvedSelf;
  } catch {
    return false;
  }
}

if (isDirectCliEntry()) {
  void startServer().catch((err) => {
    console.error('[HCE] Failed to start server:', err);
    process.exit(1);
  });
}
