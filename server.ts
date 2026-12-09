import crypto from 'node:crypto';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import type { Socket } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import type { Content, Part } from '@google/genai';
import {
  clearGeminiApiKeyFromEnv,
  getGeminiConfigStatus,
  isPlaceholderOrEmptyApiKey,
  loadHceEnv,
  resolveAppRootDir,
  saveGeminiApiKeyToEnv,
} from './server/envConfig.ts';
import {
  DEFAULT_GEMINI_MODEL_LABEL,
  generateWithModelFallback,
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
  killAllWorkspaceProcesses,
  killWorkspaceProcess,
  parseCommandSegments,
  resolveConfinedWorkspacePath,
  runWorkspaceCommand,
  validateArgsForSandbox,
} from './server/terminalRunner.ts';
import { detectInstalledToolchains } from './server/toolchain.ts';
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
  applyContiguousPatch,
  listDirectoryTree,
  readFileLinesWindow,
  searchCodebaseRegex,
} from './server/workspaceTools.ts';
import { captureUiScreenshot, getSnapshotFile, verifySnapshotToken } from './server/uiSnapshot.ts';
import {
  buildDeliverablePackage,
  buildHcePythonDesktopInstallerKit,
  resolveSafeBuildArtifactPath,
  type BuildDeliverableMeta,
  type DeliverableTarget,
} from './server/appBuilder.ts';
import { applyStagedChangesToVirtualMap } from './server/projectVerifier.ts';
import { AGENT_ENGINEERING_TRAINING } from './server/agentTrainingKnowledge.ts';
import { compactAgentConversationContents } from './server/contextCompactor.ts';
import { ACTIVE_HCE_TOOL_DECLARATIONS } from './server/toolRegistry.ts';
import {
  createRateLimiter,
  enforceSameOriginMutation,
  extractBearerToken,
  isAccessCodeRequired,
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
  prompt: string;
  mode?: 'agent' | 'ask';
  reasoning?: 'fast' | 'deep';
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
  status: 'pending';
}

interface TraceStep {
  id: string;
  tool: string;
  summary: string;
}

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (isPlaceholderOrEmptyApiKey(apiKey)) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: apiKey!.trim(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}



