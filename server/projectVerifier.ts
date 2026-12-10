import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';
import { resolveConfinedWorkspacePath, runWorkspaceCommand } from './terminalRunner.ts';
import { buildSafeSpawnCommand, resolveExecutable } from './toolchain.ts';
import { inspectProjectStructure } from './workspaceTools.ts';

const execFileAsync = promisify(execFile);

export interface VirtualFileInput {
  path: string;
  content: string;
  language?: string;
}

export interface StagedChangeInput {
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
  proposedContent: string;
  firebaseConfig?: {
    firestoreRules?: string;
    blueprintJson?: string;
    firebaseJson?: string;
    firebasercJson?: string;
    sdkInitPath?: string;
    sdkInitContent?: string;
    configFilePath?: string;
    configFileContent?: string;
  };
}

export interface ProjectVerifyResult {
  passed: boolean;
  checkedFiles: number;
  errors: string[];
  warnings: string[];
  detectedStacks?: string[];
  commandOutput?: string;
  commandExitCode?: number;
}

export function applyStagedChangesToVirtualMap(
  baseFiles: VirtualFileInput[],
  proposals: StagedChangeInput[]
): Map<string, string> {
  const map = new Map<string, string>();
  for (const f of baseFiles) {
    if (f.path) {
      map.set(f.path.replace(/^\/+/, ''), f.content);
    }
  }

  for (const prop of proposals) {
    const clean = (prop.path || '').replace(/^\/+/, '');
    if (prop.action === 'create' || prop.action === 'edit') {
      if (clean) map.set(clean, prop.proposedContent);
    } else if (prop.action === 'firebase_setup' && prop.firebaseConfig) {
      const fb = prop.firebaseConfig;
      if (fb.firestoreRules) map.set('firestore.rules', fb.firestoreRules);
      if (fb.blueprintJson) map.set('firebase-blueprint.json', fb.blueprintJson);
      if (fb.firebaseJson) map.set('firebase.json', fb.firebaseJson);
      if (fb.firebasercJson) map.set('.firebaserc', fb.firebasercJson);
      if (fb.sdkInitPath && fb.sdkInitContent) {
        map.set(fb.sdkInitPath.replace(/^\/+/, ''), fb.sdkInitContent);
      }
      if (fb.configFilePath && fb.configFileContent) {
        map.set(fb.configFilePath.replace(/^\/+/, ''), fb.configFileContent);
      }
    } else if (prop.action === 'delete') {
      if (clean) map.delete(clean);
    } else if (prop.action === 'rename') {
      const nextClean = (prop.newPath || prop.proposedContent || '').replace(/^\/+/, '').replace(/\/+$/, '');
      if (clean && nextClean) {
        if (map.has(clean)) {
          const val = map.get(clean)!;
          map.delete(clean);
          map.set(nextClean, val);
        } else {
          for (const k of Array.from(map.keys())) {
            if (k === clean || k.startsWith(`${clean}/`)) {
              const suffix = k.slice(clean.length);
              const val = map.get(k)!;
              map.delete(k);
              map.set(`${nextClean}${suffix}`, val);
            }
          }
        }
      }
    } else if (prop.action === 'delete_bulk') {
      if (prop.deleteScope === 'all') {
        map.clear();
      } else if (clean) {
        for (const k of Array.from(map.keys())) {
          if (k === clean || k.startsWith(`${clean}/`)) {
            map.delete(k);
          }
        }
      }
    }
  }
  return map;
}

