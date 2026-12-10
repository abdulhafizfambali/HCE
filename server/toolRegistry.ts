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

export const readFileTool: HceToolDefinition = {
  name: 'read_file',
  description:
    'Read a workspace file intelligently with automatic chunking/range support and extracted symbol index for large files.',
  category: 'file',
  permission: 'read_only',
  declaration: {
    name: 'read_file',
    description:
      'Read a workspace file intelligently with automatic chunking/range support and extracted symbol index for large files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        start_line: { type: Type.INTEGER, description: 'Optional 1-based start line for large files.' },
        end_line: { type: Type.INTEGER, description: 'Optional 1-based end line for large files.' },
      },
      required: ['path'],
    },
  },
};

export const getFileMetadataTool: HceToolDefinition = {
  name: 'get_file_metadata',
  description:
    'Get line count, byte size, detected language, and top-level symbols (functions/classes/routes/exports) of a file without loading all lines.',
  category: 'analysis',
  permission: 'read_only',
  declaration: {
    name: 'get_file_metadata',
    description:
      'Get line count, byte size, detected language, and top-level symbols (functions/classes/routes/exports) of a file without loading all lines.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
      },
      required: ['path'],
    },
  },
};

export const inspectProjectStructureTool: HceToolDefinition = {
  name: 'inspect_project_structure',
  description:
    'Analyze the project architecture: detected languages/stacks, manifests (package.json, requirements.txt, etc.), entry points, UI files, test files, and top-level directory breakdown.',
  category: 'analysis',
  permission: 'read_only',
  declaration: {
    name: 'inspect_project_structure',
    description:
      'Analyze the project architecture: detected languages/stacks, manifests (package.json, requirements.txt, etc.), entry points, UI files, test files, and top-level directory breakdown.',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
};

export const searchSymbolsTool: HceToolDefinition = {
  name: 'search_symbols',
  description:
    'Search functions, classes, components, interfaces, types, and methods across the workspace by symbol name.',
  category: 'analysis',
  permission: 'read_only',
  declaration: {
    name: 'search_symbols',
    description:
      'Search functions, classes, components, interfaces, types, and methods across the workspace by symbol name.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: 'Optional substring filter for symbol name (empty lists all symbols).' },
        file_path: { type: Type.STRING, description: 'Optional single workspace file path to restrict symbol search.' },
      },
    },
  },
};

export const findReferencesTool: HceToolDefinition = {
  name: 'find_references',
  description: 'Find all whole-identifier usages/references of a symbol across workspace source files.',
  category: 'analysis',
  permission: 'read_only',
  declaration: {
    name: 'find_references',
    description: 'Find all whole-identifier usages/references of a symbol across workspace source files.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        symbol: { type: Type.STRING, description: 'Exact identifier/symbol name to locate references for.' },
        file_extension_filter: { type: Type.STRING, description: 'Optional comma-separated extensions, e.g. "ts,tsx".' },
      },
      required: ['symbol'],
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

export const launchApplicationTool: HceToolDefinition = {
  name: 'launch_application',
  description:
    'Launch the workspace application in an isolated sandbox on a local port (auto-detects Node/Express/Python server or serves static web entry cleanly), waits for HTTP readiness, and returns its live URL and startup logs.',
  category: 'preview',
  permission: 'auto_safe',
  declaration: {
    name: 'launch_application',
    description:
      'Launch the workspace application in an isolated sandbox on a local port (auto-detects Node/Express/Python server or serves static web entry cleanly), waits for HTTP readiness, and returns its live URL and startup logs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        start_command: { type: Type.STRING, description: 'Optional explicit command (e.g. "node server.js", "npm start", "python3 app.py").' },
        entry_html_path: { type: Type.STRING, description: 'Optional HTML entry path (e.g. "dist/index.html" or "index.html").' },
        health_path: { type: Type.STRING, description: 'Optional health check HTTP path starting with "/" (default "/").' },
      },
    },
  },
};

export const openApplicationPreviewTool: HceToolDefinition = {
  name: 'open_application_preview',
  description:
    'Sync workspace web files to an isolated HCE live preview session and return its ready preview URL and file count.',
  category: 'preview',
  permission: 'auto_safe',
  declaration: {
    name: 'open_application_preview',
    description:
      'Sync workspace web files to an isolated HCE live preview session and return its ready preview URL and file count.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path (default "index.html").' },
      },
    },
  },
};