const HCE_APP_KNOWLEDGE = `
Hafiz Code Editor (HCE) Complete Product Knowledge (use this to answer any user question about HCE accurately):
Creator & Origins:
- Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University.
- When asked who created HCE, who built it, or about its origins, always state that it was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. Never claim or mention any external code editor.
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
}

export interface StartServerOptions {
  host?: string;
  port?: number;
  isProd?: boolean;
  distDir?: string;
  appRootDir?: string;
  userDataDir?: string;
  desktopMode?: boolean;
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

  if (envLoadSummary.loadedFiles.length > 0) {
    console.log(
      `[HCE] Loaded .env configuration (${envLoadSummary.geminiConfigured ? 'GEMINI_API_KEY ready' : 'GEMINI_API_KEY not set'})`
    );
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
    res.json({
      ok: true,
      service: 'hafiz-code-editor',
      geminiConfigured: !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY),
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

  app.get('/api/toolchain/status', requireApiSession, async (_req, res) => {
    try {
      const report = await detectInstalledToolchains();
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to inspect installed toolchains.',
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

      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error:
            'GEMINI_API_KEY is missing or unconfigured. Add it in HCE Settings -> AI & Backend Configuration or set GEMINI_API_KEY in your .env file.',
        });
        return;
      }

      const result = await generateWithModelFallback({
        generateContent: (params) => ai.models.generateContent(params),
        contents: parsed.contents,
        systemInstruction: parsed.systemInstruction,
        tools: undefined,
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
      const parsedErr = parseGeminiError(err);
      const statusCode =
        parsedErr.status && parsedErr.status >= 400 && parsedErr.status < 600
          ? parsedErr.status
          : 500;
      console.error('[HCE Preview AI Gateway Error]', err);
      res.status(statusCode).json({ error: parsedErr.message });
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

      if (wantsStream) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders?.();
        res.setTimeout?.(0);
        streamStarted = true;
      }

      const result = await runWorkspaceCommand({
        sessionId,
        workspaceName,
        command,
        cwd,
        files: filesList,
        folders,
        timeoutMs,
        gitContext,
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

      const ai = createGeminiClient();
      if (!ai) {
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

      const result = await generateWithModelFallback({
        generateContent: (params) => ai.models.generateContent(params),
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        systemInstruction,
        tools: undefined,
        reasoning: 'fast',
        mode: 'ask',
        backoffMs: 300,
        maxPasses: 1,
      });

      const rawText = result.response.text ?? '';
      const completion = cleanInlineCompletionOutput(rawText, prefix, suffix);
      res.json({
        completion,
        modelUsed: result.model.label,
      });
    } catch (err) {
      const parsed = parseGeminiError(err);
      res.status(parsed.status && parsed.status >= 400 && parsed.status < 600 ? parsed.status : 503).json({
        completion: '',
        error: parsed.message,
      });
    }
  });

  app.post('/api/agent/chat', requireApiSession, aiRateLimiter, async (req: AuthenticatedRequest, res) => {
    const wantsStream = req.body?.stream !== false;
    let streamStarted = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

    const sendEvent = (payload: Record<string, unknown>) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`${JSON.stringify(payload)}\n`);
      }
    };

    try {
      const body = req.body as Partial<AgentChatRequest>;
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

      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error:
            'GEMINI_API_KEY is missing or unconfigured. Open HCE Settings -> AI & Backend Configuration to save your Gemini API key, or set GEMINI_API_KEY in your .env file.',
        });
        return;
      }

      if (wantsStream) {
        res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.flushHeaders?.();
        streamStarted = true;
        sendEvent({ type: 'status', message: 'Analyzing request & workspace...', step: 0 });
        heartbeatTimer = setInterval(() => {
          sendEvent({ type: 'heartbeat', ts: Date.now() });
        }, 8000);
      }

      res.setTimeout?.(0);

      const mode = 'agent' as const;
      const reasoning = 'deep' as const;
      const workspace = body.workspace;
      const requestStartedAt = Date.now();
      const startedWithEmptyWorkspace =
        !workspace.name.trim() && workspace.files.length === 0;
      const buildIntent = detectProjectBuildIntent(prompt);
      const enforcePlanningLoops = requiresStructuredPlanningLoop(prompt);
      const planManager = new IterativePlanManager();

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

      const traces: TraceStep[] = [];
      const proposals: StagedProposal[] = [];
      const recentBuildLogs: string[] = [];
      let latestDiagnostics: CompilerDiagnosticItem[] = [];
      let executionChecklist: Array<{
        id: string;
        label: string;
        status: 'pending' | 'in_progress' | 'completed' | 'failed';
      }> = [];
      const deliverables: BuildDeliverableMeta[] = [];
      let buildFailureLoops = 0;
      let suggestedWorkspaceName = '';
      let lastVerifyPassed = false;
      let lastVerifyAfterFinalEdit = false;
      let nudgesUsed = 0;
      let readFilesCount = (body.contextFiles ?? []).length;
      let hasPlan = false;

      const getMergedWorkspaceMap = () =>
        applyStagedChangesToVirtualMap(workspace.files, proposals);

      const getMergedWorkspaceFolders = () => {
        const set = new Set(workspace.folders);
        for (const p of proposals) {
          if (p.action === 'create_folder' && !p.isWorkspaceRoot && p.path) {
            set.add(p.path.replace(/^\/+|\/+$/g, ''));
          }
        }
        return Array.from(set);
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
        'You are the autonomous Senior Software Architect & App-Builder Agent inside Hafiz Code Editor (HCE).',
        'Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. When asked about your creator, origins, or who built HCE, always state that it was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. Never claim or mention any external code editor.',
        SHARIAH_POLICY_INSTRUCTION,
        HCE_APP_KNOWLEDGE,
        AGENT_ENGINEERING_TRAINING,
        mode === 'agent'
          ? [
              'EXECUTION PROTOCOL (Observe -> 5x Plan Review -> 5x Per-Item Loop -> Verify -> Deliver):',
              '1. INTAKE: Inspect existing workspace files with `list_directory_tree`, `search_codebase`, and `read_file_lines` before planning.',
              '2. 5-PASS PLAN & PROMPT REVIEW LOOP: Draft initial plan with `set_implementation_plan` (Pass 1/5), then call `review_implementation_plan` sequentially (Pass 2/5 -> 5/5+) reviewing EVERY prompt requirement, edge case, API, and test until `satisfied: true` and `gaps_found` is empty. Workspace mutations stay blocked until approved.',
              '3. 5-LOOP PER-ITEM EXECUTION: Tackle EACH planned item via `iterate_plan_item` (up to 5 implement/inspect/verify/refine passes until resolved with `verification_evidence`). You may batch multiple `write_file_content` / `patch_file_content` edits together in the same turn for the active item to save tokens. If `Workspace Name: (No Folder Opened)` on a new project build, first call `propose_create_folder` with `isWorkspaceRoot: true`. NEVER leave TODO stubs. Use `propose_firebase_setup` for Firebase rules agreement.',
              '4. SELF-HEALING VERIFICATION: Run `verify_workspace_project`, `run_automated_tests`, or `run_shell_command`. On errors, call `get_compiler_diagnostics()`, `replan_task`, patch with `patch_file_content`, and re-verify (up to 5 attempts). Use `capture_ui_screenshot` for web UIs, and `build_deliverable_package` for `.apk`, `.exe`, `desktop-python`, `.dmg`, or `.AppImage`.',
              '5. PROMPT WRITING: When asked to write a prompt only, put it inside a ```prompt ... ``` fence without mutating files.',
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
      let activeModelLabel = DEFAULT_GEMINI_MODEL_LABEL;
      let lastActionDescription = enforcePlanningLoops
        ? 'Planning Phase — analyzing prompt & workspace (Review 0/5)...'
        : buildIntent.isComplexProject
          ? 'Designing multi-folder architecture & module layout...'
          : 'Inspecting workspace & preparing response...';
      const maxIterations = 96;

      for (let step = 0; step < maxIterations; step++) {
        if (step > 0) {
          await new Promise<void>((resolve) => setTimeout(resolve, 650));
        }
        sendEvent({
          type: 'status',
          message: lastActionDescription,
          step: step + 1,
        });

        const compactedContents = compactAgentConversationContents(contents, 4);

        const result = await generateWithModelFallback({
          generateContent: (params) => ai.models.generateContent(params),
          contents: compactedContents,
          systemInstruction,
          tools,
          reasoning,
          mode,
          onRetryWait: ({ message }) => {
            sendEvent({
              type: 'status',
              message,
              step: step + 1,
            });
          },
          onModelSwitch: ({ fromModelId, toLabel }) => {
            sendEvent({
              type: 'status',
              message: `${fromModelId} is busy — failing over to ${toLabel}...`,
              step: step + 1,
            });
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
            enforcePlanningLoops: enforcePlanningLoops || hasPlan || proposals.length > 0,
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

        if (responseText) {
          const firstLine = responseText.split('\n')[0].trim();
          if (firstLine) {
            sendEvent({
              type: 'status',
              message: firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine,
              step: step + 1,
            });
          }
        }

        if (candidateContent) {
          contents.push(candidateContent);
        }

        const functionResponseParts: Part[] = [];
        const multimodalFollowUpParts: Part[] = [];

        for (const call of calls) {
          const callName = call.name ?? '';
          const args = (call.args ?? {}) as Record<string, unknown>;
          const liveToolMsg = formatToolLiveStatus(callName, args);
          lastActionDescription = liveToolMsg;
          sendEvent({
            type: 'status',
            message: liveToolMsg,
            step: step + 1,
          });
          let toolResult: Record<string, unknown>;

          if (callName === 'set_implementation_plan' && mode === 'agent') {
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
          } else if (callName === 'review_implementation_plan' && mode === 'agent') {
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
            toolResult = reviewRes as unknown as Record<string, unknown>;
          } else if (callName === 'iterate_plan_item' && mode === 'agent') {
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
            }
            toolResult = iterRes as unknown as Record<string, unknown>;
          } else if (callName === 'propose_create_folder' && mode === 'agent') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedFolder = validateWorkspaceRelativePath(args.folderPath);
              const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
              if (!checkedFolder.ok) {
                toolResult = { error: `Invalid folderPath: ${checkedFolder.error}` };
              } else {
                const cleanFolder = checkedFolder.path;
                const rationale =
                  typeof args.rationale === 'string'
                    ? args.rationale
                    : isWorkspaceRoot
                      ? `Initialize workspace root folder "${cleanFolder}".`
                      : `Create project subfolder "${cleanFolder}".`;

                if (isWorkspaceRoot && !suggestedWorkspaceName) {
                  suggestedWorkspaceName = cleanFolder.split('/')[0];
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
                pushTrace(
                  'propose_create_folder',
                  isWorkspaceRoot
                    ? `Staged workspace root folder "${cleanFolder}"`
                    : `Staged folder "${cleanFolder}/"`
                );
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId,
                  folderPath: cleanFolder,
                  isWorkspaceRoot,
                  message: isWorkspaceRoot
                    ? 'Workspace root folder staged for user approval.'
                    : 'Project subfolder staged for user approval.',
                };
              }
            }
          } else if (callName === 'verify_workspace_project' && mode === 'agent') {
            const verifyCommand =
              typeof args.verifyCommand === 'string' ? args.verifyCommand.trim() : undefined;
            if (verifyCommand) {
              const sens = classifyCommandSensitivity(verifyCommand);
              const allowedSingleScript = (() => {
                try {
                  const segs = parseCommandSegments(verifyCommand);
                  if (segs.length !== 1 || segs[0].redirectOut) return false;
                  const s = segs[0];
                  validateArgsForSandbox(s.cmd, s.args, '/workspace', '/workspace');
                  return (
                    isAllowedAutomatedTestCommand(verifyCommand) ||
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
            });
            lastVerifyPassed = verifyRes.passed;
            lastVerifyAfterFinalEdit = true;
            if (!verifyRes.passed) {
              buildFailureLoops++;
              const errLog = [...verifyRes.errors, verifyRes.commandOutput || ''].filter(Boolean).join('\n');
              recentBuildLogs.push(errLog);
              latestDiagnostics = parseCompilerDiagnostics(errLog);
            }
            pushTrace(
              'verify_workspace_project',
              verifyRes.passed
                ? `Verified ${verifyRes.checkedFiles} files${verifyCommand ? ` & ran "${verifyCommand}"` : ''} — Passed`
                : `Verification found ${verifyRes.errors.length} issue(s)`
            );
            toolResult = verifyRes as unknown as Record<string, unknown>;
          } else if (callName === 'list_directory_tree') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const maxDepth = typeof args.max_depth === 'number' ? args.max_depth : 6;
            const mergedMap = getMergedWorkspaceMap();
            const treeRes = listDirectoryTree(mergedMap, getMergedWorkspaceFolders(), targetPath, maxDepth);
            pushTrace('list_directory_tree', `Listed ${treeRes.entries.length} entries${targetPath ? ` in ${targetPath}` : ''}`);
            toolResult = treeRes as unknown as Record<string, unknown>;
          } else if (callName === 'search_codebase') {
            const pattern = typeof args.regex_pattern === 'string' ? args.regex_pattern : '';
            const extFilter = typeof args.file_extension_filter === 'string' ? args.file_extension_filter : undefined;
            const searchRes = searchCodebaseRegex(getMergedWorkspaceMap(), pattern, extFilter);
            pushTrace('search_codebase', `Matched ${searchRes.matches.length} lines for /${pattern}/`);
            toolResult = searchRes as unknown as Record<string, unknown>;
          } else if (callName === 'read_file_lines') {
            const targetPath = typeof args.path === 'string' ? args.path : '';
            const startLine = typeof args.start_line === 'number' ? args.start_line : 1;
            const endLine = typeof args.end_line === 'number' ? args.end_line : undefined;
            const resWin = readFileLinesWindow(getMergedWorkspaceMap(), targetPath, startLine, endLine);
            if (resWin.ok) {
              readFilesCount++;
              pushTrace('read_file_lines', `Read ${resWin.path} (${resWin.startLine}–${resWin.endLine}/${resWin.totalLines})`);
            }
            toolResult = resWin as unknown as Record<string, unknown>;
          } else if (callName === 'write_file_content') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const content = typeof args.content === 'string' ? args.content : '';
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = checkedPath.path;
                const rationale =
                  typeof args.rationale === 'string' && args.rationale.trim()
                    ? args.rationale.trim()
                    : `Write ${filePath}`;
                const existingBase = fileMap.get(filePath);
                const existingCreateIdx = proposals.findIndex((p) => p.action === 'create' && p.path === filePath);
                const existingEditIdx = proposals.findIndex((p) => p.action === 'edit' && p.path === filePath);
                if (existingBase) {
                  const propId = existingEditIdx !== -1 ? proposals[existingEditIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                  const nextProp: StagedProposal = {
                    id: propId,
                    action: 'edit',
                    path: filePath,
                    rationale,
                    originalContent: existingBase.content,
                    proposedContent: content,
                    status: 'pending',
                  };
                  if (existingEditIdx !== -1) proposals[existingEditIdx] = nextProp;
                  else proposals.push(nextProp);
                  pushTrace('write_file_content', `Staged update to ${filePath}`);
                } else {
                  const propId = existingCreateIdx !== -1 ? proposals[existingCreateIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                  const nextProp: StagedProposal = {
                    id: propId,
                    action: 'create',
                    path: filePath,
                    rationale,
                    originalContent: '',
                    proposedContent: content,
                    status: 'pending',
                  };
                  if (existingCreateIdx !== -1) proposals[existingCreateIdx] = nextProp;
                  else proposals.push(nextProp);
                  pushTrace('write_file_content', `Staged new file ${filePath}`);
                }
                lastVerifyAfterFinalEdit = false;
                toolResult = {
                  status: 'pending_user_permission',
                  path: filePath,
                  message: 'File staged for user approval and active in virtual workspace.',
                };
              }
            }
          } else if (callName === 'patch_file_content') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const targetBlock = typeof args.target_block === 'string' ? args.target_block : '';
              const replacementBlock = typeof args.replacement_block === 'string' ? args.replacement_block : '';
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = checkedPath.path;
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
                    const existingBase = fileMap.get(filePath);
                    const existingCreateIdx = proposals.findIndex((p) => p.action === 'create' && p.path === filePath);
                    const existingEditIdx = proposals.findIndex((p) => p.action === 'edit' && p.path === filePath);
                    if (!existingBase && existingCreateIdx !== -1) {
                      proposals[existingCreateIdx] = {
                        ...proposals[existingCreateIdx],
                        proposedContent: patched.updatedContent,
                        rationale,
                      };
                    } else if (existingEditIdx !== -1) {
                      proposals[existingEditIdx] = {
                        ...proposals[existingEditIdx],
                        proposedContent: patched.updatedContent,
                        rationale,
                      };
                    } else {
                      proposals.push({
                        id: `prop-${Date.now()}-${proposals.length + 1}`,
                        action: 'edit',
                        path: filePath,
                        rationale,
                        originalContent: existingBase?.content ?? currentVirtualContent,
                        proposedContent: patched.updatedContent,
                        status: 'pending',
                      });
                    }
                    lastVerifyAfterFinalEdit = false;
                    pushTrace('patch_file_content', `Patched ${filePath}`);
                    toolResult = {
                      status: 'pending_user_permission',
                      path: filePath,
                      message: 'Patch staged for user approval and applied in virtual workspace.',
                    };
                  }
                }
              }
            }
          } else if (callName === 'delete_file_or_folder') {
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
              if (existing) {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                proposals.push({
                  id: proposalId,
                  action: 'delete',
                  path: rawPath,
                  rationale,
                  originalContent: existing.content,
                  proposedContent: '',
                  status: 'pending',
                });
                lastVerifyAfterFinalEdit = false;
                pushTrace('delete_file_or_folder', `Staged file deletion ${rawPath} (awaiting approval)`);
                toolResult = { status: 'pending_user_permission', proposalId, path: rawPath };
              } else {
                const folderFiles = workspace.files
                  .filter((f) => f.path === rawPath || f.path.startsWith(`${rawPath}/`))
                  .map((f) => f.path);
                const folderMatch = workspace.folders.some(
                  (fld) => fld === rawPath || fld.startsWith(`${rawPath}/`)
                );
                if (folderFiles.length === 0 && !folderMatch) {
                  toolResult = { error: `No file or folder found matching "${rawPath}".` };
                } else {
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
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
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('delete_file_or_folder', `Staged folder deletion ${rawPath}/ (${folderFiles.length} files)`);
                  toolResult = {
                    status: 'pending_user_permission',
                    proposalId,
                    path: rawPath,
                    affectedFiles: folderFiles.length,
                  };
                }
              }
            }
          } else if (callName === 'rename_file_or_folder') {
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
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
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
                  lastVerifyAfterFinalEdit = false;
                  pushTrace('rename_file_or_folder', `Staged rename ${oldPath} → ${checkedTargetNew.path}`);
                  toolResult = {
                    status: 'pending_user_permission',
                    proposalId,
                    oldPath,
                    newPath: checkedTargetNew.path,
                  };
                }
              }
            }
          } else if (callName === 'run_shell_command') {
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
                if (sensitivity.requiresApproval) {
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                  proposals.push({
                    id: proposalId,
                    action: 'command',
                    path: safeCwd || workspace.name || '.',
                    command,
                    cwd: safeCwd,
                    rationale: rationale || sensitivity.reason,
                    originalContent: '',
                    proposedContent: command,
                    status: 'pending',
                  });
                  pushTrace('run_shell_command', `Staged command "${command}" for explicit user approval`);
                  toolResult = {
                    status: 'pending_user_permission',
                    proposalId,
                    command,
                    cwd: safeCwd || '.',
                    requiresApproval: true,
                    reason: sensitivity.reason,
                    message: 'Command staged for explicit user approval before execution.',
                  };
                } else {
                  const mergedMap = getMergedWorkspaceMap();
                  const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
                  const execRes = await runWorkspaceCommand({
                    sessionId: `${req.hceSession!.sid}:agent-${Date.now()}`,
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
                  if (execRes.exitCode !== 0) buildFailureLoops++;
                  pushTrace(
                    'run_shell_command',
                    `Ran read-only "${command}" (exit ${execRes.exitCode})${execRes.exitCode === 0 ? '' : ' — failed'}`
                  );
                  toolResult = {
                    exitCode: execRes.exitCode,
                    stdout: execRes.stdout,
                    stderr: execRes.stderr,
                    diagnosticsCount: latestDiagnostics.length,
                    retryAttemptsRemaining: Math.max(0, 5 - buildFailureLoops),
                  };
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                recentBuildLogs.push(msg);
                latestDiagnostics = parseCompilerDiagnostics(msg);
                buildFailureLoops++;
                toolResult = { exitCode: 1, stdout: '', stderr: msg, error: msg };
              }
            }
          } else if (callName === 'get_compiler_diagnostics') {
            const joinedLogs = recentBuildLogs.slice(-5).join('\n');
            latestDiagnostics = parseCompilerDiagnostics(joinedLogs);
            pushTrace('get_compiler_diagnostics', `Parsed ${latestDiagnostics.length} compiler diagnostic(s)`);
            toolResult = {
              diagnostics: latestDiagnostics,
              recentLogTail: joinedLogs.slice(-2500),
              retryAttemptsUsed: buildFailureLoops,
              maxRetries: 5,
            };
          } else if (callName === 'run_automated_tests') {
            const mergedMap = getMergedWorkspaceMap();
            const explicitCmd = typeof args.test_command === 'string' ? args.test_command.trim() : '';
            const hasPyTests = Array.from(mergedMap.keys()).some((k) => /test.*\.py$/i.test(k));
            const inferredCmd = explicitCmd || (hasPyTests ? 'python3 -m unittest' : 'node --test');
            if (explicitCmd && !isAllowedAutomatedTestCommand(explicitCmd)) {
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
                  sessionId: `${req.hceSession!.sid}:agent-tests-${Date.now()}`,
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
                if (execRes.exitCode !== 0) buildFailureLoops++;
                pushTrace(
                  'run_automated_tests',
                  `Tests "${inferredCmd}" ${execRes.exitCode === 0 ? 'passed' : `failed (exit ${execRes.exitCode})`}`
                );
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
                toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg };
              }
            }
          } else if (callName === 'capture_ui_screenshot') {
            const entryPath = typeof args.entry_path === 'string' ? args.entry_path : undefined;
            const vw = typeof args.viewport_width === 'number' ? args.viewport_width : 1280;
            const vh = typeof args.viewport_height === 'number' ? args.viewport_height : 800;
            const snap = await captureUiScreenshot({
              filesMap: getMergedWorkspaceMap(),
              entryPath,
              viewportWidth: vw,
              viewportHeight: vh,
              serverPort,
            });
            if (snap.captured && snap.pngBase64) {
              multimodalFollowUpParts.push({
                inlineData: { mimeType: 'image/png', data: snap.pngBase64 },
              });
              multimodalFollowUpParts.push({
                text: `UI screenshot captured for ${snap.entryPath} at ${snap.width}x${snap.height}. Inspect spacing, typography, contrast, and alignment above.`,
              });
            }
            pushTrace(
              'capture_ui_screenshot',
              snap.captured
                ? `Captured ${snap.width}x${snap.height} screenshot of ${snap.entryPath}`
                : `UI audit for ${snap.entryPath} (${snap.error || 'no browser screenshot'})`
            );
            toolResult = {
              captured: snap.captured,
              entryPath: snap.entryPath,
              width: snap.width,
              height: snap.height,
              layoutAudit: snap.layoutAudit,
              error: snap.error,
            };
          } else if (callName === 'search_package_registry') {
            const ecosystem = typeof args.ecosystem === 'string' ? args.ecosystem : 'npm';
            const query = typeof args.query === 'string' ? args.query : '';
            const pkgRes = await searchPackageRegistry(ecosystem, query);
            pushTrace('search_package_registry', `Found ${pkgRes.packages.length} ${pkgRes.ecosystem} package(s) for "${pkgRes.query}"`);
            toolResult = pkgRes as unknown as Record<string, unknown>;
          } else if (callName === 'update_execution_checklist') {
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
          } else if (callName === 'build_deliverable_package') {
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
              } else {
                buildFailureLoops++;
                if (buildRes.commandOutput) recentBuildLogs.push(buildRes.commandOutput);
                latestDiagnostics = buildRes.diagnostics;
                pushTrace('build_deliverable_package', `Packaging failed (${buildRes.errors.length} error(s))`);
              }
              toolResult = buildRes as unknown as Record<string, unknown>;
            }
          } else if (callName === 'replan_task') {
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
            toolResult = {
              ok: true,
              goal,
              rootCause,
              subPartsCount: parts.length,
              nextPartToExecute: nextPart,
            };
          } else if (callName === 'propose_firebase_setup' && mode === 'agent') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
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
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId,
                  projectId,
                  message:
                    'Firebase project configuration and firestore.rules staged for explicit user agreement before creating/writing config files.',
                };
              }
            }
          } else {
            toolResult = { error: `Tool "${callName}" is unavailable or unsupported.` };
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

      if (!finalReply) {
        finalReply =
          proposals.length > 0
            ? `I have finished building and verifying ${proposals.length} change${
                proposals.length > 1 ? 's' : ''
              }. Review and approve the file changes below.`
            : 'Completed workspace inspection.';
      }

      const resolvedSuggestedWorkspaceName =
        suggestedWorkspaceName ||
        (!workspace.name.trim() && proposals.some((p) => p.action === 'create')
          ? 'hce-project'
          : '');
      const durationMs = Math.max(0, Date.now() - requestStartedAt);

      if (heartbeatTimer) clearInterval(heartbeatTimer);

      if (wantsStream) {
        sendEvent({
          type: 'done',
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || undefined,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
        });
        res.end();
      } else {
        res.json({
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || undefined,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
        });
      }
    } catch (err) {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      const parsed = parseGeminiError(err);
      const statusCode =
        typeof (err as { statusCode?: number })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : parsed.status && parsed.status >= 400 && parsed.status < 600
            ? parsed.status
            : 500;
      console.error('[HCE Agent Error]', err);
      if (streamStarted && !res.writableEnded) {
        sendEvent({ type: 'error', error: parsed.message });
        res.end();
      } else {
        res.status(statusCode).json({ error: parsed.message });
      }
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

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('error', onError);
      reject(err);
    };
    httpServer.once('error', onError);
    httpServer.listen(serverPort, listenHost, () => {
      httpServer.off('error', onError);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : serverPort;
  const displayHost = listenHost === '0.0.0.0' ? 'localhost' : listenHost;
  console.log(`Hafiz Code Editor (HCE) server running at http://${displayHost}:${actualPort}`);

  let closed = false;
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    await killAllWorkspaceProcesses().catch(() => undefined);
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
