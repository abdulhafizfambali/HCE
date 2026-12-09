import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import JSZip from 'jszip';
import { parseCompilerDiagnostics, type CompilerDiagnosticItem } from './compilerDiagnostics.ts';
import { buildSanitizedChildEnv, validateWorkspaceRelativePath } from './security.ts';
import { resolveConfinedWorkspacePath } from './terminalRunner.ts';
import { buildSafeSpawnCommand, commandExistsOnHost, resolveExecutable } from './toolchain.ts';

const execFileAsync = promisify(execFile);

export type DeliverableTarget =
  | 'android-apk'
  | 'windows-exe'
  | 'desktop-python'
  | 'macos-dmg'
  | 'linux-appimage'
  | 'source-zip';

export interface BuildDeliverableMeta {
  id: string;
  buildId: string;
  platform: DeliverableTarget;
  filename: string;
  url: string;
  sizeBytes: number;
  compiledBinary: boolean;
  summary: string;
  instructions: string;
}

export interface BuildPackageResult {
  ok: boolean;
  deliverable?: BuildDeliverableMeta;
  errors: string[];
  diagnostics: CompilerDiagnosticItem[];
  commandOutput?: string;
}

export const BUILDS_ROOT = path.join(os.tmpdir(), 'hce-builds');

function sanitizeSlug(raw: string, fallback = 'hce-app'): string {
  const cleaned = (raw || fallback)
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

function validateAndNormalizePackageId(
  raw: string | undefined,
  appSlug: string
): { ok: true; packageId: string } | { ok: false; error: string } {
  if (raw !== undefined && raw.trim() !== '') {
    const trimmed = raw.trim();
    if (/[\0\r\n"'`$\\/\s]/.test(trimmed) || trimmed.length > 128) {
      return { ok: false, error: 'Invalid package_id parameter: contains disallowed characters.' };
    }
    const lowered = trimmed.toLowerCase();
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(lowered)) {
      return {
        ok: false,
        error: `Invalid package_id "${trimmed}". Expected reverse-domain format like "com.example.myapp".`,
      };
    }
    return { ok: true, packageId: lowered };
  }
  const safeTail = appSlug.toLowerCase().replace(/[^a-z0-9]/g, '') || 'app';
  return { ok: true, packageId: `com.hce.${safeTail}` };
}

export function resolveSafeBuildArtifactPath(buildId: string, filename: string): string | null {
  if (!/^[a-f0-9]{16,32}$/.test(buildId)) return null;
  const baseName = path.basename(filename);
  if (baseName !== filename || !/^[A-Za-z0-9._-]+$/.test(baseName)) return null;

  const baseDir = path.resolve(BUILDS_ROOT);
  const buildDir = path.resolve(baseDir, buildId);
  if (!buildDir.startsWith(baseDir + path.sep)) return null;

  const resolvedFile = path.resolve(buildDir, baseName);
  if (!resolvedFile.startsWith(buildDir + path.sep)) return null;
  return resolvedFile;
}

// Cross-platform command discovery imported from ./toolchain.ts

function sanitizeAppDisplayName(raw: string | undefined): string {
  const cleaned = (raw || 'HCE App')
    .replace(/[\0\r\n"'`$\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'HCE App';
}

async function validatePythonFiles(
  fileMap: Map<string, string>,
  tempDir: string
): Promise<{ errors: string[]; diagnostics: CompilerDiagnosticItem[] }> {
  const errors: string[] = [];
  const diagnostics: CompilerDiagnosticItem[] = [];
  const pyEntries = Array.from(fileMap.entries()).filter(([p]) =>
    p.toLowerCase().endsWith('.py')
  );
  if (pyEntries.length === 0) return { errors, diagnostics };

  const pyCheckRoot = path.join(tempDir, 'pycheck');
  await fs.mkdir(pyCheckRoot, { recursive: true });

  const pyResolved = await resolveExecutable('python3');
  if (!pyResolved) {
    return { errors, diagnostics };
  }

  for (const [relPath, content] of pyEntries.slice(0, 30)) {
    const dest = resolveConfinedWorkspacePath(pyCheckRoot, relPath);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, content, 'utf8');
    try {
      const spec = await buildSafeSpawnCommand(pyResolved, ['-m', 'py_compile', dest]);
      await execFileAsync(spec.command, spec.args, {
        timeout: 5000,
        windowsHide: true,
        env: buildSanitizedChildEnv(pyCheckRoot),
      });
    } catch (err) {
      const stderr = (err as { stderr?: string; message?: string }).stderr || String(err);
      const normalized = stderr.replace(pyCheckRoot + path.sep, '');
      errors.push(`${relPath}: ${normalized.trim()}`);
      diagnostics.push(...parseCompilerDiagnostics(normalized));
    }
  }
  return { errors, diagnostics };
}

function generateAndroidScaffoldIfMissing(params: {
  fileMap: Map<string, string>;
  appName: string;
  packageId: string;
}): Map<string, string> {
  const out = new Map(params.fileMap);
  const pkgPath = params.packageId.replace(/\./g, '/');
  const hasGradle = Array.from(out.keys()).some(
    (k) => k === 'build.gradle.kts' || k === 'app/build.gradle.kts' || k === 'app/build.gradle'
  );
  const htmlEntry = out.has('index.html')
    ? 'index.html'
    : out.has('public/index.html')
      ? 'public/index.html'
      : '';

  if (!hasGradle) {
    out.set(
      'settings.gradle.kts',
      `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "${params.appName}"
include(":app")
`
    );

    out.set(
      'build.gradle.kts',
      `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
`
    );

    out.set(
      'app/build.gradle.kts',
      `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "${params.packageId}"
    compileSdk = 35

    defaultConfig {
        applicationId = "${params.packageId}"
        minSdk = 24
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    buildFeatures {
        compose = true
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation(platform("androidx.compose:compose-bom:2024.11.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
    testImplementation("junit:junit:4.13.2")
}
`
    );

    out.set(
      'app/src/main/AndroidManifest.xml',
      `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />
    <application
        android:allowBackup="true"
        android:label="${params.appName}"
        android:supportsRtl="true"
        android:theme="@android:style/Theme.Material.Light.NoActionBar">
        <activity
            android:name=".MainActivity"
            android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`
    );

    // Copy web assets into app/src/main/assets/www if wrapping a web project
    if (htmlEntry) {
      for (const [k, v] of params.fileMap.entries()) {
        if (!k.startsWith('app/') && !k.startsWith('gradle/')) {
          out.set(`app/src/main/assets/www/${k.replace(/^public\//, '')}`, v);
        }
      }
      out.set(
        `app/src/main/java/${pkgPath}/MainActivity.kt`,
        `package ${params.packageId}

import android.annotation.SuppressLint
import android.os.Bundle
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            WebWrapperScreen()
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun WebWrapperScreen() {
    AndroidView(
        modifier = Modifier.fillMaxSize(),
        factory = { context ->
            WebView(context).apply {
                webViewClient = WebViewClient()
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                loadUrl("file:///android_asset/www/index.html")
            }
        }
    )
}
`
      );
    } else {
      out.set(
        `app/src/main/java/${pkgPath}/MainActivity.kt`,
        `package ${params.packageId}

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                Surface(modifier = Modifier.fillMaxSize()) {
                    Column(
                        modifier = Modifier.fillMaxSize().padding(24.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally
                    ) {
                        Text(text = "${params.appName}", style = MaterialTheme.typography.headlineMedium)
                    }
                }
            }
        }
    }
}
`
      );
    }
  }

  if (!out.has('.github/workflows/build-apk.yml')) {
    out.set(
      '.github/workflows/build-apk.yml',
      `name: Build Android APK
on: [push, workflow_dispatch]
jobs:
  android:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: 17
      - uses: gradle/actions/setup-gradle@v4
      - run: gradle assembleDebug
      - uses: actions/upload-artifact@v4
        with:
          name: app-debug-apk
          path: app/build/outputs/apk/debug/*.apk
`
    );
  }

  return out;
}

function generateDesktopPackagingFiles(params: {
  fileMap: Map<string, string>;
  appName: string;
  appSlug: string;
  entryPath?: string;
  isPythonProject: boolean;
}): { bundleMap: Map<string, string>; entrypoint: string; isPython: boolean } {
  const out = new Map(params.fileMap);
  const pyFiles = Array.from(out.keys()).filter((p) => p.toLowerCase().endsWith('.py'));
  const defaultPyEntry =
    params.entryPath && params.entryPath.endsWith('.py') && out.has(params.entryPath)
      ? params.entryPath
      : pyFiles.find((p) => /(?:^|\/)(main|app|run|gui|desktop)\.py$/i.test(p)) || pyFiles[0] || 'main.py';

  if (params.isPythonProject) {
    if (!out.has('requirements.txt')) {
      const combinedPy = pyFiles.map((f) => out.get(f) ?? '').join('\n');
      const reqs = ['pyinstaller>=6.10.0'];
      if (/PySide6/i.test(combinedPy)) reqs.push('PySide6>=6.8.0');
      if (/customtkinter/i.test(combinedPy)) reqs.push('customtkinter>=5.2.2');
      if (/webview/i.test(combinedPy)) reqs.push('pywebview>=5.3.0');
      out.set('requirements.txt', reqs.join('\n') + '\n');
    }

    out.set(
      `${params.appSlug}.spec`,
      `# -*- mode: python ; coding: utf-8 -*-
a = Analysis(
    ['${defaultPyEntry}'],
    pathex=[],
    binaries=[],
    datas=[],
    hiddenimports=[],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='${params.appSlug}',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=True,
    name='${params.appSlug}',
)
`
    );

    out.set(
      'installer/windows-setup.iss',
      `[Setup]
AppName=${params.appName}
AppVersion=1.0.0
DefaultDirName={autopf}\\${params.appName}
DefaultGroupName=${params.appName}
OutputBaseFilename=${params.appSlug}-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Tasks]
Name: "desktopicon"; Description: "Create a Desktop shortcut"; GroupDescription: "Additional icons:"

[Files]
Source: "..\\dist\\${params.appSlug}\\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\\${params.appName}"; Filename: "{app}\\${params.appSlug}.exe"
Name: "{autodesktop}\\${params.appName}"; Filename: "{app}\\${params.appSlug}.exe"; Tasks: desktopicon
`
    );

    out.set(
      'build_windows_installer.bat',
      `@echo off
setlocal
echo Installing Python dependencies...
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
echo Building Windows standalone executable with PyInstaller...
pyinstaller --noconfirm --clean ${params.appSlug}.spec
if exist "%ProgramFiles(x86)%\\Inno Setup 6\\ISCC.exe" (
  echo Compiling Windows Installer (.exe) with Inno Setup...
  "%ProgramFiles(x86)%\\Inno Setup 6\\ISCC.exe" installer\\windows-setup.iss
) else (
  echo Standalone app built at dist\\${params.appSlug}\\${params.appSlug}.exe
  echo Install Inno Setup 6 and run ISCC.exe installer\\windows-setup.iss for Setup wizard.
)
`
    );

    out.set(
      'build_macos_dmg.sh',
      `#!/usr/bin/env bash
set -euo pipefail
python3 -m pip install -r requirements.txt
pyinstaller --noconfirm --windowed --name "${params.appSlug}" "${defaultPyEntry}"
hdiutil create -volname "${params.appName}" -srcfolder "dist/${params.appSlug}.app" -ov -format UDZO "dist/${params.appSlug}.dmg"
`
    );

    out.set(
      'build_linux_appimage.sh',
      `#!/usr/bin/env bash
set -euo pipefail
python3 -m pip install -r requirements.txt
pyinstaller --noconfirm --onefile --windowed --name "${params.appSlug}" "${defaultPyEntry}"
echo "Built standalone binary at dist/${params.appSlug}"
`
    );

    out.set(
      '.github/workflows/build-desktop-installers.yml',
      `name: Build Desktop Installers
on: [push, workflow_dispatch]
jobs:
  build-windows:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with:
          python-version: '3.12'
      - run: pip install -r requirements.txt
      - run: pyinstaller --noconfirm --clean ${params.appSlug}.spec
      - uses: actions/upload-artifact@v4
        with:
          name: ${params.appSlug}-windows-dist
          path: dist/${params.appSlug}/
`
    );

    return { bundleMap: out, entrypoint: defaultPyEntry, isPython: true };
  }

  // Web / Node / Electron desktop wrapper
  const webHtml = out.has('index.html')
    ? 'index.html'
    : out.has('public/index.html')
      ? 'public/index.html'
      : 'index.html';

  if (!out.has('electron/main.cjs')) {
    out.set(
      'electron/main.cjs',
      `const { app, BrowserWindow } = require('electron');
const path = require('node:path');

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: ${JSON.stringify(params.appName)},
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', ${JSON.stringify(webHtml)}));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
`
    );
  }

  if (!out.has('electron-builder.yml')) {
    out.set(
      'electron-builder.yml',
      `appId: com.hce.${params.appSlug.toLowerCase().replace(/[^a-z0-9]/g, '')}
productName: ${params.appName}
directories:
  output: dist-installers
files:
  - "**/*"
  - "!dist-installers/**"
win:
  target:
    - nsis
nsis:
  oneClick: false
  allowToChangeInstallationDirectory: true
  createDesktopShortcut: true
  createStartMenuShortcut: true
mac:
  target:
    - dmg
linux:
  target:
    - AppImage
`
    );
  }

  if (!out.has('package.json')) {
    out.set(
      'package.json',
      JSON.stringify(
        {
          name: params.appSlug.toLowerCase(),
          version: '1.0.0',
          description: `${params.appName} Desktop Application`,
          main: 'electron/main.cjs',
          scripts: {
            start: 'electron .',
            'dist:win': 'electron-builder --win nsis',
            'dist:mac': 'electron-builder --mac dmg',
            'dist:linux': 'electron-builder --linux AppImage',
          },
          devDependencies: {
            electron: '^33.2.0',
            'electron-builder': '^25.1.8',
          },
        },
        null,
        2
      ) + '\n'
    );
  }

  out.set(
    '.github/workflows/build-desktop-installers.yml',
    `name: Build Desktop Installers
on: [push, workflow_dispatch]
jobs:
  windows-exe:
    runs-on: windows-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm install
      - run: npx electron-builder --win nsis
      - uses: actions/upload-artifact@v4
        with:
          name: windows-installer
          path: dist-installers/*.exe
`
  );

  return { bundleMap: out, entrypoint: webHtml, isPython: false };
}

export async function buildDeliverablePackage(params: {
  filesMap: Map<string, string>;
  target: DeliverableTarget;
  appName?: string;
  packageId?: string;
  entryPath?: string;
}): Promise<BuildPackageResult> {
  const validatedFilesMap = new Map<string, string>();
  for (const [rawPath, content] of params.filesMap.entries()) {
    const checked = validateWorkspaceRelativePath(rawPath);
    if (!checked.ok) {
      return {
        ok: false,
        errors: [`Invalid file path in build package: ${checked.error}`],
        diagnostics: [],
      };
    }
    validatedFilesMap.set(checked.path, content);
  }

  let safeEntryPath: string | undefined;
  if (params.entryPath && params.entryPath.trim()) {
    const checkedEntry = validateWorkspaceRelativePath(params.entryPath);
    if (!checkedEntry.ok || /['"`$\\]/.test(checkedEntry.path)) {
      return {
        ok: false,
        errors: [`Invalid entryPath parameter: ${!checkedEntry.ok ? checkedEntry.error : 'disallowed characters'}`],
        diagnostics: [],
      };
    }
    safeEntryPath = checkedEntry.path;
  }

  const validTargets: DeliverableTarget[] = [
    'android-apk',
    'windows-exe',
    'desktop-python',
    'macos-dmg',
    'linux-appimage',
    'source-zip',
  ];
  if (!validTargets.includes(params.target)) {
    return {
      ok: false,
      errors: [`Unsupported build target: ${String(params.target)}`],
      diagnostics: [],
    };
  }

  const appName = sanitizeAppDisplayName(params.appName);
  const appSlug = sanitizeSlug(appName, 'hce-app');
  const pkgValidation = validateAndNormalizePackageId(params.packageId, appSlug);
  if (!pkgValidation.ok) {
    return {
      ok: false,
      errors: [pkgValidation.error],
      diagnostics: [],
    };
  }

  const buildId = crypto.randomBytes(10).toString('hex');
  const buildDir = path.join(BUILDS_ROOT, buildId);
  await fs.mkdir(buildDir, { recursive: true });

  const workTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hce-compile-'));
  try {
    // 1. Validate Python files if present
    const pyCheck = await validatePythonFiles(validatedFilesMap, workTmp);
    if (pyCheck.errors.length > 0) {
      return {
        ok: false,
        errors: pyCheck.errors,
        diagnostics: pyCheck.diagnostics,
        commandOutput: pyCheck.errors.join('\n'),
      };
    }

    // 2. Validate JSON files
    const jsonErrors: string[] = [];
    for (const [relPath, content] of validatedFilesMap.entries()) {
      if (relPath.toLowerCase().endsWith('.json')) {
        try {
          JSON.parse(content);
        } catch (err) {
          jsonErrors.push(`${relPath}: Invalid JSON — ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (jsonErrors.length > 0) {
      return {
        ok: false,
        errors: jsonErrors,
        diagnostics: parseCompilerDiagnostics(jsonErrors.join('\n')),
        commandOutput: jsonErrors.join('\n'),
      };
    }

    // 3. Build target-specific layout & check native host compiler availability
    let bundleMap: Map<string, string>;
    let filename = `${appSlug}-bundle.zip`;
    let compiledBinary = false;
    let instructions = '';
    let summary = '';

    if (params.target === 'android-apk') {
      const packageId = pkgValidation.packageId;
      bundleMap = generateAndroidScaffoldIfMissing({
        fileMap: validatedFilesMap,
        appName,
        packageId,
      });

      const gradleResolved =
        process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT
          ? await resolveExecutable('gradle')
          : null;
      const hasGradle = Boolean(gradleResolved) && (await commandExistsOnHost('gradle'));
      if (hasGradle && gradleResolved) {
        for (const [rel, content] of bundleMap.entries()) {
          const dest = resolveConfinedWorkspacePath(workTmp, rel);
          await fs.mkdir(path.dirname(dest), { recursive: true });
          await fs.writeFile(dest, content, 'utf8');
        }
        try {
          const androidExtraEnv: Record<string, string> = {};
          if (process.env.ANDROID_HOME) androidExtraEnv.ANDROID_HOME = process.env.ANDROID_HOME;
          if (process.env.ANDROID_SDK_ROOT) androidExtraEnv.ANDROID_SDK_ROOT = process.env.ANDROID_SDK_ROOT;
          if (process.env.JAVA_HOME) androidExtraEnv.JAVA_HOME = process.env.JAVA_HOME;
          const gradleSpec = await buildSafeSpawnCommand(gradleResolved, [
            'assembleDebug',
            '--no-daemon',
          ]);
          await execFileAsync(gradleSpec.command, gradleSpec.args, {
            cwd: workTmp,
            timeout: 120000,
            windowsHide: true,
            windowsVerbatimArguments: gradleSpec.windowsVerbatimArguments,
            env: buildSanitizedChildEnv(workTmp, androidExtraEnv),
          });
          const apkCandidate = path.join(workTmp, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
          const apkBytes = await fs.readFile(apkCandidate);
          filename = `${appSlug}-debug.apk`;
          const outFile = path.join(buildDir, filename);
          await fs.writeFile(outFile, apkBytes);
          compiledBinary = true;
          summary = `Compiled native Android debug APK (${filename}) via Gradle.`;
          instructions = 'Transfer app-debug.apk to an Android device (enable Install unknown apps) or drag onto an Android Emulator.';
          return {
            ok: true,
            errors: [],
            diagnostics: [],
            deliverable: {
              id: `deliv-${buildId}`,
              buildId,
              platform: params.target,
              filename,
              url: `/api/builds/${buildId}/download/${filename}`,
              sizeBytes: apkBytes.byteLength,
              compiledBinary,
              summary,
              instructions,
            },
          };
        } catch (err) {
          const execErr = err as { stdout?: string; stderr?: string; message?: string };
          const log = [execErr.stdout, execErr.stderr, execErr.message].filter(Boolean).join('\n');
          return {
            ok: false,
            errors: [log || 'Gradle assembleDebug failed.'],
            diagnostics: parseCompilerDiagnostics(log),
            commandOutput: log,
          };
        }
      }

      filename = `${appSlug}-Android-APK-Kit.zip`;
      summary = 'Packaged complete Gradle Kotlin DSL Android Studio & GitHub Actions APK build kit (native Android SDK/Gradle is not installed in this Linux cloud container).';
      instructions =
        'Extract the ZIP, open in Android Studio or run `gradle assembleDebug` locally, OR push to GitHub to trigger `.github/workflows/build-apk.yml` and download your compiled `.apk` artifact.';
    } else if (
      params.target === 'windows-exe' ||
      params.target === 'desktop-python' ||
      params.target === 'macos-dmg' ||
      params.target === 'linux-appimage'
    ) {
      const pyCount = Array.from(validatedFilesMap.keys()).filter((k) => k.endsWith('.py')).length;
      const webCount = Array.from(validatedFilesMap.keys()).filter((k) => /\.(html|tsx|jsx|ts|js)$/i.test(k)).length;
      const isPythonProject = params.target === 'desktop-python' || (pyCount > 0 && pyCount >= webCount) || (pyCount > 0 && !validatedFilesMap.has('package.json'));

      const prepared = generateDesktopPackagingFiles({
        fileMap: validatedFilesMap,
        appName,
        appSlug,
        entryPath: safeEntryPath,
        isPythonProject,
      });
      bundleMap = prepared.bundleMap;

      if (prepared.isPython) {
        filename =
          params.target === 'macos-dmg'
            ? `${appSlug}-macOS-Python-Installer-Kit.zip`
            : params.target === 'linux-appimage'
              ? `${appSlug}-Linux-Python-Installer-Kit.zip`
              : `${appSlug}-Windows-Python-Installer-Kit.zip`;
        summary = `Validated Python modules (${pyCount} file(s)) with py_compile and packaged PyInstaller (.spec) + Inno Setup (.iss) + GitHub Actions Desktop Installer Kit.`;
        instructions =
          'Extract the ZIP on your computer and double-click `build_windows_installer.bat` (Windows) or run `pyinstaller --noconfirm --clean ' +
          `${appSlug}.spec\` (or push to GitHub for automated artifact builds).`;
      } else {
        filename =
          params.target === 'macos-dmg'
            ? `${appSlug}-macOS-Electron-Kit.zip`
            : params.target === 'linux-appimage'
              ? `${appSlug}-Linux-Electron-Kit.zip`
              : `${appSlug}-Windows-Installer-Kit.zip`;
        summary =
          'Packaged Electron desktop application with NSIS/DMG/AppImage `electron-builder.yml` and automated GitHub Actions installer workflow.';
        instructions =
          'Extract the ZIP, run `npm install && npm run dist:win` on Windows (or `dist:mac` / `dist:linux`), or trigger `.github/workflows/build-desktop-installers.yml` on GitHub.';
      }
    } else {
      bundleMap = new Map(validatedFilesMap);
      filename = `${appSlug}-source.zip`;
      summary = `Packaged ${bundleMap.size} workspace files into ${filename}.`;
      instructions = 'Download and extract the ZIP archive.';
    }

    const zip = new JSZip();
    for (const [relPath, content] of bundleMap.entries()) {
      const checkedEntry = validateWorkspaceRelativePath(relPath);
      if (!checkedEntry.ok) {
        return {
          ok: false,
          errors: [`Unsafe generated archive entry path: ${checkedEntry.error}`],
          diagnostics: [],
        };
      }
      zip.file(checkedEntry.path, content);
    }
    const zipBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    const outFile = path.join(buildDir, filename);
    await fs.writeFile(outFile, zipBytes);

    return {
      ok: true,
      errors: [],
      diagnostics: [],
      deliverable: {
        id: `deliv-${buildId}`,
        buildId,
        platform: params.target,
        filename,
        url: `/api/builds/${buildId}/download/${filename}`,
        sizeBytes: zipBytes.byteLength,
        compiledBinary,
        summary,
        instructions,
      },
    };
  } finally {
    await fs.rm(workTmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function buildHcePythonDesktopInstallerKit(appOrigin: string): Promise<BuildDeliverableMeta> {
  const safeOrigin = appOrigin && /^https?:\/\//i.test(appOrigin) ? appOrigin : 'http://localhost:3000';
  const buildId = crypto.randomBytes(10).toString('hex');
  const buildDir = path.join(BUILDS_ROOT, buildId);
  await fs.mkdir(buildDir, { recursive: true });

  const launcherPy = `#!/usr/bin/env python3
"""Hafiz Code Editor (HCE) — Python Desktop Application Launcher."""
import os
import shutil
import subprocess
import sys
import webbrowser

DEFAULT_URL = os.environ.get("HCE_APP_URL", ${JSON.stringify(safeOrigin)})


def launch_desktop_window(target_url: str) -> None:
    try:
        import webview  # type: ignore

        webview.create_window("Hafiz Code Editor (HCE)", target_url, width=1360, height=860, min_size=(900, 620))
        webview.start()
        return
    except Exception:
        pass

    # Standalone app-mode fallback using Edge / Chrome / Chromium on Windows, macOS, or Linux
    candidates = [
        shutil.which("msedge"),
        shutil.which("google-chrome"),
        shutil.which("chromium"),
        shutil.which("chromium-browser"),
        r"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
        r"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
        r"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    ]
    for browser in candidates:
        if browser and os.path.exists(browser):
            subprocess.Popen([browser, f"--app={target_url}"])
            return

    webbrowser.open(target_url)


if __name__ == "__main__":
    url = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_URL
    launch_desktop_window(url)
`;

  const installShortcutPy = `#!/usr/bin/env python3
"""Installs Hafiz Code Editor (HCE) onto your OS Desktop."""
import os
import platform
import shutil
import stat
import subprocess
import sys
from pathlib import Path

URL = os.environ.get("HCE_APP_URL", ${JSON.stringify(safeOrigin)})
APP_NAME = "Hafiz Code Editor"
BASE_DIR = Path(__file__).resolve().parent
LAUNCHER = BASE_DIR / "hce_desktop.py"
DESKTOP = Path.home() / "Desktop"
DESKTOP.mkdir(parents=True, exist_ok=True)


def install_windows() -> None:
    shortcut_path = DESKTOP / f"{APP_NAME}.lnk"
    pythonw = shutil.which("pythonw") or sys.executable
    ps_script = (
        f'$WshShell = New-Object -comObject WScript.Shell; '
        f'$Shortcut = $WshShell.CreateShortcut("{shortcut_path}"); '
        f'$Shortcut.TargetPath = "{pythonw}"; '
        f'$Shortcut.Arguments = "\\"{LAUNCHER}\\" \\"{URL}\\""; '
        f'$Shortcut.WorkingDirectory = "{BASE_DIR}"; '
        f'$Shortcut.Description = "Hafiz Code Editor (HCE)"; '
        f'$Shortcut.Save()'
    )
    subprocess.run(["powershell", "-NoProfile", "-Command", ps_script], check=True)
    print(f"Installed Windows Desktop shortcut: {shortcut_path}")


def install_linux() -> None:
    desktop_file = DESKTOP / "hafiz-code-editor.desktop"
    desktop_file.write_text(
        f"""[Desktop Entry]
Type=Application
Name={APP_NAME}
Comment=Hafiz Code Editor (HCE)
Exec={sys.executable} "{LAUNCHER}" "{URL}"
Terminal=false
Categories=Development;IDE;
""",
        encoding="utf-8",
    )
    os.chmod(desktop_file, os.stat(desktop_file).st_mode | stat.S_IXUSR)
    print(f"Installed Linux Desktop launcher: {desktop_file}")


def install_macos() -> None:
    cmd_file = DESKTOP / f"{APP_NAME}.command"
    cmd_file.write_text(
        f'#!/usr/bin/env bash\\n"{sys.executable}" "{LAUNCHER}" "{URL}"\\n',
        encoding="utf-8",
    )
    os.chmod(cmd_file, os.stat(cmd_file).st_mode | stat.S_IXUSR)
    print(f"Installed macOS Desktop launcher: {cmd_file}")


if __name__ == "__main__":
    system = platform.system().lower()
    if system == "windows":
        install_windows()
    elif system == "darwin":
        install_macos()
    else:
        install_linux()
`;

  const specFile = `# -*- mode: python ; coding: utf-8 -*-
a = Analysis(
    ['hce_desktop.py'],
    pathex=[],
    binaries=[],
    datas=[],
    hiddenimports=['webview'],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name='HafizCodeEditor',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    console=False,
)
`;

  const batFile = `@echo off
setlocal
echo Installing optional pywebview for native desktop window...
python -m pip install --upgrade pip
python -m pip install -r requirements.txt
echo Installing Desktop shortcut immediately...
python install_desktop_shortcut.py
echo Building standalone HafizCodeEditor.exe with PyInstaller...
pyinstaller --noconfirm --clean HafizCodeEditor.spec
echo Done! Desktop shortcut created and EXE built at dist\\HafizCodeEditor.exe
`;

  const readme = `Hafiz Code Editor (HCE) — Python Desktop Installer Kit
======================================================

Option 1 (Instant Python Desktop Install):
  1. Extract this folder anywhere on your computer.
  2. Run: python install_desktop_shortcut.py
  That places "Hafiz Code Editor" directly onto your Desktop!

Option 2 (Standalone Windows .exe via PyInstaller):
  1. Run: build_windows_exe.bat
  2. PyInstaller compiles dist\\HafizCodeEditor.exe automatically.

Option 3 (Browser Direct Desktop Install):
  In Chrome or Edge, use TitleBar Help -> Install Desktop App (or the address bar Install icon).
`;

  const zip = new JSZip();
  zip.file('hce_desktop.py', launcherPy);
  zip.file('install_desktop_shortcut.py', installShortcutPy);
  zip.file('requirements.txt', 'pywebview>=5.3.2\npyinstaller>=6.10.0\n');
  zip.file('HafizCodeEditor.spec', specFile);
  zip.file('build_windows_exe.bat', batFile);
  zip.file('README.txt', readme);

  const filename = 'HafizCodeEditor-Desktop-Python-Kit.zip';
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  await fs.writeFile(path.join(buildDir, filename), bytes);

  return {
    id: `deliv-${buildId}`,
    buildId,
    platform: 'desktop-python',
    filename,
    url: `/api/builds/${buildId}/download/${filename}`,
    sizeBytes: bytes.byteLength,
    compiledBinary: false,
    summary: 'Generated Hafiz Code Editor (HCE) Python Desktop Launcher, Desktop Shortcut Installer, and PyInstaller .exe build kit.',
    instructions:
      'Extract the ZIP and run `python install_desktop_shortcut.py` to install Hafiz Code Editor onto your Desktop immediately, or run `build_windows_exe.bat` to compile `HafizCodeEditor.exe`.',
  };
}
