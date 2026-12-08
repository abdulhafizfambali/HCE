import { Type, type FunctionDeclaration } from '@google/genai';

export type ToolPermission = 'read_only' | 'auto_safe' | 'approval_required';
export type ToolCategory = 'file' | 'analysis' | 'execution' | 'testing' | 'preview' | 'git' | 'build' | 'planning';

export interface HceToolDefinition {
  name: string;
  description: string;
  category: ToolCategory;
  permission: ToolPermission;
  declaration: FunctionDeclaration;
}

export const listDirectoryTreeTool: HceToolDefinition = {
  name: 'list_directory_tree',
  description:
    'Recursively retrieve all files and folders in the workspace (automatically ignoring .git, build, node_modules, and .gradle).',
  category: 'file',
  permission: 'read_only',
  declaration: {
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
  },
};

export const searchCodebaseTool: HceToolDefinition = {
  name: 'search_codebase',
  description:
    'Run a regex grep across the codebase, returning matching file paths and exact 1-based line numbers.',
  category: 'file',
  permission: 'read_only',
  declaration: {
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
  },
};

export const readFileLinesTool: HceToolDefinition = {
  name: 'read_file_lines',
  description: 'Read a precise 1-based line window of a file without token bloat.',
  category: 'file',
  permission: 'read_only',
  declaration: {
    name: 'read_file_lines',
    description: 'Read a precise 1-based line window of a file without token bloat.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        start_line: { type: Type.INTEGER, description: '1-based start line.' },
        end_line: { type: Type.INTEGER, description: '1-based end line.' },
      },
      required: ['path'],
    },
  },
};

export const proposeCreateFolderTool: HceToolDefinition = {
  name: 'propose_create_folder',
  description:
    'Create/initialize a workspace root folder (when no workspace folder is open yet) or create a project subfolder (e.g. "src/components", "server/routes"). Use this at the start of new project builds unless the user requested no folders.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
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
  },
};

export const writeFileContentTool: HceToolDefinition = {
  name: 'write_file_content',
  description:
    'Create a new file or completely replace an existing file in the workspace (staged for user approval while immediately visible in virtual sandbox verification).',
  category: 'file',
  permission: 'approval_required',
  declaration: {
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
  },
};

export const patchFileContentTool: HceToolDefinition = {
  name: 'patch_file_content',
  description: 'Perform a surgical diff-based patch on a single contiguous block of code in an existing file.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'patch_file_content',
    description: 'Perform a surgical diff-based patch on a single contiguous block of code in an existing file.',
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
  },
};

export const deleteFileOrFolderTool: HceToolDefinition = {
  name: 'delete_file_or_folder',
  description: 'Propose deleting a file or folder tree (requires explicit user confirmation card).',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'delete_file_or_folder',
    description: 'Propose deleting a file or folder tree (requires explicit user confirmation card).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file or folder path to delete.' },
        rationale: { type: Type.STRING, description: 'Concise 1-sentence explanation.' },
      },
      required: ['path'],
    },
  },
};

export const renameFileOrFolderTool: HceToolDefinition = {
  name: 'rename_file_or_folder',
  description: 'Propose renaming or moving a file or folder in place (requires explicit user approval card).',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'rename_file_or_folder',
    description: 'Propose renaming or moving a file or folder in place (requires explicit user approval card).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Current workspace-relative file or folder path.' },
        new_name: { type: Type.STRING, description: 'New workspace-relative path or filename.' },
        rationale: { type: Type.STRING, description: 'Concise 1-sentence explanation.' },
      },
      required: ['path', 'new_name'],
    },
  },
};

export const runShellCommandTool: HceToolDefinition = {
  name: 'run_shell_command',
  description:
    'Run a command inside the isolated workspace sandbox. Read-only inspection commands (ls, cat, grep, find, wc, pwd, tree, git status/log/diff) execute immediately; state-mutating, destructive, file-redirecting, package-installing, or script-executing commands stage an explicit user approval card first.',
  category: 'execution',
  permission: 'approval_required',
  declaration: {
    name: 'run_shell_command',
    description:
      'Run a command inside the isolated workspace sandbox. Read-only inspection commands (ls, cat, grep, find, wc, pwd, tree, git status/log/diff) execute immediately; state-mutating, destructive, file-redirecting, package-installing, or script-executing commands stage an explicit user approval card first.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: 'Command string to run in the sandbox.' },
        working_directory: { type: Type.STRING, description: 'Optional relative subfolder (default root "").' },
        timeout_ms: { type: Type.INTEGER, description: 'Execution timeout in milliseconds (default 25000).' },
        rationale: { type: Type.STRING, description: 'Concise explanation of why running this command is needed.' },
      },
      required: ['command'],
    },
  },
};

export const getCompilerDiagnosticsTool: HceToolDefinition = {
  name: 'get_compiler_diagnostics',
  description:
    'Parse recent Gradle/Kotlin, TypeScript, esbuild, or Python build/test logs into structured error diagnostics (file_path, line_number, error_code, error_message).',
  category: 'analysis',
  permission: 'read_only',
  declaration: {
    name: 'get_compiler_diagnostics',
    description:
      'Parse recent Gradle/Kotlin, TypeScript, esbuild, or Python build/test logs into structured error diagnostics (file_path, line_number, error_code, error_message).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
};

export const captureUiScreenshotTool: HceToolDefinition = {
  name: 'capture_ui_screenshot',
  description:
    'Render the staged web/UI entry page in headless Chromium, capture a screenshot PNG into multimodal context, and audit accessibility & layout invariants.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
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
  },
};

