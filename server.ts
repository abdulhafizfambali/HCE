import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import type { Content, FunctionDeclaration, Part } from '@google/genai';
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
import { resolveConfinedWorkspacePath, runWorkspaceCommand } from './server/terminalRunner.ts';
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
import { VSCODE_MARKETPLACE_CURATED } from './src/data/extensionsCatalog.ts';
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
import { captureUiScreenshot, getSnapshotFile } from './server/uiSnapshot.ts';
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
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

const listTreeTool: FunctionDeclaration = {
  name: 'list_workspace_tree',
  description:
    'List every folder and file in the current project workspace along with language and line count.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      directoryPrefix: {
        type: Type.STRING,
        description: 'Optional subfolder prefix to filter results, e.g. "src/". Leave empty for entire project.',
      },
    },
  },
};

const readFileTool: FunctionDeclaration = {
  name: 'read_file',
  description:
    'Read the contents of any file in the project workspace. Optionally specify 1-based startLine and endLine for large files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: {
        type: Type.STRING,
        description: 'Exact workspace-relative path, e.g. "src/utils/math.ts".',
      },
      startLine: {
        type: Type.INTEGER,
        description: 'Optional 1-based start line.',
      },
      endLine: {
        type: Type.INTEGER,
        description: 'Optional 1-based end line.',
      },
    },
    required: ['path'],
  },
};

const searchWorkspaceTool: FunctionDeclaration = {
  name: 'search_workspace',
  description: 'Search for a text substring or regex pattern across all project files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      query: {
        type: Type.STRING,
        description: 'Search text or pattern.',
      },
      caseSensitive: {
        type: Type.BOOLEAN,
        description: 'Whether search should be case-sensitive.',
      },
    },
    required: ['query'],
  },
};

const proposeEditFileTool: FunctionDeclaration = {
  name: 'propose_edit_file',
  description:
    'Propose modifying an existing file in the project. The user must explicitly approve the diff before it is applied. Always read_file first so newContent preserves the full updated file accurately.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: {
        type: Type.STRING,
        description: 'Exact path of the existing file to modify.',
      },
      newContent: {
        type: Type.STRING,
        description: 'Complete updated content of the file.',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why this change is proposed.',
      },
    },
    required: ['path', 'newContent', 'rationale'],
  },
};

const proposeCreateFileTool: FunctionDeclaration = {
  name: 'propose_create_file',
  description:
    'Propose creating a new file in the project workspace. The user must approve the proposal before creation.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: {
        type: Type.STRING,
        description: 'Workspace-relative path for the new file (use subfolders like "src/...", "server/...", "styles/..." when building structured projects).',
      },
      content: {
        type: Type.STRING,
        description: 'Complete, enriched implementation content for the new file.',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why this file is needed.',
      },
    },
    required: ['path', 'content', 'rationale'],
  },
};

const proposeCreateFolderTool: FunctionDeclaration = {
  name: 'propose_create_folder',
  description:
    'Create/initialize a workspace root folder (when no workspace folder is open yet) or create a project subfolder (e.g. "src/components", "server/routes"). Use this at the start of new project builds unless the user requested no folders.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      folderPath: {
        type: Type.STRING,
        description:
          'Folder name or workspace-relative path (e.g. "school-social-chat" when isWorkspaceRoot is true, or "src/components" for a subfolder).',
      },
      isWorkspaceRoot: {
        type: Type.BOOLEAN,
        description:
          'Set true when initializing the top-level project workspace folder for a brand-new project (especially when Workspace Name is empty).',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of this folder in the project architecture.',
      },
    },
    required: ['folderPath', 'rationale'],
  },
};

const setImplementationPlanTool: FunctionDeclaration = {
  name: 'set_implementation_plan',
  description:
    'Draft the initial architectural & step-by-step implementation plan (Pass 1/5) AFTER reading the user prompt and inspecting existing files. Immediately follow with at least 4 sequential review_implementation_plan passes checking the plan against every requirement in the user prompt.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      architectureSummary: {
        type: Type.STRING,
        description: 'Concise 1-sentence summary of the overall system design and architecture.',
      },
      plannedFiles: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'List of files and folders that will be created or updated.',
      },
      plannedTasks: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Ordered list of atomic implementation tasks to refine and tackle in 5-loop cycles.',
      },
      verificationStrategy: {
        type: Type.STRING,
        description: 'Command or checks planned to verify the finished project works cleanly.',
      },
    },
    required: ['architectureSummary', 'plannedFiles'],
  },
};

const reviewImplementationPlanTool: FunctionDeclaration = {
  name: 'review_implementation_plan',
  description:
    'Review and refine the implementation plan against every requirement in the user prompt. MUST be run in a sequential loop at least 5 times (combined with set_implementation_plan) before creating or editing any files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      iteration: {
        type: Type.INTEGER,
        description: '1-based review loop pass number (continue until at least 5 passes complete).',
      },
      prompt_coverage_audit: {
        type: Type.STRING,
        description:
          'Critique comparing the current plan against every explicit and implicit requirement in the user prompt.',
      },
      gaps_found: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description:
          'List of gaps, missing files, edge cases, API/auth concerns, or missing tests spotted in this review pass (empty array when zero gaps remain).',
      },
      refined_plan_items: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description:
          'Updated ordered list of small, concrete work items to execute one by one after planning is approved.',
      },
      satisfied: {
        type: Type.BOOLEAN,
        description:
          'True ONLY when at least 5 review passes are complete, gaps_found is empty, and the plan fully satisfies the user prompt.',
      },
    },
    required: ['iteration', 'prompt_coverage_audit', 'gaps_found', 'refined_plan_items', 'satisfied'],
  },
};

