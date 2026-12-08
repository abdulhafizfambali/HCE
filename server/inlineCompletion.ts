export interface InlineCompletionPromptInput {
  filePath: string;
  language: string;
  prefix: string;
  suffix: string;
  workspaceSummary?: string;
}

export function buildInlineCompletionPrompt({
  filePath,
  language,
  prefix,
  suffix,
  workspaceSummary,
}: InlineCompletionPromptInput): { systemInstruction: string; userPrompt: string } {
  const prefixLines = prefix.split('\n');
  const trimmedPrefix = prefixLines.slice(-120).join('\n').slice(-4500);
  const suffixLines = suffix.split('\n');
  const trimmedSuffix = suffixLines.slice(0, 40).join('\n').slice(0, 1500);

  const systemInstruction = [
    'You are an inline code completion engine inside Hafiz Code Editor (HCE).',
    'Predict ONLY the exact code text that should be inserted at <CURSOR> so it seamlessly connects the prefix and suffix.',
    'Rules:',
    '1. Output ONLY raw code — NEVER wrap output in markdown fences (```), NEVER add explanations, prose, or comments about what you wrote.',
    '2. Do NOT repeat characters already present at the end of the prefix or start of the suffix.',
    '3. Match the exact indentation, quote style, and conventions of the surrounding file.',
    '4. Keep completions concise and natural (usually the remainder of the current line or a short 1–8 line block).',
    '5. If no sensible continuation exists, return an empty string.',
  ].join('\n');

  const userPrompt = [
    `File: ${filePath} (language: ${language})`,
    workspaceSummary ? `Workspace context: ${workspaceSummary}` : '',
    'Complete the code at <CURSOR>:',
    '<<<PREFIX>>>',
    trimmedPrefix,
    '<<<CURSOR>>>',
    '<<<SUFFIX>>>',
    trimmedSuffix,
    '<<<END>>>',
  ]
    .filter(Boolean)
    .join('\n');

  return { systemInstruction, userPrompt };
}

export function cleanInlineCompletionOutput(
  rawText: string,
  prefix: string,
  suffix: string
): string {
  if (!rawText) return '';
  let text = rawText.replace(/\r\n/g, '\n');

  // Strip accidental leading/trailing markdown code fences
  const fenceMatch = text.match(/^\s*```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```\s*$/);
  if (fenceMatch) {
    text = fenceMatch[1];
  } else {
    text = text.replace(/^\s*```[a-zA-Z0-9_-]*\n?/, '').replace(/\n?```\s*$/, '');
  }

  // Strip explicit <CURSOR> echo if any
  text = text.replace(/<<<?CURSOR>>>?/g, '');

  // Trim trailing whitespace-only lines
  text = text.replace(/\n+$/g, '');
  if (!text.trim()) return '';

  // Remove overlap if the model repeated the end of prefix
  const lastPrefixLine = prefix.split('\n').pop() ?? '';
  if (lastPrefixLine && text.startsWith(lastPrefixLine)) {
    text = text.slice(lastPrefixLine.length);
  } else if (prefix.length > 0) {
    const tailWindow = prefix.slice(-80);
    for (let len = Math.min(tailWindow.length, text.length); len >= 4; len--) {
      const candidate = tailWindow.slice(-len);
      if (text.startsWith(candidate)) {
        text = text.slice(len);
        break;
      }
    }
  }

  // Remove overlap if the model repeated the start of suffix
  const trimmedSuffixStart = suffix.slice(0, 80);
  if (trimmedSuffixStart.length > 0) {
    for (let len = Math.min(trimmedSuffixStart.length, text.length); len >= 2; len--) {
      const head = trimmedSuffixStart.slice(0, len);
      if (text.endsWith(head)) {
        text = text.slice(0, text.length - len);
        break;
      }
    }
  }

  // Cap overly long suggestions to 12 lines
  const lines = text.split('\n');
  if (lines.length > 12) {
    text = lines.slice(0, 12).join('\n');
  }

  return text.trimEnd();
}
