import type { DiffLine, DiffResult } from '../types/ide';

const MAX_LCS_LINES = 1600;

export function computeLineDiff(oldText: string, newText: string): DiffResult {
  const oldLines = oldText === '' ? [] : oldText.split('\n');
  const newLines = newText === '' ? [] : newText.split('\n');

  if (oldLines.length === 0 && newLines.length === 0) {
    return { lines: [], additions: 0, deletions: 0 };
  }

  // Fast linear fallback for very large files to keep UI instantaneous
  if (oldLines.length > MAX_LCS_LINES || newLines.length > MAX_LCS_LINES) {
    const lines: DiffLine[] = [];
    const maxLen = Math.max(oldLines.length, newLines.length);
    let additions = 0;
    let deletions = 0;
    for (let i = 0; i < Math.min(maxLen, 500); i++) {
      const o = oldLines[i];
      const n = newLines[i];
      if (o === n && o !== undefined) {
        lines.push({ type: 'equal', oldLine: i + 1, newLine: i + 1, text: o });
      } else {
        if (o !== undefined) {
          deletions++;
          lines.push({ type: 'remove', oldLine: i + 1, newLine: null, text: o });
        }
        if (n !== undefined) {
          additions++;
          lines.push({ type: 'add', oldLine: null, newLine: i + 1, text: n });
        }
      }
    }
    return {
      lines,
      additions,
      deletions,
      truncated: maxLen > 500,
    };
  }

  // Trim common prefix and suffix for speed
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midOld = oldLines.slice(prefix, oldLines.length - suffix);
  const midNew = newLines.slice(prefix, newLines.length - suffix);

  const m = midOld.length;
  const n = midNew.length;

  // DP table for LCS on trimmed middle slice
  const dp: Uint32Array[] = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (midOld[i] === midNew[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
  }

  const result: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;

  for (let i = 0; i < prefix; i++) {
    result.push({
      type: 'equal',
      oldLine: i + 1,
      newLine: i + 1,
      text: oldLines[i],
    });
  }

  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (midOld[i] === midNew[j]) {
      result.push({
        type: 'equal',
        oldLine: prefix + i + 1,
        newLine: prefix + j + 1,
        text: midOld[i],
      });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      deletions++;
      result.push({
        type: 'remove',
        oldLine: prefix + i + 1,
        newLine: null,
        text: midOld[i],
      });
      i++;
    } else {
      additions++;
      result.push({
        type: 'add',
        oldLine: null,
        newLine: prefix + j + 1,
        text: midNew[j],
      });
      j++;
    }
  }

  while (i < m) {
    deletions++;
    result.push({
      type: 'remove',
      oldLine: prefix + i + 1,
      newLine: null,
      text: midOld[i],
    });
    i++;
  }

  while (j < n) {
    additions++;
    result.push({
      type: 'add',
      oldLine: null,
      newLine: prefix + j + 1,
      text: midNew[j],
    });
    j++;
  }

  for (let s = 0; s < suffix; s++) {
    const oldIdx = oldLines.length - suffix + s;
    const newIdx = newLines.length - suffix + s;
    result.push({
      type: 'equal',
      oldLine: oldIdx + 1,
      newLine: newIdx + 1,
      text: oldLines[oldIdx],
    });
  }

  return { lines: result, additions, deletions };
}

export function getCompactDiffHunks(diff: DiffResult, contextLines = 3): DiffLine[] {
  const { lines } = diff;
  const keep = new Uint8Array(lines.length);
  for (let idx = 0; idx < lines.length; idx++) {
    if (lines[idx].type !== 'equal') {
      const start = Math.max(0, idx - contextLines);
      const end = Math.min(lines.length - 1, idx + contextLines);
      for (let k = start; k <= end; k++) {
        keep[k] = 1;
      }
    }
  }
  return lines.filter((_, idx) => keep[idx] === 1);
}