const iteratePlanItemTool: FunctionDeclaration = {
  name: 'iterate_plan_item',
  description:
    'Log and advance one pass (Loop 1..5) while tackling an individual planned item until completely convinced it is verified and resolved.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      item_id: {
        type: Type.STRING,
        description: 'ID of the planned item (e.g. "item-1").',
      },
      item_label: {
        type: Type.STRING,
        description: 'Short label of the planned item currently being worked on.',
      },
      attempt_number: {
        type: Type.INTEGER,
        description: 'Loop pass number from 1 to 5 for this item.',
      },
      action_summary: {
        type: Type.STRING,
        description: 'Concise summary of code written, inspected, refined, or tested in this pass.',
      },
      verification_evidence: {
        type: Type.STRING,
        description:
          'Concrete verification result (e.g. read_file_lines check, verify_workspace_project passed, unit tests passed) supporting resolution.',
      },
      issues_remaining: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Remaining bugs, missing edge cases, or unverified parts for this item (empty when none remain).',
      },
      resolved: {
        type: Type.BOOLEAN,
        description:
          'True ONLY after independent verification/refinement passes confirm zero remaining issues for this item.',
      },
    },
    required: ['item_label', 'attempt_number', 'action_summary', 'issues_remaining', 'resolved'],
  },
};

const proposeDeleteFileTool: FunctionDeclaration = {
  name: 'propose_delete_file',
  description:
    'Propose deleting a file from the project workspace. Requires explicit user approval.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: {
        type: Type.STRING,
        description: 'Workspace-relative path of the file to delete.',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why this file should be deleted.',
      },
    },
    required: ['path', 'rationale'],
  },
};

const proposeDeleteBulkTool: FunctionDeclaration = {
  name: 'propose_delete_bulk',
  description:
    'Propose deleting either an entire folder (and all files/subfolders inside it) OR all files and folders in the current workspace. Requires explicit user permission before anything is deleted.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      scope: {
        type: Type.STRING,
        description: 'Must be "all" (delete every file and folder in the workspace) or "folder" (delete one folder and all its contents).',
      },
      folderPath: {
        type: Type.STRING,
        description: 'Required when scope is "folder": workspace-relative folder path to delete, e.g. "public" or "Git/mingw64".',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why this bulk deletion is proposed.',
      },
    },
    required: ['scope', 'rationale'],
  },
};

const proposeRunCommandTool: FunctionDeclaration = {
  name: 'propose_run_command',
  description:
    'Propose running a terminal command in the project root directory (e.g., running python3, node, tests, linters, or git commands). The user must explicitly approve execution before it runs.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: {
        type: Type.STRING,
        description: 'Command line to run inside the workspace terminal, e.g. "python3 app.py" or "node scripts/benchmark.js".',
      },
      cwd: {
        type: Type.STRING,
        description: 'Optional relative directory inside project root. Leave empty for project root.',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why running this command helps.',
      },
    },
    required: ['command', 'rationale'],
  },
};

const verifyWorkspaceTool: FunctionDeclaration = {
  name: 'verify_workspace_project',
  description:
    'Automatically verify all existing and newly proposed project files (syntax check for TS/JS/JSX/TSX/JSON/Python) and optionally run a sandboxed verification command (e.g., unit tests, node script, python3 script) BEFORE finishing. Always call this after creating/editing project files to confirm the project works with zero errors.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      verifyCommand: {
        type: Type.STRING,
        description:
          'Optional command to test the staged project in the sandbox (e.g. "node index.js", "node --test", "python3 main.py").',
      },
    },
  },
};

const listDirectoryTreeTool: FunctionDeclaration = {
  name: 'list_directory_tree',
  description:
    'Recursively retrieve all files and folders in the workspace (automatically ignoring .git, build, node_modules, and .gradle).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Optional subfolder path (default root "").' },
      max_depth: { type: Type.INTEGER, description: 'Max recursion depth (default 6).' },
    },
  },
};

const searchCodebaseTool: FunctionDeclaration = {
  name: 'search_codebase',
  description:
    'Run a regex grep across the codebase, returning matching file paths and exact 1-based line numbers.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      regex_pattern: { type: Type.STRING, description: 'Regular expression pattern to match.' },
      file_extension_filter: {
        type: Type.STRING,
        description: 'Optional comma-separated extensions, e.g. "ts,tsx" or "kt,kts" or "py".',
      },
    },
    required: ['regex_pattern'],
  },
};

const readFileLinesTool: FunctionDeclaration = {
  name: 'read_file_lines',
  description:
    'Read a precise 1-based line window of a file without token bloat.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Workspace-relative file path.' },
      start_line: { type: Type.INTEGER, description: '1-based start line.' },
      end_line: { type: Type.INTEGER, description: '1-based end line.' },
    },
    required: ['path'],
  },
};

const writeFileContentTool: FunctionDeclaration = {
  name: 'write_file_content',
  description:
    'Create a new file or completely replace an existing file in the workspace (staged for user approval while immediately visible in virtual sandbox verification).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Workspace-relative file path.' },
      content: { type: Type.STRING, description: 'Complete file content (never leave TODO stubs).' },
      rationale: { type: Type.STRING, description: 'Concise 1-sentence reason for creating/writing this file.' },
    },
    required: ['path', 'content'],
  },
};

const patchFileContentTool: FunctionDeclaration = {
  name: 'patch_file_content',
  description:
    'Perform a surgical diff-based patch on a single contiguous block of code in an existing file.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Exact workspace-relative path.' },
      target_block: { type: Type.STRING, description: 'Exact existing contiguous code block to replace.' },
      replacement_block: { type: Type.STRING, description: 'New replacement block.' },
      rationale: { type: Type.STRING, description: 'Concise 1-sentence reason for this patch.' },
    },
    required: ['path', 'target_block', 'replacement_block'],
  },
};

const deleteFileOrFolderTool: FunctionDeclaration = {
  name: 'delete_file_or_folder',
  description:
    'Propose deleting a file or folder tree (requires explicit user confirmation card).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Workspace-relative file or folder path to delete.' },
      rationale: { type: Type.STRING, description: 'Concise 1-sentence explanation.' },
    },
    required: ['path'],
  },
};