export async function verifyVirtualWorkspaceProject(params: {
  baseFiles: VirtualFileInput[];
  proposals: StagedChangeInput[];
  folders: string[];
  workspaceName: string;
  verifyCommand?: string;
  sandboxSessionId?: string;
}): Promise<ProjectVerifyResult> {
  const merged = applyStagedChangesToVirtualMap(params.baseFiles, params.proposals);
  const errors: string[] = [];
  const warnings: string[] = [];
  let checkedFiles = 0;

  let esbuildMod: typeof import('esbuild') | null = null;
  try {
    esbuildMod = await import('esbuild');
  } catch {
    esbuildMod = null;
  }

  const structure = inspectProjectStructure(merged, params.folders);
  const detectedStacks = structure.stacks;

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-verify-'));
  try {
    const pyFiles: string[] = [];
    const cFiles: string[] = [];
    const cppFiles: string[] = [];
    const javaFiles: string[] = [];

    for (const [relPath, content] of merged.entries()) {
      checkedFiles++;
      const checkedPath = validateWorkspaceRelativePath(relPath);
      if (!checkedPath.ok) {
        errors.push(`Unsafe workspace file path "${relPath}": ${checkedPath.error}`);
        continue;
      }
      const safeRelPath = checkedPath.path;
      const lower = safeRelPath.toLowerCase();

      if (!content.trim() && !lower.endsWith('.gitkeep') && !lower.endsWith('__init__.py')) {
        warnings.push(`${safeRelPath}: file is empty`);
      }

      if (lower.endsWith('.json')) {
        try {
          JSON.parse(content);
        } catch (err) {
          errors.push(`${safeRelPath}: Invalid JSON — ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (
        lower.endsWith('.ts') ||
        lower.endsWith('.tsx') ||
        lower.endsWith('.js') ||
        lower.endsWith('.jsx') ||
        lower.endsWith('.mjs')
      ) {
        if (esbuildMod) {
          const loader = lower.endsWith('.tsx')
            ? 'tsx'
            : lower.endsWith('.ts')
              ? 'ts'
              : lower.endsWith('.jsx')
                ? 'jsx'
                : 'js';
          try {
            await esbuildMod.transform(content, { loader, sourcefile: safeRelPath });
          } catch (err) {
            errors.push(`${safeRelPath}: Syntax error — ${err instanceof Error ? err.message : String(err)}`);
          }
        } else if (lower.endsWith('.js') || lower.endsWith('.mjs')) {
          const dest = resolveConfinedWorkspacePath(tempDir, path.basename(safeRelPath));
          await fs.writeFile(dest, content, 'utf8');
          const nodeResolved = await resolveExecutable('node');
          if (nodeResolved) {
            try {
              const nodeSpec = await buildSafeSpawnCommand(nodeResolved, ['--check', dest]);
              await execFileAsync(nodeSpec.command, nodeSpec.args, {
                timeout: 5000,
                windowsHide: true,
                env: buildSanitizedChildEnv(tempDir),
              });
            } catch (err) {
              const msg = (err as { stderr?: string; message?: string }).stderr || String(err);
              errors.push(`${safeRelPath}: Syntax error — ${msg.trim()}`);
            }
          }
        }
      } else if (lower.endsWith('.py')) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, content, 'utf8');
        pyFiles.push(dest);
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const htmlDir = path.posix.dirname(safeRelPath);
        const assetAttrRegex = /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=["']([^"']+)["']/gi;
        let assetMatch: RegExpExecArray | null;
        while ((assetMatch = assetAttrRegex.exec(content)) !== null) {
          const ref = assetMatch[1].trim();
          if (
            !ref ||
            ref.startsWith('http://') ||
            ref.startsWith('https://') ||
            ref.startsWith('//') ||
            ref.startsWith('data:') ||
            ref.startsWith('#') ||
            ref.startsWith('/api/')
          ) {
            continue;
          }
          const cleanRef = ref.split('?')[0].split('#')[0];
          const resolved = cleanRef.startsWith('/')
            ? cleanRef.replace(/^\/+/, '')
            : path.posix.normalize(htmlDir === '.' ? cleanRef : path.posix.join(htmlDir, cleanRef));
          if (!merged.has(resolved)) {
            errors.push(`${safeRelPath}: Referenced local asset "${ref}" (resolved to "${resolved}") does not exist in workspace.`);
          }
        }

        if (esbuildMod) {
          const inlineScriptRegex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
          let scriptMatch: RegExpExecArray | null;
          let scriptIdx = 0;
          while ((scriptMatch = inlineScriptRegex.exec(content)) !== null) {
            scriptIdx++;
            const code = scriptMatch[1] ?? '';
            if (!code.trim()) continue;
            try {
              await esbuildMod.transform(code, {
                loader: 'js',
                sourcefile: `${safeRelPath}#script-${scriptIdx}.js`,
              });
            } catch (err) {
              errors.push(
                `${safeRelPath} (inline <script> #${scriptIdx}): Syntax error — ${
                  err instanceof Error ? err.message : String(err)
                }`
              );
            }
          }
        }
      } else if (lower.endsWith('.css')) {
        let depth = 0;
        for (let ci = 0; ci < content.length; ci++) {
          const ch = content[ci];
          if (ch === '{') depth++;
          else if (ch === '}') depth--;
          if (depth < 0) {
            errors.push(`${safeRelPath}: Unmatched closing '}' in CSS stylesheet.`);
            break;
          }
        }
        if (depth > 0) {
          errors.push(`${safeRelPath}: Unclosed '{' block in CSS stylesheet.`);
        }
      } else if (lower.endsWith('.c')) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, content, 'utf8');
        cFiles.push(dest);
      } else if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx')) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, content, 'utf8');
        cppFiles.push(dest);
      } else if (lower.endsWith('.java')) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs.mkdir(path.dirname(dest), { recursive: true });
        await fs.writeFile(dest, content, 'utf8');
        javaFiles.push(dest);
      }
    }

    if (pyFiles.length > 0) {
      const pyResolved = await resolveExecutable('python3');
      if (pyResolved) {
        for (const pyPath of pyFiles.slice(0, 20)) {
          try {
            const pySpec = await buildSafeSpawnCommand(pyResolved, ['-m', 'py_compile', pyPath]);
            await execFileAsync(pySpec.command, pySpec.args, {
              timeout: 5000,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir),
            });
          } catch (err) {
            const msg = (err as { stderr?: string; message?: string }).stderr || String(err);
            errors.push(`Python compile error: ${msg.trim()}`);
          }
        }
      }
    }

    if (cFiles.length > 0) {
      const gccResolved = await resolveExecutable('gcc');
      if (gccResolved) {
        for (const cPath of cFiles.slice(0, 12)) {
          try {
            const spec = await buildSafeSpawnCommand(gccResolved, ['-fsyntax-only', cPath]);
            await execFileAsync(spec.command, spec.args, {
              timeout: 8000,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir),
            });
          } catch (err) {
            const msg = (err as { stderr?: string; message?: string }).stderr || String(err);
            errors.push(`C syntax check error: ${msg.trim()}`);
          }
        }
      }
    }

    if (cppFiles.length > 0) {
      const gppResolved = await resolveExecutable('g++');
      if (gppResolved) {
        for (const cppPath of cppFiles.slice(0, 12)) {
          try {
            const spec = await buildSafeSpawnCommand(gppResolved, ['-fsyntax-only', cppPath]);
            await execFileAsync(spec.command, spec.args, {
              timeout: 8000,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir),
            });
          } catch (err) {
            const msg = (err as { stderr?: string; message?: string }).stderr || String(err);
            errors.push(`C++ syntax check error: ${msg.trim()}`);
          }
        }
      }
    }

    if (javaFiles.length > 0) {
      const javacResolved = await resolveExecutable('javac');
      if (javacResolved) {
        try {
          const outDir = path.join(tempDir, '.javac-out');
          await fs.mkdir(outDir, { recursive: true });
          const spec = await buildSafeSpawnCommand(javacResolved, ['-d', outDir, ...javaFiles.slice(0, 15)]);
          await execFileAsync(spec.command, spec.args, {
            timeout: 12000,
            windowsHide: true,
            env: buildSanitizedChildEnv(tempDir),
          });
        } catch (err) {
          const msg = (err as { stderr?: string; message?: string }).stderr || String(err);
          errors.push(`Java compile error: ${msg.trim()}`);
        }
      }
    }

    let commandOutput: string | undefined;
    let commandExitCode: number | undefined;
    if (params.verifyCommand && params.verifyCommand.trim()) {
      const filesForRunner = Array.from(merged.entries()).map(([p, content]) => ({ path: p, content }));
      const folderSet = new Set(params.folders);
      for (const prop of params.proposals) {
        if (prop.action === 'create_folder' && !prop.isWorkspaceRoot && prop.path) {
          folderSet.add(prop.path.replace(/^\/+|\/+$/g, ''));
        }
      }
      for (const p of merged.keys()) {
        const segs = p.split('/');
        for (let i = 1; i < segs.length; i++) {
          folderSet.add(segs.slice(0, i).join('/'));
        }
      }
      try {
        const execRes = await runWorkspaceCommand({
          sessionId: params.sandboxSessionId || `verify-${Date.now()}`,
          workspaceName: params.workspaceName || 'workspace',
          command: params.verifyCommand.trim(),
          cwd: '',
          files: filesForRunner,
          folders: Array.from(folderSet),
        });
        commandExitCode = execRes.exitCode;
        commandOutput = [execRes.stdout, execRes.stderr].filter(Boolean).join('\n').trim();
        if (execRes.exitCode !== 0) {
          errors.push(
            `Verification command "${params.verifyCommand}" exited with code ${execRes.exitCode}: ${commandOutput}`
          );
        }
      } catch (err) {
        commandExitCode = 1;
        commandOutput = err instanceof Error ? err.message : String(err);
        errors.push(`Verification command error: ${commandOutput}`);
      }
    }

    return {
      passed: errors.length === 0,
      checkedFiles,
      errors,
      warnings,
      detectedStacks,
      commandOutput,
      commandExitCode,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
