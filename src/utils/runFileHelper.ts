import type { LanguageId } from '../types/ide';

export interface RunPreset {
  id: string;
  label: string;
  command: string;
}

export interface FileRunConfig {
  supported: boolean;
  shortLabel: string;
  defaultCommand: string;
  presets: RunPreset[];
}

function getSafeStem(filePath: string): string {
  const base = filePath.split('/').pop() || 'program';
  const dotIdx = base.lastIndexOf('.');
  const rawStem = dotIdx > 0 ? base.slice(0, dotIdx) : base;
  const cleaned = rawStem.replace(/[^A-Za-z0-9._-]+/g, '_');
  return cleaned || 'program';
}

function getJavaMainClass(filePath: string): string {
  const stem = getSafeStem(filePath);
  return /^[A-Za-z_][A-Za-z0-9_$]*$/.test(stem) ? stem : 'Main';
}

export function getRunConfigForFile(
  filePath: string | null | undefined,
  language?: LanguageId | string
): FileRunConfig {
  if (!filePath) {
    return { supported: false, shortLabel: 'Run', defaultCommand: '', presets: [] };
  }

  const lower = filePath.toLowerCase();

  if (language === 'python' || lower.endsWith('.py') || lower.endsWith('.pyw')) {
    const defaultCommand = `python "${filePath}"`;
    return {
      supported: true,
      shortLabel: 'Run',
      defaultCommand,
      presets: [
        { id: 'py', label: 'Run with python', command: `python "${filePath}"` },
        { id: 'py3', label: 'Run with python3', command: `python3 "${filePath}"` },
        { id: 'pytest', label: 'Run pytest', command: `python -m pytest "${filePath}"` },
        { id: 'unittest', label: 'Run unittest', command: `python -m unittest "${filePath}"` },
      ],
    };
  }

  if (
    language === 'javascript' ||
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs')
  ) {
    const defaultCommand = `node "${filePath}"`;
    return {
      supported: true,
      shortLabel: 'Run',
      defaultCommand,
      presets: [
        { id: 'node', label: 'Run with node', command: defaultCommand },
        { id: 'node-test', label: 'Run node --test', command: `node --test "${filePath}"` },
      ],
    };
  }

  if (language === 'typescript' || lower.endsWith('.ts') || lower.endsWith('.mts')) {
    const defaultCommand = `node "${filePath}"`;
    return {
      supported: true,
      shortLabel: 'Run',
      defaultCommand,
      presets: [
        { id: 'node-ts', label: 'Run with node (TS strip-types)', command: defaultCommand },
        { id: 'tsx', label: 'Run with tsx', command: `tsx "${filePath}"` },
        { id: 'node-test', label: 'Run node --test', command: `node --test "${filePath}"` },
      ],
    };
  }

  if (
    language === 'cpp' ||
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.c')
  ) {
    const stem = getSafeStem(filePath);
    const outBin = `.hce-bin/${stem}`;
    const isC = lower.endsWith('.c');
    const compiler = isC ? 'gcc' : 'g++';
    const defaultCommand = `${compiler} "${filePath}" -o "${outBin}" && "${outBin}"`;
    return {
      supported: true,
      shortLabel: 'Run',
      defaultCommand,
      presets: [
        {
          id: isC ? 'gcc' : 'g++',
          label: `Compile & run (${compiler})`,
          command: defaultCommand,
        },
        {
          id: isC ? 'clang' : 'clang++',
          label: `Compile & run (${isC ? 'clang' : 'clang++'})`,
          command: `${isC ? 'clang' : 'clang++'} "${filePath}" -o "${outBin}" && "${outBin}"`,
        },
      ],
    };
  }

  if (language === 'java' || lower.endsWith('.java')) {
    const mainClass = getJavaMainClass(filePath);
    const defaultCommand = `javac -d .hce-bin/java "${filePath}" && java -cp .hce-bin/java ${mainClass}`;
    return {
      supported: true,
      shortLabel: 'Run',
      defaultCommand,
      presets: [
        {
          id: 'java',
          label: `Compile & run (${mainClass})`,
          command: defaultCommand,
        },
      ],
    };
  }

  return { supported: false, shortLabel: 'Run', defaultCommand: '', presets: [] };
}

export function resolveRunCommand(
  filePath: string,
  language?: LanguageId | string,
  customCommand?: string
): string {
  const customTrimmed = typeof customCommand === 'string' ? customCommand.trim() : '';
  if (customTrimmed) {
    return customTrimmed;
  }
  return getRunConfigForFile(filePath, language).defaultCommand;
}