export const captureViewportScreenshotTool: HceToolDefinition = {
  name: 'capture_viewport_screenshot',
  description:
    'Capture a real Chromium viewport screenshot PNG of the running application or staged HTML entry alongside live DOM/console/pageerror/overflow/overlap telemetry.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'capture_viewport_screenshot',
    description:
      'Capture a real Chromium viewport screenshot PNG of the running application or staged HTML entry alongside live DOM/console/pageerror/overflow/overlap telemetry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: 'Optional live URL returned by launch_application.' },
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path (used if target_url omitted).' },
        viewport_width: { type: Type.INTEGER, description: 'Viewport width in pixels (default 1280).' },
        viewport_height: { type: Type.INTEGER, description: 'Viewport height in pixels (default 800).' },
        label: { type: Type.STRING, description: 'Short label for this screenshot (e.g. "Desktop home before fix").' },
        wait_for_selector: { type: Type.STRING, description: 'Optional CSS selector to wait for before capture.' },
      },
    },
  },
};

export const captureFullPageScreenshotTool: HceToolDefinition = {
  name: 'capture_full_page_screenshot',
  description:
    'Capture a full-page scrollable PNG screenshot in headless Chromium plus live DOM/console/overflow telemetry.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'capture_full_page_screenshot',
    description:
      'Capture a full-page scrollable PNG screenshot in headless Chromium plus live DOM/console/overflow telemetry.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: 'Optional live URL returned by launch_application.' },
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path (used if target_url omitted).' },
        viewport_width: { type: Type.INTEGER, description: 'Viewport width in pixels (default 1440).' },
        viewport_height: { type: Type.INTEGER, description: 'Viewport height in pixels (default 900).' },
        label: { type: Type.STRING, description: 'Short label for this full-page capture.' },
      },
    },
  },
};

export const captureResponsiveScreenshotsTool: HceToolDefinition = {
  name: 'capture_responsive_screenshots',
  description:
    'Capture desktop (1440x900), tablet (768x1024), and mobile (390x844) PNG screenshots plus DOM/overflow/overlap telemetry in one Chromium session.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'capture_responsive_screenshots',
    description:
      'Capture desktop (1440x900), tablet (768x1024), and mobile (390x844) PNG screenshots plus DOM/overflow/overlap telemetry in one Chromium session.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: 'Optional live URL returned by launch_application.' },
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path.' },
        full_page: { type: Type.BOOLEAN, description: 'Capture full scrollable page at each viewport (default true).' },
        label_prefix: { type: Type.STRING, description: 'Optional label prefix (e.g. "Initial build" or "After fix").' },
      },
    },
  },
};

export const inspectScreenshotTool: HceToolDefinition = {
  name: 'inspect_screenshot',
  description:
    'Inspect an actual captured PNG screenshot (by shot_id) with multimodal vision + DOM telemetry to detect layout overlap, overflow, contrast, broken assets, or visual bugs.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'inspect_screenshot',
    description:
      'Inspect an actual captured PNG screenshot (by shot_id) with multimodal vision + DOM telemetry to detect layout overlap, overflow, contrast, broken assets, or visual bugs.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        shot_id: { type: Type.STRING, description: 'The shotId returned by a screenshot capture tool.' },
        question: { type: Type.STRING, description: 'Optional specific UI aspect or defect to verify.' },
      },
      required: ['shot_id'],
    },
  },
};

export const compareScreenshotsTool: HceToolDefinition = {
  name: 'compare_screenshots',
  description:
    'Compare a before_shot_id and after_shot_id visually and via DOM telemetry to verify a UI fix resolved defects without regressions.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'compare_screenshots',
    description:
      'Compare a before_shot_id and after_shot_id visually and via DOM telemetry to verify a UI fix resolved defects without regressions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        before_shot_id: { type: Type.STRING, description: 'shotId before the fix.' },
        after_shot_id: { type: Type.STRING, description: 'shotId after the fix.' },
        goal: { type: Type.STRING, description: 'Visual defect or improvement that was targeted.' },
      },
      required: ['before_shot_id', 'after_shot_id'],
    },
  },
};