export const runAutomatedTestsTool: HceToolDefinition = {
  name: 'run_automated_tests',
  description:
    'Run project unit tests in the sandbox (auto-detects `node --test` or `python3 -m unittest`, or runs an allowlisted test command such as `pytest`) and return pass/fail metrics and diagnostics.',
  category: 'testing',
  permission: 'auto_safe',
  declaration: {
    name: 'run_automated_tests',
    description:
      'Run project unit tests in the sandbox (auto-detects `node --test` or `python3 -m unittest`, or runs an allowlisted test command such as `pytest`) and return pass/fail metrics and diagnostics.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        test_command: {
          type: Type.STRING,
          description: 'Optional test command (e.g. "node --test", "python3 -m unittest", "pytest").',
        },
      },
    },
  },
};

export const searchPackageRegistryTool: HceToolDefinition = {
  name: 'search_package_registry',
  description:
    'Query npm, PyPI, or Maven Central for official, compatible library names and latest stable version numbers.',
  category: 'execution',
  permission: 'read_only',
  declaration: {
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
  },
};

export const updateExecutionChecklistTool: HceToolDefinition = {
  name: 'update_execution_checklist',
  description: 'Update the live 4-to-6 step progress checklist shown to the user during execution.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
    name: 'update_execution_checklist',
    description: 'Update the live 4-to-6 step progress checklist shown to the user during execution.',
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
  },
};

export const setImplementationPlanTool: HceToolDefinition = {
  name: 'set_implementation_plan',
  description:
    'Draft the initial architectural & step-by-step implementation plan (Pass 1/5) AFTER reading the user prompt and inspecting existing files. Immediately follow with at least 4 sequential review_implementation_plan passes checking the plan against every requirement in the user prompt.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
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
  },
};

export const reviewImplementationPlanTool: HceToolDefinition = {
  name: 'review_implementation_plan',
  description:
    'Review and refine the implementation plan against every requirement in the user prompt. MUST be run in a sequential loop at least 5 times (combined with set_implementation_plan) before creating or editing any files.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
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
  },
};

export const iteratePlanItemTool: HceToolDefinition = {
  name: 'iterate_plan_item',
  description:
    'Log and advance one pass (Loop 1..5) while tackling an individual planned item until completely convinced it is verified and resolved.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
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
  },
};

export const replanTaskTool: HceToolDefinition = {
  name: 'replan_task',
  description:
    'Decompose a problem into smaller divide-and-conquer sub-problems or revise your plan after diagnosing a build/test failure. Always call this when hitting an obstacle or replanning next steps.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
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
  },
};

export const proposeFirebaseSetupTool: HceToolDefinition = {
  name: 'propose_firebase_setup',
  description:
    'Stage a permission-gated Firebase Project Creation & Connection proposal that presents the exact Firestore Security Rules for explicit user agreement BEFORE writing Firebase config, blueprint, rules, or SDK initialization files.',
  category: 'build',
  permission: 'approval_required',
  declaration: {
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
  },
};

export const buildDeliverablePackageTool: HceToolDefinition = {
  name: 'build_deliverable_package',
  description:
    'Compile/validate the project and package a downloadable deliverable artifact (.apk binary or Gradle Android Studio/GitHub Actions APK Kit, Python PyInstaller+InnoSetup Windows Desktop Installer Kit, Electron NSIS .exe/.dmg/.AppImage kit, or source .zip) with direct download URL and install instructions.',
  category: 'build',
  permission: 'auto_safe',
  declaration: {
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
  },
};

export const verifyWorkspaceProjectTool: HceToolDefinition = {
  name: 'verify_workspace_project',
  description:
    'Automatically verify all existing and newly proposed project files (syntax check for TS/JS/JSX/TSX/JSON/Python) and optionally run a sandboxed verification command BEFORE finishing. Always call this after creating/editing project files to confirm the project works with zero errors.',
  category: 'analysis',
  permission: 'auto_safe',
  declaration: {
    name: 'verify_workspace_project',
    description:
      'Automatically verify all existing and newly proposed project files (syntax check for TS/JS/JSX/TSX/JSON/Python) and optionally run a sandboxed verification command BEFORE finishing. Always call this after creating/editing project files to confirm the project works with zero errors.',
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
  },
};

export const ACTIVE_HCE_TOOLS: HceToolDefinition[] = [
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
  verifyWorkspaceProjectTool,
];

export const ACTIVE_HCE_TOOL_DECLARATIONS: FunctionDeclaration[] = ACTIVE_HCE_TOOLS.map(
  (tool) => tool.declaration
);

export const HCE_TOOL_REGISTRY_BY_NAME: ReadonlyMap<string, HceToolDefinition> = new Map(
  ACTIVE_HCE_TOOLS.map((tool) => [tool.name, tool])
);

export function getToolDefinition(name: string): HceToolDefinition | undefined {
  return HCE_TOOL_REGISTRY_BY_NAME.get(name);
}
