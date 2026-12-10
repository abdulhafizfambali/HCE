import type { Content, Part } from '@google/genai';

const LARGE_ARG_KEYS = new Set([
  'content',
  'newContent',
  'proposedContent',
  'replacement_block',
  'target_block',
  'replacement_content',
  'code_to_insert',
  'replacement_code',
  'old_text',
  'new_text',
  'firestore_rules',
  'blueprint_json',
  'firebase_json',
  'sdk_init_content',
  'config_file_content',
]);

const LARGE_RESPONSE_KEYS = new Set([
  'content',
  'stdout',
  'stderr',
  'output',
  'recentLogTail',
  'commandOutput',
  'slice',
]);

function summarizeText(text: string, maxChars: number, label?: string): string {
  if (text.length <= maxChars) return text;
  const lineCount = text.split('\n').length;
  const prefix = text.slice(0, Math.min(180, Math.floor(maxChars / 2))).replace(/\s+$/g, '');
  return label
    ? `${prefix}\n... [compacted ${label}: ${text.length} chars / ${lineCount} lines — use read_file_lines to inspect]`
    : `${prefix}\n... [compacted ${text.length - prefix.length} chars / ${lineCount} lines]`;
}

function compactObjectFields(
  obj: Record<string, unknown>,
  targetKeys: Set<string>,
  maxFieldChars: number,
  isToolArgs: boolean
): { value: Record<string, unknown>; changed: boolean } {
  const out: Record<string, unknown> = {};
  const filePath = typeof obj.path === 'string' ? obj.path : undefined;
  let changed = false;

  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === 'string' && targetKeys.has(key) && val.length > maxFieldChars) {
      changed = true;
      const lineCount = val.split('\n').length;
      if (isToolArgs) {
        out[key] = `[staged ${lineCount} lines (${val.length} chars)${filePath ? ` for ${filePath}` : ''}]`;
      } else {
        out[key] = summarizeText(val, maxFieldChars, key);
      }
    } else if (Array.isArray(val) && (key === 'files' || key === 'entries') && val.length > 25) {
      changed = true;
      out[key] = [...val.slice(0, 25), `... (${val.length - 25} more entries omitted)`];
    } else if (Array.isArray(val) && key === 'matches' && val.length > 15) {
      changed = true;
      out[key] = [...val.slice(0, 15), `... (${val.length - 15} more matches omitted)`];
    } else {
      out[key] = val;
    }
  }
  return { value: out, changed };
}

function compactPart(part: Part): Part {
  if (part.inlineData) {
    const { inlineData, ...rest } = part;
    return {
      ...rest,
      text: `[omitted earlier ${inlineData.mimeType || 'binary'} attachment to stay within token limits]`,
    };
  }

  if (part.functionCall) {
    const args = part.functionCall.args;
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return part;
    }
    const { value, changed } = compactObjectFields(
      args as Record<string, unknown>,
      LARGE_ARG_KEYS,
      2000,
      true
    );
    if (!changed) {
      // Return original part verbatim (preserves thoughtSignature and exact args)
      return part;
    }
    return {
      ...part,
      functionCall: {
        ...part.functionCall,
        args: value,
      },
    };
  }

  if (part.functionResponse) {
    const resp = part.functionResponse.response;
    if (!resp || typeof resp !== 'object' || Array.isArray(resp)) {
      return part;
    }
    const { value, changed } = compactObjectFields(
      resp as Record<string, unknown>,
      LARGE_RESPONSE_KEYS,
      1000,
      false
    );
    if (!changed) {
      return part;
    }
    return {
      ...part,
      functionResponse: {
        ...part.functionResponse,
        response: value,
      },
    };
  }

  if (!part.thought && typeof part.text === 'string' && part.text.length > 1500) {
    return {
      ...part,
      text: summarizeText(part.text, 1500),
    };
  }

  return part;
}

/**
 * Compacts older turns in a multi-step Gemini agent conversation while strictly
 * preserving model `thoughtSignature` and `thought` metadata on every Part.
 */
export function compactAgentConversationContents(
  contents: Content[],
  keepRecentTurns = 6
): Content[] {
  if (contents.length <= keepRecentTurns + 1) {
    return contents;
  }

  const cutoffIndex = contents.length - keepRecentTurns;
  return contents.map((turn, idx) => {
    if (idx === 0 || idx >= cutoffIndex) {
      return turn;
    }
    const parts = Array.isArray(turn.parts) ? turn.parts.map(compactPart) : turn.parts;
    return {
      ...turn,
      parts,
    };
  });
}

/**
 * Ensures model turns containing functionCall parts carry a thoughtSignature
 * when switching across Gemini 2.5 (no thoughtSignature) -> Gemini 3/4 (requires
 * thoughtSignature) during automatic failover, without touching parts that
 * already have a real thoughtSignature.
 */
export function ensureThoughtSignaturesForCrossModelTurn(contents: Content[]): Content[] {
  let mutatedAny = false;
  const nextContents = contents.map((turn) => {
    if (turn.role !== 'model' || !Array.isArray(turn.parts)) {
      return turn;
    }
    const hasFunctionCall = turn.parts.some((p) => Boolean(p.functionCall));
    if (!hasFunctionCall) {
      return turn;
    }
    const hasFunctionCallSignature = turn.parts.some(
      (p) => Boolean(p.functionCall && p.thoughtSignature)
    );
    if (hasFunctionCallSignature) {
      return turn;
    }

    // Turn originated from a non-thinking model (e.g. Gemini 2.5); add Gemini API's
    // official migration sentinel on the first functionCall in each sequential step.
    mutatedAny = true;
    let attachedToStep = false;
    const patchedParts = turn.parts.map((part) => {
      if (part.functionCall && !attachedToStep) {
        attachedToStep = true;
        return {
          ...part,
          thoughtSignature: 'skip_thought_signature_validator',
        };
      }
      return part;
    });
    return {
      ...turn,
      parts: patchedParts,
    };
  });

  return mutatedAny ? nextContents : contents;
}

/**
 * Safety-net patcher used if the Gemini API ever returns a 400 error mentioning
 * a missing thought_signature: attaches the official migration sentinel to every
 * model functionCall part that does not already have a thoughtSignature.
 */
export function patchAllMissingFunctionCallSignatures(contents: Content[]): Content[] {
  let mutatedAny = false;
  const nextContents = contents.map((turn) => {
    if (turn.role !== 'model' || !Array.isArray(turn.parts)) {
      return turn;
    }
    let turnMutated = false;
    const patchedParts = turn.parts.map((part) => {
      if (part.functionCall && !part.thoughtSignature) {
        turnMutated = true;
        mutatedAny = true;
        return {
          ...part,
          thoughtSignature: 'skip_thought_signature_validator',
        };
      }
      return part;
    });
    return turnMutated ? { ...turn, parts: patchedParts } : turn;
  });

  return mutatedAny ? nextContents : contents;
}