export const inspectElementTool: HceToolDefinition = {
  name: 'inspect_element',
  description:
    'Query live computed styles, bounding boxes, visibility, and viewport overflow status for a CSS selector in headless Chromium.',
  category: 'preview',
  permission: 'read_only',
  declaration: {
    name: 'inspect_element',
    description:
      'Query live computed styles, bounding boxes, visibility, and viewport overflow status for a CSS selector in headless Chromium.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        selector: { type: Type.STRING, description: 'CSS selector to inspect (e.g. "header", ".nav-bar", "#submit-btn").' },
        target_url: { type: Type.STRING, description: 'Optional live URL from launch_application.' },
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path if target_url omitted.' },
        viewport_width: { type: Type.INTEGER, description: 'Optional viewport width (default 1280).' },
        viewport_height: { type: Type.INTEGER, description: 'Optional viewport height (default 800).' },
      },
      required: ['selector'],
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

export const editFileLinesTool: HceToolDefinition = {
  name: 'edit_file_lines',
  description:
    'Surgically replace a specific range of 1-based lines (start_line to end_line) in an existing file with replacement_content without modifying or overwriting the rest of the file.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'edit_file_lines',
    description:
      'Surgically replace a specific range of 1-based lines (start_line to end_line) in an existing file with replacement_content without modifying or overwriting the rest of the file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        start_line: { type: Type.INTEGER, description: '1-based starting line number to replace.' },
        end_line: { type: Type.INTEGER, description: '1-based ending line number (inclusive) to replace.' },
        replacement_content: {
          type: Type.STRING,
          description: 'New code/text lines to insert in place of the specified range.',
        },
        rationale: { type: Type.STRING, description: 'Concise explanation of the edit.' },
      },
      required: ['path', 'start_line', 'end_line', 'replacement_content'],
    },
  },
};

export const appendFileContentTool: HceToolDefinition = {
  name: 'append_file_content',
  description:
    'Append code/content to the end of a file (or create the file if it does not exist yet). Essential for constructing very large files of thousands of lines section-by-section without truncation.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'append_file_content',
    description:
      'Append code/content to the end of a file (or create the file if it does not exist yet). Essential for constructing very large files of thousands of lines section-by-section without truncation.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        content: {
          type: Type.STRING,
          description: 'Code or text content to append to the end of the file.',
        },
        rationale: { type: Type.STRING, description: 'Concise explanation of why this section is appended.' },
      },
      required: ['path', 'content'],
    },
  },
};

export const deployToFreeHostingTool: HceToolDefinition = {
  name: 'deploy_to_free_hosting',
  description:
    'Configure and host the user project on free website hosting platforms (HCE Live Server Preview, GitHub Pages, Vercel, Netlify, Cloudflare Pages, Firebase Hosting, Render, or Surge) and provide the user with the direct live URL to their website.',
  category: 'build',
  permission: 'auto_safe',
  declaration: {
    name: 'deploy_to_free_hosting',
    description:
      'Configure and host the user project on free website hosting platforms (HCE Live Server Preview, GitHub Pages, Vercel, Netlify, Cloudflare Pages, Firebase Hosting, Render, or Surge) and provide the user with the direct live URL to their website.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        provider: {
          type: Type.STRING,
          description:
            'Free hosting platform: "hce-live-preview", "github-pages", "vercel", "netlify", "cloudflare-pages", "firebase-hosting", "render", or "surge".',
        },
        project_name: {
          type: Type.STRING,
          description: 'Project or subdomain name (e.g. "school-mgmt-app").',
        },
        build_output_dir: {
          type: Type.STRING,
          description: 'Build output or static directory (defaults to "." or "dist").',
        },
      },
      required: ['provider'],
    },
  },
};

export const insertCodeTool: HceToolDefinition = {
  name: 'insert_code',
  description:
    'Insert code at a 1-based line number or before/after an anchor snippet without rewriting the entire file.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'insert_code',
    description:
      'Insert code at a 1-based line number or before/after an anchor snippet without rewriting the entire file.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        code_to_insert: { type: Type.STRING, description: 'Code snippet to insert.' },
        line_number: { type: Type.INTEGER, description: 'Optional 1-based line number to insert before (or after with position="after").' },
        anchor_text: { type: Type.STRING, description: 'Optional unique existing snippet to anchor insertion.' },
        position: { type: Type.STRING, description: '"before" or "after" (default "before" for line_number, "after" for anchor_text).' },
        rationale: { type: Type.STRING, description: 'Concise reason for this insertion.' },
      },
      required: ['path', 'code_to_insert'],
    },
  },
};

