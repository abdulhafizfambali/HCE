import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import JSZip from 'jszip';
import { parseCompilerDiagnostics } from './compilerDiagnostics.ts';
import {
  applyContiguousPatch,
  listDirectoryTree,
  readFileLinesWindow,
  searchCodebaseRegex,
} from './workspaceTools.ts';
import {
  buildDeliverablePackage,
  buildHcePythonDesktopInstallerKit,
  resolveSafeBuildArtifactPath,
} from './appBuilder.ts';
import { auditHtmlAccessibilityAndLayout } from './uiSnapshot.ts';

test('parseCompilerDiagnostics extracts Kotlin, TypeScript, esbuild, and Python diagnostics', () => {
  const sample = [
    'e: file:///app/src/main/java/MainActivity.kt:42:15 Unresolved reference: TextField',
    "src/App.tsx(18,7): error TS2304: Cannot find name 'MissingWidget'.",
    '  File "desktop_app.py", line 11, in <module>',
    "SyntaxError: expected ':'",
  ].join('\n');

  const items = parseCompilerDiagnostics(sample);
  assert.equal(items.length, 3);
  assert.equal(items[0].toolchain, 'gradle-kotlin');
  assert.equal(items[0].line_number, 42);
  assert.equal(items[1].error_code, 'TS2304');
  assert.equal(items[2].toolchain, 'python');
  assert.equal(items[2].line_number, 11);
});

test('workspaceTools listDirectoryTree ignores build/.git/node_modules, searches regex, reads window, and patches safely', () => {
  const files = new Map<string, string>([
    ['src/main.py', 'import sys\n\ndef greet():\n    return "hi"\n'],
    ['node_modules/pkg/index.js', 'module.exports = 1;'],
    ['.gradle/cache.bin', 'binary'],
  ]);

  const tree = listDirectoryTree(files, ['src', 'node_modules'], '', 4);
  assert.ok(tree.entries.some((e) => e.path === 'src/main.py'));
  assert.equal(tree.entries.some((e) => e.path.includes('node_modules')), false);
  assert.equal(tree.entries.some((e) => e.path.includes('.gradle')), false);

  const hits = searchCodebaseRegex(files, 'def\\s+greet', 'py');
  assert.equal(hits.matches.length, 1);
  assert.equal(hits.matches[0].line, 3);

  const win = readFileLinesWindow(files, 'src/main.py', 3, 4);
  assert.equal(win.ok, true);
  if (win.ok) {
    assert.match(win.content, /3: def greet\(\):/);
  }

  const patched = applyContiguousPatch(
    files.get('src/main.py')!,
    'def greet():\n    return "hi"',
    'def greet():\n    return "hello world"'
  );
  assert.equal(patched.ok, true);
  if (patched.ok) {
    assert.match(patched.updatedContent, /hello world/);
  }

  const missingPatch = applyContiguousPatch('abc', 'not_there', 'xyz');
  assert.equal(missingPatch.ok, false);
});

test('buildDeliverablePackage builds Python Desktop Installer Kit and validates bad Python syntax', async () => {
  const validFiles = new Map<string, string>([
    [
      'main.py',
      'import tkinter as tk\nroot = tk.Tk()\nroot.title("Desktop Notes")\n',
    ],
  ]);

  const okRes = await buildDeliverablePackage({
    filesMap: validFiles,
    target: 'desktop-python',
    appName: 'Desktop Notes',
  });
  assert.equal(okRes.ok, true);
  assert.ok(okRes.deliverable);
  assert.match(okRes.deliverable!.filename, /\.zip$/);
  const diskPath = resolveSafeBuildArtifactPath(okRes.deliverable!.buildId, okRes.deliverable!.filename);
  assert.ok(diskPath);
  const bytes = await fs.readFile(diskPath!);
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file('main.py'));
  assert.ok(zip.file('installer/windows-setup.iss'));
  assert.ok(zip.file('Desktop-Notes.spec'));
  assert.ok(zip.file('build_windows_installer.bat'));

  const badFiles = new Map<string, string>([
    ['broken.py', 'def oops(:\n  pass\n'],
  ]);
  const badRes = await buildDeliverablePackage({
    filesMap: badFiles,
    target: 'windows-exe',
    appName: 'Broken App',
  });
  assert.equal(badRes.ok, false);
  assert.ok(badRes.errors.length > 0);
});

test('buildDeliverablePackage packages Android APK Gradle kit cleanly and prevents path traversal', async () => {
  const webFiles = new Map<string, string>([
    ['index.html', '<!doctype html><html lang="en"><head><title>Hi</title><meta name="viewport" content="width=device-width"></head><body><h1>Hi</h1></body></html>'],
  ]);
  const res = await buildDeliverablePackage({
    filesMap: webFiles,
    target: 'android-apk',
    appName: 'Campus App',
  });
  assert.equal(res.ok, true);
  assert.ok(res.deliverable);
  const diskPath = resolveSafeBuildArtifactPath(res.deliverable!.buildId, res.deliverable!.filename);
  const bytes = await fs.readFile(diskPath!);
  const zip = await JSZip.loadAsync(bytes);
  assert.ok(zip.file('app/build.gradle.kts'));
  assert.ok(zip.file('app/src/main/AndroidManifest.xml'));
  assert.ok(zip.file('app/src/main/assets/www/index.html'));
  assert.ok(zip.file('.github/workflows/build-apk.yml'));

  assert.equal(resolveSafeBuildArtifactPath('../etc', 'passwd'), null);
  assert.equal(resolveSafeBuildArtifactPath(res.deliverable!.buildId, '../../secret'), null);
});

test('buildHcePythonDesktopInstallerKit creates desktop shortcut + PyInstaller kit and auditHtmlAccessibilityAndLayout inspects HTML', async () => {
  const kit = await buildHcePythonDesktopInstallerKit('https://example.run.app');
  const diskPath = resolveSafeBuildArtifactPath(kit.buildId, kit.filename);
  assert.ok(diskPath);
  const zip = await JSZip.loadAsync(await fs.readFile(diskPath!));
  assert.ok(zip.file('hce_desktop.py'));
  assert.ok(zip.file('install_desktop_shortcut.py'));
  assert.ok(zip.file('HafizCodeEditor.spec'));

  const audit = auditHtmlAccessibilityAndLayout('<html><body><img src="x.png"></body></html>');
  assert.equal(audit.hasTitle, false);
  assert.ok(audit.scriptErrorsRisk.length >= 2);
});