const renameFileOrFolderTool: FunctionDeclaration = {
  name: 'rename_file_or_folder',
  description:
    'Propose renaming or moving a file or folder in place (requires explicit user approval card).',
  parameters: {
    type: Type.OBJECT,
    properties: {
      path: { type: Type.STRING, description: 'Current workspace-relative file or folder path.' },
      new_name: { type: Type.STRING, description: 'New workspace-relative path or filename.' },
      rationale: { type: Type.STRING, description: 'Concise 1-sentence explanation.' },
    },
    required: ['path', 'new_name'],
  },
};

const runShellCommandTool: FunctionDeclaration = {
  name: 'run_shell_command',
  description:
    'Execute a sandboxed shell command (e.g. gradle assembleDebug, gradle testDebugUnitTest, npm run build, pytest, python3, tsc, node --test) inside the virtual project container and capture stdout, stderr, and exit code.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      command: { type: Type.STRING, description: 'Command string to run in the sandbox.' },
      working_directory: { type: Type.STRING, description: 'Optional relative subfolder (default root "").' },
      timeout_ms: { type: Type.INTEGER, description: 'Execution timeout in milliseconds (default 25000).' },
    },
    required: ['command'],
  },
};

const getCompilerDiagnosticsTool: FunctionDeclaration = {
  name: 'get_compiler_diagnostics',
  description:
    'Parse recent Gradle/Kotlin, TypeScript, esbuild, or Python build/test logs into structured error diagnostics (file_path, line_number, error_code, error_message).',
  parameters: {
    type: Type.OBJECT,
    properties: {},
  },
};

const captureUiScreenshotTool: FunctionDeclaration = {
  name: 'capture_ui_screenshot',
  description:
    'Render the staged web/UI entry page in headless Chromium, capture a screenshot PNG into multimodal context, and audit accessibility & layout invariants.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      entry_path: { type: Type.STRING, description: 'Optional HTML entry path (defaults to index.html).' },
      viewport_width: { type: Type.INTEGER, description: 'Viewport width in pixels (default 1280).' },
      viewport_height: { type: Type.INTEGER, description: 'Viewport height in pixels (default 800).' },
    },
  },
};

const runAutomatedTestsTool: FunctionDeclaration = {
  name: 'run_automated_tests',
  description:
    'Run project unit tests in the sandbox (e.g. node --test, pytest, gradle :app:testDebugUnitTest) and return pass/fail metrics and diagnostics.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      test_command: {
        type: Type.STRING,
        description: 'Optional test command (auto-detects node --test or pytest if omitted).',
      },
    },
  },
};

const searchPackageRegistryTool: FunctionDeclaration = {
  name: 'search_package_registry',
  description:
    'Query npm, PyPI, or Maven Central for official, compatible library names and latest stable version numbers.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      ecosystem: { type: Type.STRING, description: 'One of "npm", "pypi", or "maven".' },
      query: { type: Type.STRING, description: 'Package or library name to look up.' },
    },
    required: ['ecosystem', 'query'],
  },
};

const updateExecutionChecklistTool: FunctionDeclaration = {
  name: 'update_execution_checklist',
  description:
    'Update the live 4-to-6 step progress checklist shown to the user during execution.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      items: {
        type: Type.ARRAY,
        description: 'Checklist steps with id, label, and status ("pending" | "in_progress" | "completed" | "failed").',
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            label: { type: Type.STRING },
            status: { type: Type.STRING },
          },
          required: ['label', 'status'],
        },
      },
    },
    required: ['items'],
  },
};

const replanTaskTool: FunctionDeclaration = {
  name: 'replan_task',
  description:
    'Decompose a problem into smaller divide-and-conquer sub-problems or revise your plan after diagnosing a build/test failure. Always call this when hitting an obstacle or replanning next steps.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      goal: { type: Type.STRING, description: 'High-level goal being solved.' },
      root_cause: {
        type: Type.STRING,
        description: 'Root cause identified from reading files or compiler/test diagnostics (if fixing an issue).',
      },
      divide_and_conquer_parts: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'List of small, atomic, independently verifiable sub-parts.',
      },
      next_part_to_execute: {
        type: Type.STRING,
        description: 'The single small sub-part you will tackle immediately next.',
      },
      updated_checklist: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            id: { type: Type.STRING },
            label: { type: Type.STRING },
            status: { type: Type.STRING },
          },
          required: ['label', 'status'],
        },
        description: 'Optional revised execution checklist items matching the new plan.',
      },
    },
    required: ['goal', 'divide_and_conquer_parts', 'next_part_to_execute'],
  },
};

const proposeFirebaseSetupTool: FunctionDeclaration = {
  name: 'propose_firebase_setup',
  description:
    'Stage a permission-gated Firebase Project Creation & Connection proposal that presents the exact Firestore Security Rules for explicit user agreement BEFORE writing Firebase config, blueprint, rules, or SDK initialization files.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      project_id: {
        type: Type.STRING,
        description: 'Lowercase Firebase project ID (letters, digits, hyphens, e.g. "my-app-prod").',
      },
      project_name: {
        type: Type.STRING,
        description: 'Human-readable Firebase project display name.',
      },
      platform: {
        type: Type.STRING,
        description: 'One of "web", "android", "python", or "fullstack".',
      },
      database_id: {
        type: Type.STRING,
        description: 'Optional Firestore database ID (defaults to "(default)").',
      },
      firestore_rules: {
        type: Type.STRING,
        description: 'Complete hardened Firestore Security Rules (`rules_version = \'2\'; ...`) for the user to review and agree to.',
      },
      blueprint_json: {
        type: Type.STRING,
        description: 'Optional `firebase-blueprint.json` schema JSON string.',
      },
      firebase_json: {
        type: Type.STRING,
        description: 'Optional `firebase.json` string configuring firestore rules.',
      },
      sdk_init_path: {
        type: Type.STRING,
        description: 'Workspace-relative file path for Firebase SDK initialization (e.g. "src/firebase.ts").',
      },
      sdk_init_content: {
        type: Type.STRING,
        description: 'Complete Firebase SDK initialization module.',
      },
      config_file_path: {
        type: Type.STRING,
        description: 'Config file path such as "firebase-applet-config.json" or ".env.example".',
      },
      config_file_content: {
        type: Type.STRING,
        description: 'Config file content.',
      },
      cli_commands: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Recommended Firebase CLI commands (e.g. "npx firebase-tools projects:create <id>", "npx firebase-tools deploy --only firestore:rules").',
      },
      rationale: {
        type: Type.STRING,
        description: 'Concise 1-sentence explanation of why this Firebase setup and security rule set is proposed.',
      },
    },
    required: ['project_id', 'project_name', 'platform', 'firestore_rules', 'rationale'],
  },
};