export const replaceTextTool: HceToolDefinition = {
  name: 'replace_text',
  description: 'Replace an exact text snippet (or all exact occurrences when replace_all=true) in an existing file safely.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'replace_text',
    description: 'Replace an exact text snippet (or all exact occurrences when replace_all=true) in an existing file safely.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        old_text: { type: Type.STRING, description: 'Exact existing text to replace.' },
        new_text: { type: Type.STRING, description: 'Replacement text.' },
        replace_all: { type: Type.BOOLEAN, description: 'Set true to replace multiple exact matches in this file.' },
        rationale: { type: Type.STRING, description: 'Concise explanation.' },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
};

export const editSymbolTool: HceToolDefinition = {
  name: 'edit_symbol',
  description:
    'Surgically replace only a specific function, class, component, interface, or method block by symbol name in large files while leaving all other lines untouched.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'edit_symbol',
    description:
      'Surgically replace only a specific function, class, component, interface, or method block by symbol name in large files while leaving all other lines untouched.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Workspace-relative file path.' },
        symbol_name: { type: Type.STRING, description: 'Exact symbol/function/class name to replace.' },
        replacement_code: { type: Type.STRING, description: 'Complete updated definition for that symbol.' },
        rationale: { type: Type.STRING, description: 'Concise explanation.' },
      },
      required: ['path', 'symbol_name', 'replacement_code'],
    },
  },
};

export const renameSymbolTool: HceToolDefinition = {
  name: 'rename_symbol',
  description:
    'Safely rename an identifier/symbol across all matching workspace source files using whole-word boundary matching.',
  category: 'file',
  permission: 'approval_required',
  declaration: {
    name: 'rename_symbol',
    description:
      'Safely rename an identifier/symbol across all matching workspace source files using whole-word boundary matching.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        old_name: { type: Type.STRING, description: 'Current identifier name.' },
        new_name: { type: Type.STRING, description: 'New identifier name.' },
        file_extension_filter: { type: Type.STRING, description: 'Optional extensions, e.g. "ts,tsx".' },
        rationale: { type: Type.STRING, description: 'Concise explanation.' },
      },
      required: ['old_name', 'new_name'],
    },
  },
};

export const updateTaskLedgerTool: HceToolDefinition = {
  name: 'update_task_ledger',
  description:
    'Update the persistent task state ledger with extracted requirements, completed requirements, or current engineering stage so progress never gets lost across turns.',
  category: 'planning',
  permission: 'auto_safe',
  declaration: {
    name: 'update_task_ledger',
    description:
      'Update the persistent task state ledger with extracted requirements, completed requirements, or current engineering stage so progress never gets lost across turns.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        requirements: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'List of user requirement labels to track.',
        },
        completed_requirement: {
          type: Type.STRING,
          description: 'Requirement label to mark completed with current evidence.',
        },
        stage: {
          type: Type.STRING,
          description: 'Current workflow stage (intake, inspecting, planning, implementing, building, testing, visual_qa, verified, reporting).',
        },
        summary: { type: Type.STRING, description: 'Optional brief note on current state.' },
      },
    },
  },
};

export const ACTIVE_HCE_TOOLS: HceToolDefinition[] = [
  listDirectoryTreeTool,
  inspectProjectStructureTool,
  searchCodebaseTool,
  searchSymbolsTool,
  findReferencesTool,
  readFileTool,
  readFileLinesTool,
  getFileMetadataTool,
  proposeCreateFolderTool,
  writeFileContentTool,
  patchFileContentTool,
  editFileLinesTool,
  insertCodeTool,
  replaceTextTool,
  editSymbolTool,
  renameSymbolTool,
  appendFileContentTool,
  deleteFileOrFolderTool,
  renameFileOrFolderTool,
  runShellCommandTool,
  getCompilerDiagnosticsTool,
  launchApplicationTool,
  openApplicationPreviewTool,
  captureViewportScreenshotTool,
  captureFullPageScreenshotTool,
  captureResponsiveScreenshotsTool,
  captureUiScreenshotTool,
  inspectScreenshotTool,
  compareScreenshotsTool,
  inspectElementTool,
  runAutomatedTestsTool,
  searchPackageRegistryTool,
  updateExecutionChecklistTool,
  updateTaskLedgerTool,
  setImplementationPlanTool,
  reviewImplementationPlanTool,
  iteratePlanItemTool,
  replanTaskTool,
  proposeFirebaseSetupTool,
  deployToFreeHostingTool,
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