const buildDeliverablePackageTool: FunctionDeclaration = {
  name: 'build_deliverable_package',
  description:
    'Compile/validate the project and package a downloadable deliverable artifact (.apk binary or Gradle Android Studio/GitHub Actions APK Kit, Python PyInstaller+InnoSetup Windows Desktop Installer Kit, Electron NSIS .exe/.dmg/.AppImage kit, or source .zip) with direct download URL and install instructions.',
  parameters: {
    type: Type.OBJECT,
    properties: {
      target: {
        type: Type.STRING,
        description: 'One of "android-apk", "windows-exe", "desktop-python", "macos-dmg", "linux-appimage", "source-zip".',
      },
      app_name: { type: Type.STRING, description: 'Display name of the application.' },
      package_id: { type: Type.STRING, description: 'Optional Android package ID (e.g. "com.example.myapp").' },
      entry_path: { type: Type.STRING, description: 'Optional main entry file (e.g. "main.py" or "index.html").' },
    },
    required: ['target'],
  },
};

const HCE_APP_KNOWLEDGE = `
Hafiz Code Editor (HCE) Complete Product Knowledge (use this to answer any user question about HCE accurately):
1. Overview & Architecture:
   - HCE is a VS Code-style code editor powered by CodeMirror 6 + Lezer incremental syntax highlighting (capable of handling 15,000+ line files smoothly), an Express backend, an integrated sandboxed terminal, and a Gemini-powered AI coding agent with automatic multi-model failover.
2. Files, Folders & GitHub Repositories:
   - "Open Folder" mounts a local desktop directory (using the browser File System Access API so saves write back to disk, or folder import fallback).
   - "Accounts" (bottom-left Activity Bar) supports signing in to GitHub (OAuth or Personal Access Token).
   - Source Control supports staging (+), unstaging (-), committing, pulling, and pushing code to GitHub, matching VS Code.
   - "Clone GitHub" accepts HTTPS URLs, branch URLs, SSH URLs, or owner/repo shorthand.
3. Search & Replace (Ctrl+H & Regexp):
   - Pressing Ctrl+H inside an open file opens Find & Replace; Ctrl+Shift+H opens Global Search & Replace across all project files.
4. Integrated Terminal (VS Code Style):
   - Supports Bash & PowerShell parity commands (python3, python, node, npm, npx, git clone/pull/push/commit/add/status/branch/checkout/log/diff, ls/dir, tree, cat/type, grep/findstr, mkdir/md, touch, rm/del, cp/copy, mv/move, cd, pwd, echo, clear/cls).
5. VS Code Extensions Marketplace:
   - Open Extensions (Ctrl+Shift+X) to search and install VS Code extensions from Open VSX / VS Code Marketplace, apply themes (Obsidian, Tokyo Night, Dracula, GitHub Dark, One Dark Pro, Nordic Light, Warm Paper), and toggle formatters, linters, or Python IntelliSense & Runner.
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

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const serverPort =
    Number.isFinite(cliPort) && cliPort > 0
      ? cliPort
      : isProd
        ? Number(process.env.PORT) || 3000
        : 3000;

  const app = express();
  app.use(express.json({ limit: '50mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'hafiz-code-editor' });
  });

  app.get('/api/desktop/installer-kit', async (req, res) => {
    try {
      const origin = getAppOrigin(req);
      const deliverable = await buildHcePythonDesktopInstallerKit(origin);
      res.json({ ok: true, deliverable });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Python desktop installer kit.',
      });
    }
  });

  app.post('/api/builds/package', async (req, res) => {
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
      const target: DeliverableTarget = validTargets.includes(rawTarget as DeliverableTarget)
        ? (rawTarget as DeliverableTarget)
        : 'windows-exe';

      const filesMap = new Map<string, string>();
      if (Array.isArray(body?.files)) {
        for (const item of body.files) {
          if (item && typeof item === 'object') {
            const rec = item as { path?: unknown; content?: unknown };
            if (typeof rec.path === 'string' && typeof rec.content === 'string') {
              filesMap.set(rec.path.replace(/^\/+/, ''), rec.content);
            }
          }
        }
      } else if (body?.files && typeof body.files === 'object') {
        for (const [k, v] of Object.entries(body.files as Record<string, unknown>)) {
          if (typeof v === 'string') {
            filesMap.set(k.replace(/^\/+/, ''), v);
          } else if (v && typeof v === 'object' && typeof (v as { content?: unknown }).content === 'string') {
            filesMap.set(k.replace(/^\/+/, ''), (v as { content: string }).content);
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
      res.status(result.ok ? 200 : 422).json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Packaging failed.',
      });
    }
  });

  app.get('/api/builds/:buildId/download/:filename', (req, res) => {
    const { buildId, filename } = req.params;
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
      const pkgRaw = fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8');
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

  // VS Code Extensions Marketplace search (Open VSX Registry + curated VS Code catalog)
  app.get('/api/extensions/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : 'All';

    const curatedMatches = VSCODE_MARKETPLACE_CURATED.filter((ext) => {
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
          description: item.description || `${item.namespace}.${item.name} from Open VSX / VS Code Marketplace.`,
          installed: false,
          enabled: false,
          iconUrl: item.files?.icon,
          downloadCount: item.downloadCount,
          marketplaceUrl: `https://open-vsx.org/extension/${item.namespace}/${item.name}`,
          source: 'vscode-marketplace',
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

  app.get('/api/auth/github/url', (req, res) => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({
        error: 'GitHub OAuth App is not configured (GITHUB_CLIENT_ID missing). Sign in with a GitHub Personal Access Token instead.',
      });
      return;
    }
    const origin = getAppOrigin(req);
    const redirectUri = `${origin}/auth/callback`;
    const state = Math.random().toString(36).slice(2);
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
    const oauthError = typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
        ? req.query.error
        : '';

    const renderCallbackHtml = (payload: Record<string, unknown>) => {
      const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c');
      return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>GitHub Sign-In — HCE</title></head>
  <body style="font-family:sans-serif;background:#0d1117;color:#e6edf3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;">
      <p>Completing GitHub authentication...</p>
      <script>
        try {
          if (window.opener) {
            window.opener.postMessage(${safeJson}, '*');
          }
        } catch (e) {}
        window.close();
      </script>
    </div>
  </body>
</html>`;
    };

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

  app.post('/api/git/auth/verify', async (req, res) => {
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

  app.post('/api/git/repos', async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      const bearerToken =
        typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
          ? authHeader.slice(7).trim()
          : '';
      const body = req.body as { token?: unknown };
      const token =
        bearerToken || (typeof body?.token === 'string' ? body.token.trim() : '');
      const repos = await listGitHubRepositories(token);
      res.json({ repos });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Unable to list GitHub repositories.',
      });
    }
  });

  const livePreviewFiles = new Map<string, string>();

  app.post('/api/preview/sync', (req, res) => {
    try {
      const body = req.body as {
        replace?: boolean;
        files?: Array<{ path: string; content: string }> | Record<string, string>;
      };
      if (Array.isArray(body?.files)) {
        if (body.replace !== false) {
          livePreviewFiles.clear();
        }
        for (const f of body.files) {
          if (f && typeof f.path === 'string' && typeof f.content === 'string') {
            livePreviewFiles.set(f.path.replace(/^\/+/, ''), f.content);
          }
        }
      } else if (body?.files && typeof body.files === 'object') {
        if (body.replace !== false) {
          livePreviewFiles.clear();
        }
        for (const [k, v] of Object.entries(body.files)) {
          if (typeof v === 'string') {
            livePreviewFiles.set(k.replace(/^\/+/, ''), v);
          }
        }
      }
      res.json({ ok: true, count: livePreviewFiles.size });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to sync preview files.' });
    }
  });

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
          error: 'Gemini AI key is not configured on the server.',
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
    handlePreviewAiRequest
  );

  app.get('/api/preview-snap/:snapId/*', (req, res) => {
    const params = req.params as Record<string, string>;
    const snapId = params.snapId || '';
    const subpath = params[0] || 'index.html';
    const cleanPath = subpath.replace(/^\/+/, '');
    const content = getSnapshotFile(snapId, cleanPath);
    if (content === undefined) {
      res.status(404).send('Snapshot not found.');
      return;
    }
    if (cleanPath.endsWith('.html') || cleanPath.endsWith('.htm')) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
    } else if (cleanPath.endsWith('.js') || cleanPath.endsWith('.mjs')) {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    } else if (cleanPath.endsWith('.css')) {
      res.setHeader('Content-Type', 'text/css; charset=utf-8');
    } else if (cleanPath.endsWith('.json')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    } else if (cleanPath.endsWith('.svg')) {
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
    }
    res.send(content);
  });

  app.get('/api/preview/*', (req, res) => {
    const params = req.params as Record<string, string>;
    const subpath = params[0] || 'index.html';
    const cleanPath = subpath.replace(/^\/+/, '');
    const content = livePreviewFiles.get(cleanPath);
    if (content !== undefined) {
      if (cleanPath.endsWith('.html') || cleanPath.endsWith('.htm')) {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
      } else if (cleanPath.endsWith('.js') || cleanPath.endsWith('.mjs')) {
        res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      } else if (cleanPath.endsWith('.css')) {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
      } else if (cleanPath.endsWith('.json')) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      } else if (cleanPath.endsWith('.svg')) {
        res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
      } else if (cleanPath.endsWith('.png')) {
        res.setHeader('Content-Type', 'image/png');
      } else {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      }
      res.send(content);
      return;
    }

    const fallbackHtml = livePreviewFiles.get('index.html') || livePreviewFiles.get('public/index.html');
    if (fallbackHtml) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(fallbackHtml);
      return;
    }

    res.status(404).send(`
      <html>
        <head><title>HCE Live Server - 404 Not Found</title></head>
        <body style="font-family:sans-serif;padding:40px;background:#1e1e1e;color:#d4d4d4;">
          <h2 style="color:#f87171;">HCE Live Server: File Not Found</h2>
          <p>Could not find file: <code>${cleanPath}</code></p>
          <p>Make sure you have created an <code>index.html</code> file or selected the correct preview page in Hafiz Code Editor.</p>
        </body>
      </html>
    `);
  });

  app.post('/api/git/clone', async (req, res) => {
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

  app.post('/api/git/pull', async (req, res) => {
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
              const p = typeof v.path === 'string' ? v.path : key;
              existingFiles[p] = {
                path: p,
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

  app.post('/api/git/push', async (req, res) => {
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
            filesList.push({ path: f.path, content: f.content });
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

  app.post('/api/terminal/exec', async (req, res) => {
    try {
      const body = req.body as {
        sessionId?: unknown;
        workspaceName?: unknown;
        command?: unknown;
        cwd?: unknown;
        files?: unknown;
        folders?: unknown;
        gitContext?: unknown;
      };
      const command = typeof body?.command === 'string' ? body.command.trim() : '';
      if (!command) {
        res.status(400).json({ error: 'Command cannot be empty.' });
        return;
      }
      const sessionId =
        typeof body?.sessionId === 'string' && body.sessionId.trim()
          ? body.sessionId.trim()
          : 'default';
      const workspaceName =
        typeof body?.workspaceName === 'string' && body.workspaceName.trim()
          ? body.workspaceName.trim()
          : 'workspace';
      const cwd = typeof body?.cwd === 'string' ? body.cwd : '';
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
            filesList.push({ path: f.path, content: f.content });
            originalContents[f.path] =
              typeof f.originalContent === 'string' ? f.originalContent : f.content;
          }
        }
      }
      const folders = Array.isArray(body?.folders)
        ? body.folders.filter((f): f is string => typeof f === 'string')
        : [];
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

      const result = await runWorkspaceCommand({
        sessionId,
        workspaceName,
        command,
        cwd,
        files: filesList,
        folders,
        gitContext,
      });
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Terminal execution failed.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/agent/transcribe', async (req, res) => {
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
        res.status(500).json({ error: 'GEMINI_API_KEY is missing or unconfigured.' });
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

  app.post('/api/agent/inline-completion', async (req, res) => {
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

  app.post('/api/agent/chat', async (req, res) => {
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
            'GEMINI_API_KEY is missing or unconfigured. Please set GEMINI_API_KEY in Settings > Secrets.',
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

      const tools: Array<{ functionDeclarations: FunctionDeclaration[] }> = [
        {
          functionDeclarations: [
            listDirectoryTreeTool,
            searchCodebaseTool,
            readFileLinesTool,
            proposeCreateFolderTool,
            writeFileContentTool,
            patchFileContentTool,
            deleteFileOrFolderTool,
            renameFileOrFolderTool,
            runShellCommandTool,
            getCompilerDiagnosticsTool,
            captureUiScreenshotTool,
            runAutomatedTestsTool,
            searchPackageRegistryTool,
            updateExecutionChecklistTool,
            setImplementationPlanTool,
            reviewImplementationPlanTool,
            iteratePlanItemTool,
            replanTaskTool,
            proposeFirebaseSetupTool,
            buildDeliverablePackageTool,
            verifyWorkspaceTool,
          ],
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

          if (callName === 'list_workspace_tree') {
            const prefix = typeof args.directoryPrefix === 'string' ? args.directoryPrefix : '';
            const matchingFiles = workspace.files
              .filter((f) => !prefix || f.path.startsWith(prefix))
              .map((f) => ({
                path: f.path,
                language: f.language,
                lines: f.content.split('\n').length,
              }));
            const matchingFolders = workspace.folders.filter(
              (folder) => !prefix || folder.startsWith(prefix)
            );
            pushTrace('list_workspace_tree', `Listed ${matchingFiles.length} files${prefix ? ` in ${prefix}` : ''}`);
            toolResult = {
              folders: matchingFolders,
              files: matchingFiles,
            };
          } else if (callName === 'read_file') {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const stagedLatest = [...proposals]
              .reverse()
              .find((p) => (p.action === 'create' || p.action === 'edit') && p.path === filePath);
            const target = stagedLatest
              ? { path: filePath, content: stagedLatest.proposedContent, language: 'staged' }
              : fileMap.get(filePath);
            if (!target) {
              pushTrace('read_file', `Attempted to read missing file ${filePath}`);
              toolResult = { error: `File not found: ${filePath}` };
            } else {
              readFilesCount++;
              const allLines = target.content.split('\n');
              const startLine =
                typeof args.startLine === 'number' && args.startLine >= 1 ? args.startLine : 1;
              const endLine =
                typeof args.endLine === 'number' && args.endLine >= startLine
                  ? Math.min(allLines.length, args.endLine)
                  : Math.min(allLines.length, startLine + 499);
              const slice = allLines.slice(startLine - 1, endLine).join('\n');
              pushTrace('read_file', `Read ${filePath} (lines ${startLine}–${endLine} of ${allLines.length})`);
              toolResult = {
                path: target.path,
                language: target.language,
                totalLines: allLines.length,
                startLine,
                endLine,
                content: slice,
              };
            }
          } else if (callName === 'set_implementation_plan' && mode === 'agent') {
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
          } else if (callName === 'search_workspace') {
            const query = typeof args.query === 'string' ? args.query : '';
            const caseSensitive = Boolean(args.caseSensitive);
            const matches: Array<{ path: string; line: number; text: string }> = [];
            const needle = caseSensitive ? query : query.toLowerCase();

            if (needle) {
              for (const f of workspace.files) {
                const lines = f.content.split('\n');
                for (let i = 0; i < lines.length; i++) {
                  const hay = caseSensitive ? lines[i] : lines[i].toLowerCase();
                  if (hay.includes(needle)) {
                    matches.push({ path: f.path, line: i + 1, text: lines[i].trim() });
                    if (matches.length >= 50) break;
                  }
                }
                if (matches.length >= 50) break;
              }
            }
            pushTrace('search_workspace', `Searched "${query}" (${matches.length} matches)`);
            toolResult = { query, matches };
          } else if (callName === 'propose_create_folder' && mode === 'agent') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const rawFolder = typeof args.folderPath === 'string' ? args.folderPath.trim() : '';
              const cleanFolder = rawFolder.replace(/^\/+|\/+$/g, '');
              const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
              const rationale =
                typeof args.rationale === 'string'
                  ? args.rationale
                  : isWorkspaceRoot
                    ? `Initialize workspace root folder "${cleanFolder}".`
                    : `Create project subfolder "${cleanFolder}".`;

              if (!cleanFolder) {
                toolResult = { error: 'folderPath cannot be empty.' };
              } else {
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
          } else if (callName === 'propose_edit_file' && mode === 'agent') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
            const filePath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+/, '') : '';
            const newContent = typeof args.newContent === 'string' ? args.newContent : '';
            const rationale =
              typeof args.rationale === 'string' ? args.rationale : 'Proposed file update.';
            const existing = fileMap.get(filePath);
            if (!existing) {
              // If the file was already staged via propose_create_file in this turn, update that staged proposal!
              const existingCreateIdx = proposals.findIndex(
                (p) => p.action === 'create' && p.path === filePath
              );
              if (existingCreateIdx !== -1) {
                proposals[existingCreateIdx] = {
                  ...proposals[existingCreateIdx],
                  proposedContent: newContent,
                  rationale,
                };
                lastVerifyAfterFinalEdit = false;
                pushTrace('propose_edit_file', `Updated staged new file ${filePath}`);
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId: proposals[existingCreateIdx].id,
                  path: filePath,
                  message: 'Updated staged new file proposal.',
                };
              } else {
                toolResult = { error: `Cannot edit non-existent file: ${filePath}. Use propose_create_file instead.` };
              }
            } else {
              const existingEditIdx = proposals.findIndex(
                (p) => p.action === 'edit' && p.path === filePath
              );
              const proposalId =
                existingEditIdx !== -1
                  ? proposals[existingEditIdx].id
                  : `prop-${Date.now()}-${proposals.length + 1}`;
              const nextProp: StagedProposal = {
                id: proposalId,
                action: 'edit',
                path: filePath,
                rationale,
                originalContent: existing.content,
                proposedContent: newContent,
                status: 'pending',
              };
              if (existingEditIdx !== -1) {
                proposals[existingEditIdx] = nextProp;
              } else {
                proposals.push(nextProp);
              }
              lastVerifyAfterFinalEdit = false;
              pushTrace('propose_edit_file', `Staged edit proposal for ${filePath}`);
              toolResult = {
                status: 'pending_user_permission',
                proposalId,
                path: filePath,
                message: 'Edit staged for explicit user approval.',
              };
            }
            }
          } else if (callName === 'propose_create_file' && mode === 'agent') {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
            const filePath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+/, '') : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const rationale =
              typeof args.rationale === 'string' ? args.rationale : 'Proposed new file.';
            const existingCreateIdx = proposals.findIndex(
              (p) => p.action === 'create' && p.path === filePath
            );
            const proposalId =
              existingCreateIdx !== -1
                ? proposals[existingCreateIdx].id
                : `prop-${Date.now()}-${proposals.length + 1}`;
            const nextProp: StagedProposal = {
              id: proposalId,
              action: 'create',
              path: filePath,
              rationale,
              originalContent: '',
              proposedContent: content,
              status: 'pending',
            };
            if (existingCreateIdx !== -1) {
              proposals[existingCreateIdx] = nextProp;
            } else {
              proposals.push(nextProp);
            }
            lastVerifyAfterFinalEdit = false;
            pushTrace('propose_create_file', `Staged new file proposal ${filePath}`);
            toolResult = {
              status: 'pending_user_permission',
              proposalId,
              path: filePath,
              message: 'New file staged for explicit user approval.',
            };
            }
          } else if (callName === 'propose_delete_file' && mode === 'agent') {
            const filePath = typeof args.path === 'string' ? args.path : '';
            const rationale =
              typeof args.rationale === 'string' ? args.rationale : 'Proposed file removal.';
            const existing = fileMap.get(filePath);
            if (!existing) {
              toolResult = { error: `File does not exist: ${filePath}` };
            } else {
              const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
              proposals.push({
                id: proposalId,
                action: 'delete',
                path: filePath,
                rationale,
                originalContent: existing.content,
                proposedContent: '',
                status: 'pending',
              });
              lastVerifyAfterFinalEdit = false;
              pushTrace('propose_delete_file', `Staged delete proposal for ${filePath}`);
              toolResult = {
                status: 'pending_user_permission',
                proposalId,
                path: filePath,
                message: 'Deletion staged for explicit user approval.',
              };
            }
          } else if (callName === 'propose_delete_bulk' && mode === 'agent') {
            const scope = args.scope === 'folder' ? 'folder' : 'all';
            const rawFolder = typeof args.folderPath === 'string' ? args.folderPath.trim() : '';
            const cleanFolder = rawFolder.replace(/^\/+|\/+$/g, '');
            const rationale =
              typeof args.rationale === 'string'
                ? args.rationale
                : scope === 'all'
                  ? 'Delete all files and folders in the current workspace.'
                  : `Delete folder "${cleanFolder}" and all of its contents.`;

            if (scope === 'folder' && !cleanFolder) {
              toolResult = { error: 'folderPath is required when scope is "folder".' };
            } else {
              const targetFiles =
                scope === 'all'
                  ? workspace.files.map((f) => f.path)
                  : workspace.files
                      .filter((f) => f.path === cleanFolder || f.path.startsWith(`${cleanFolder}/`))
                      .map((f) => f.path);
              const targetFolders =
                scope === 'all'
                  ? workspace.folders
                  : workspace.folders.filter(
                      (fld) => fld === cleanFolder || fld.startsWith(`${cleanFolder}/`)
                    );

              if (targetFiles.length === 0 && targetFolders.length === 0) {
                toolResult = {
                  error:
                    scope === 'all'
                      ? 'The workspace is already empty.'
                      : `No files or folder found matching "${cleanFolder}".`,
                };
              } else {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                const previewList = targetFiles.slice(0, 30).join('\n');
                const moreSuffix =
                  targetFiles.length > 30
                    ? `\n... and ${targetFiles.length - 30} more files`
                    : '';
                proposals.push({
                  id: proposalId,
                  action: 'delete_bulk',
                  path: scope === 'all' ? workspace.name || 'entire-workspace' : cleanFolder,
                  deleteScope: scope,
                  affectedCount: targetFiles.length,
                  rationale,
                  originalContent: `${previewList}${moreSuffix}`,
                  proposedContent: '',
                  status: 'pending',
                });
                lastVerifyAfterFinalEdit = false;
                pushTrace(
                  'propose_delete_bulk',
                  scope === 'all'
                    ? `Staged workspace clear (${targetFiles.length} files)`
                    : `Staged folder deletion "${cleanFolder}" (${targetFiles.length} files)`
                );
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId,
                  scope,
                  affectedFiles: targetFiles.length,
                  affectedFolders: targetFolders.length,
                  message: 'Bulk deletion staged as a permission card for explicit user approval.',
                };
              }
            }
          } else if (callName === 'propose_run_command' && mode === 'agent') {
            const command = typeof args.command === 'string' ? args.command.trim() : '';
            const rawCwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
            const rationale =
              typeof args.rationale === 'string' ? args.rationale : 'Proposed terminal command execution.';
            if (!command) {
              toolResult = { error: 'Command cannot be empty.' };
            } else {
              let safeCwd = '';
              let cwdError: string | null = null;
              if (rawCwd) {
                try {
                  resolveConfinedWorkspacePath('/workspace', rawCwd);
                  safeCwd = rawCwd.replace(/^\/+|\/+$/g, '');
                } catch (e) {
                  cwdError = e instanceof Error ? e.message : 'Invalid working directory.';
                }
              }
              if (cwdError) {
                toolResult = { error: cwdError };
              } else {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                proposals.push({
                  id: proposalId,
                  action: 'command',
                  path: safeCwd || workspace.name || '.',
                  command,
                  cwd: safeCwd,
                  rationale,
                  originalContent: '',
                  proposedContent: command,
                  status: 'pending',
                });
                pushTrace('propose_run_command', `Staged terminal command "${command}"`);
                toolResult = {
                  status: 'pending_user_permission',
                  proposalId,
                  command,
                  cwd: safeCwd || '.',
                  message: 'Terminal command staged for explicit user permission.',
                };
              }
            }
          } else if (callName === 'verify_workspace_project' && mode === 'agent') {
            const verifyCommand =
              typeof args.verifyCommand === 'string' ? args.verifyCommand.trim() : undefined;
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
            const filePath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+/, '') : '';
            const content = typeof args.content === 'string' ? args.content : '';
            const rationale =
              typeof args.rationale === 'string' && args.rationale.trim()
                ? args.rationale.trim()
                : `Write ${filePath}`;
            if (!filePath) {
              toolResult = { error: 'path cannot be empty.' };
            } else {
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
            const filePath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+/, '') : '';
            const targetBlock = typeof args.target_block === 'string' ? args.target_block : '';
            const replacementBlock = typeof args.replacement_block === 'string' ? args.replacement_block : '';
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
          } else if (callName === 'delete_file_or_folder') {
            const rawPath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+|\/+$/g, '') : '';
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
          } else if (callName === 'rename_file_or_folder') {
            const oldPath = typeof args.path === 'string' ? args.path.trim().replace(/^\/+|\/+$/g, '') : '';
            const newRaw = typeof args.new_name === 'string' ? args.new_name.trim().replace(/^\/+|\/+$/g, '') : '';
            const rationale =
              typeof args.rationale === 'string' && args.rationale.trim()
                ? args.rationale.trim()
                : `Rename ${oldPath} to ${newRaw}`;
            const mergedNow = getMergedWorkspaceMap();
            const hasExact = mergedNow.has(oldPath);
            const hasPrefix = Array.from(mergedNow.keys()).some((k) => k.startsWith(`${oldPath}/`));
            if (!oldPath || !newRaw || (!hasExact && !hasPrefix)) {
              toolResult = { error: `Cannot rename missing file or folder: "${oldPath}".` };
            } else {
              const targetNewPath =
                !newRaw.includes('/') && oldPath.includes('/')
                  ? `${oldPath.slice(0, oldPath.lastIndexOf('/'))}/${newRaw}`
                  : newRaw;
              const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
              proposals.push({
                id: proposalId,
                action: 'rename',
                path: oldPath,
                newPath: targetNewPath,
                rationale,
                originalContent: oldPath,
                proposedContent: targetNewPath,
                status: 'pending',
              });
              lastVerifyAfterFinalEdit = false;
              pushTrace('rename_file_or_folder', `Staged rename ${oldPath} → ${targetNewPath}`);
              toolResult = {
                status: 'pending_user_permission',
                proposalId,
                oldPath,
                newPath: targetNewPath,
              };
            }
          } else if (callName === 'run_shell_command') {
            const command = typeof args.command === 'string' ? args.command.trim() : '';
            const cwd = typeof args.working_directory === 'string' ? args.working_directory.trim() : '';
            const timeoutMs = typeof args.timeout_ms === 'number' ? args.timeout_ms : 25000;
            if (!command) {
              toolResult = { error: 'command cannot be empty.' };
            } else {
              const mergedMap = getMergedWorkspaceMap();
              const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
              try {
                const execRes = await runWorkspaceCommand({
                  sessionId: `agent-sandbox-${Date.now()}`,
                  workspaceName: suggestedWorkspaceName || workspace.name || 'workspace',
                  command,
                  cwd,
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
                  `Ran "${command}" (exit ${execRes.exitCode})${execRes.exitCode === 0 ? '' : ' — failed'}`
                );
                toolResult = {
                  exitCode: execRes.exitCode,
                  stdout: execRes.stdout,
                  stderr: execRes.stderr,
                  diagnosticsCount: latestDiagnostics.length,
                  retryAttemptsRemaining: Math.max(0, 5 - buildFailureLoops),
                };
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                recentBuildLogs.push(msg);
                latestDiagnostics = parseCompilerDiagnostics(msg);
                buildFailureLoops++;
                toolResult = { exitCode: 1, stdout: '', stderr: msg };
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
            const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
            try {
              const execRes = await runWorkspaceCommand({
                sessionId: `agent-tests-${Date.now()}`,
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
            const rawTarget = typeof args.target === 'string' ? args.target.trim() : 'windows-exe';
            const validTargets: DeliverableTarget[] = [
              'android-apk',
              'windows-exe',
              'desktop-python',
              'macos-dmg',
              'linux-appimage',
              'source-zip',
            ];
            const target: DeliverableTarget = validTargets.includes(rawTarget as DeliverableTarget)
              ? (rawTarget as DeliverableTarget)
              : 'windows-exe';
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
            const sdkInitPath =
              typeof args.sdk_init_path === 'string' ? args.sdk_init_path.trim().replace(/^\/+/, '') : undefined;
            const sdkInitContent =
              typeof args.sdk_init_content === 'string' ? args.sdk_init_content : undefined;
            const configFilePath =
              typeof args.config_file_path === 'string'
                ? args.config_file_path.trim().replace(/^\/+/, '')
                : 'firebase-applet-config.json';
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
            toolResult = { error: `Tool "${callName}" is unavailable in ${mode} mode.` };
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

  const httpServer = http.createServer(app);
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
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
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

  const port = serverPort;

  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Hafiz Code Editor (HCE) server running at http://localhost:${port}`);
  });
}

startServer();
