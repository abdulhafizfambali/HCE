// server.ts
import crypto5 from "node:crypto";
import express from "express";
import fs8 from "node:fs";
import http from "node:http";
import path8 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { GoogleGenAI } from "@google/genai";

// server/envConfig.ts
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
var PLACEHOLDER_KEYS = /* @__PURE__ */ new Set([
  "MY_GEMINI_API_KEY",
  "YOUR_GEMINI_API_KEY",
  "YOUR_API_KEY",
  "GEMINI_API_KEY",
  "REPLACE_WITH_YOUR_KEY",
  "REPLACE_ME"
]);
function isPlaceholderOrEmptyApiKey(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_KEYS.has(trimmed.toUpperCase())) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  return false;
}
function resolveAppRootDir(importMetaUrl, cwd = process.cwd()) {
  const startDir = path.dirname(fileURLToPath(importMetaUrl));
  let cursor = startDir;
  for (let i = 0; i < 4; i++) {
    if (fs.existsSync(path.join(cursor, "package.json"))) {
      return cursor;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return cwd;
}
function resolveHceEnvPaths(options = {}) {
  const cwd = options.cwd ? path.resolve(options.cwd) : process.cwd();
  const appRootDir = options.appRootDir ? path.resolve(options.appRootDir) : cwd;
  const userDataDir = options.userDataDir ? path.resolve(options.userDataDir) : "";
  const rawCandidates = [
    userDataDir ? path.join(userDataDir, ".env") : "",
    path.join(appRootDir, ".env"),
    path.join(cwd, ".env")
  ].filter(Boolean);
  const seen = /* @__PURE__ */ new Set();
  const candidates = [];
  for (const p of rawCandidates) {
    const resolved = path.resolve(p);
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(resolved);
    }
  }
  const primaryWritablePath = userDataDir ? path.join(userDataDir, ".env") : path.join(appRootDir, ".env");
  return { candidates, primaryWritablePath };
}
function getEnvSourceMap() {
  const g = globalThis;
  if (!g.__hceDotenvLoadedKeys) {
    g.__hceDotenvLoadedKeys = /* @__PURE__ */ new Set();
  }
  return g.__hceDotenvLoadedKeys;
}
function loadHceEnv(options = {}) {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const loadedFiles = [];
  const dotenvKeys = getEnvSourceMap();
  for (const envPath of candidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const stat = fs.statSync(envPath);
      if (!stat.isFile()) continue;
      const raw = fs.readFileSync(envPath, "utf8");
      const parsed = dotenv.parse(raw);
      loadedFiles.push(envPath);
      for (const [k, v] of Object.entries(parsed)) {
        const current = process.env[k];
        const currentIsEmptyOrPlaceholder = k === "GEMINI_API_KEY" ? isPlaceholderOrEmptyApiKey(current) : current === void 0 || current === "";
        const incomingIsValid = k === "GEMINI_API_KEY" ? !isPlaceholderOrEmptyApiKey(v) : v !== "";
        if (currentIsEmptyOrPlaceholder && incomingIsValid) {
          process.env[k] = v;
          dotenvKeys.add(k);
        }
      }
    } catch {
    }
  }
  const status = getGeminiConfigStatus(options);
  return {
    loadedFiles,
    primaryEnvPath: primaryWritablePath,
    geminiConfigured: status.configured,
    geminiSource: status.source
  };
}
function getGeminiConfigStatus(options = {}) {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;
  const configured = !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY);
  const dotenvKeys = getEnvSourceMap();
  let source = "none";
  if (configured) {
    source = dotenvKeys.has("GEMINI_API_KEY") ? "dotenv" : "environment";
  }
  return {
    configured,
    envVar: "GEMINI_API_KEY",
    source,
    envPath: existingEnvPath
  };
}
function validateSubmittedGeminiApiKey(rawKey) {
  if (typeof rawKey !== "string") {
    return { ok: false, error: "API key must be a string." };
  }
  const trimmed = rawKey.trim();
  if (!trimmed) {
    return { ok: false, error: "API key cannot be empty." };
  }
  if (isPlaceholderOrEmptyApiKey(trimmed)) {
    return {
      ok: false,
      error: "Please enter a real Gemini API key rather than a placeholder value."
    };
  }
  if (/[\s\0\r\n"'`\\]/.test(trimmed)) {
    return {
      ok: false,
      error: "API key contains invalid whitespace, quotes, or control characters."
    };
  }
  if (trimmed.length < 16 || trimmed.length > 256) {
    return {
      ok: false,
      error: "API key length looks invalid (expected 16\u2013256 characters)."
    };
  }
  return { ok: true, key: trimmed };
}
function upsertEnvVarText(existingText, key, value) {
  const eol = existingText.includes("\r\n") ? "\r\n" : "\n";
  const lines = existingText ? existingText.split(/\r?\n/) : [];
  const nextLines = [];
  let replaced = false;
  for (const line of lines) {
    const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match && match[1] === key) {
      if (value !== null && !replaced) {
        nextLines.push(`${key}=${JSON.stringify(value)}`);
        replaced = true;
      }
      continue;
    }
    nextLines.push(line);
  }
  if (value !== null && !replaced) {
    if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
      nextLines.push(`${key}=${JSON.stringify(value)}`);
    } else if (nextLines.length > 0 && nextLines[nextLines.length - 1] === "") {
      nextLines[nextLines.length - 1] = `${key}=${JSON.stringify(value)}`;
    } else {
      nextLines.push(`${key}=${JSON.stringify(value)}`);
    }
  }
  const trimmedEnd = nextLines.join(eol).replace(/(?:\r?\n)+$/, "");
  return trimmedEnd ? `${trimmedEnd}${eol}` : "";
}
function saveGeminiApiKeyToEnv(rawKey, options = {}) {
  const checked = validateSubmittedGeminiApiKey(rawKey);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  const { primaryWritablePath } = resolveHceEnvPaths(options);
  fs.mkdirSync(path.dirname(primaryWritablePath), { recursive: true });
  let currentText = "";
  try {
    if (fs.existsSync(primaryWritablePath)) {
      currentText = fs.readFileSync(primaryWritablePath, "utf8");
    }
  } catch {
    currentText = "";
  }
  const updatedText = upsertEnvVarText(currentText, "GEMINI_API_KEY", checked.key);
  fs.writeFileSync(primaryWritablePath, updatedText, { encoding: "utf8", mode: 384 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(primaryWritablePath, 384);
    } catch {
    }
  }
  process.env.GEMINI_API_KEY = checked.key;
  getEnvSourceMap().add("GEMINI_API_KEY");
  return getGeminiConfigStatus(options);
}
function clearGeminiApiKeyFromEnv(options = {}) {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const targets = /* @__PURE__ */ new Set([primaryWritablePath, ...candidates]);
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      const existing = fs.readFileSync(target, "utf8");
      const nextText = upsertEnvVarText(existing, "GEMINI_API_KEY", null);
      fs.writeFileSync(target, nextText, { encoding: "utf8", mode: 384 });
    } catch {
    }
  }
  delete process.env.GEMINI_API_KEY;
  getEnvSourceMap().delete("GEMINI_API_KEY");
  return getGeminiConfigStatus(options);
}

// server/geminiFailover.ts
import { ThinkingLevel } from "@google/genai";

// server/contextCompactor.ts
var LARGE_ARG_KEYS = /* @__PURE__ */ new Set([
  "content",
  "newContent",
  "proposedContent",
  "replacement_block",
  "target_block",
  "firestore_rules",
  "blueprint_json",
  "firebase_json",
  "sdk_init_content",
  "config_file_content"
]);
var LARGE_RESPONSE_KEYS = /* @__PURE__ */ new Set([
  "content",
  "stdout",
  "stderr",
  "output",
  "recentLogTail",
  "commandOutput",
  "slice"
]);
function summarizeText(text, maxChars, label) {
  if (text.length <= maxChars) return text;
  const lineCount = text.split("\n").length;
  const prefix = text.slice(0, Math.min(180, Math.floor(maxChars / 2))).replace(/\s+$/g, "");
  return label ? `${prefix}
... [compacted ${label}: ${text.length} chars / ${lineCount} lines \u2014 use read_file_lines to inspect]` : `${prefix}
... [compacted ${text.length - prefix.length} chars / ${lineCount} lines]`;
}
function compactObjectFields(obj, targetKeys, maxFieldChars, isToolArgs) {
  const out = {};
  const filePath = typeof obj.path === "string" ? obj.path : void 0;
  let changed = false;
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string" && targetKeys.has(key) && val.length > maxFieldChars) {
      changed = true;
      const lineCount = val.split("\n").length;
      if (isToolArgs) {
        out[key] = `[staged ${lineCount} lines (${val.length} chars)${filePath ? ` for ${filePath}` : ""}]`;
      } else {
        out[key] = summarizeText(val, maxFieldChars, key);
      }
    } else if (Array.isArray(val) && (key === "files" || key === "entries") && val.length > 25) {
      changed = true;
      out[key] = [...val.slice(0, 25), `... (${val.length - 25} more entries omitted)`];
    } else if (Array.isArray(val) && key === "matches" && val.length > 15) {
      changed = true;
      out[key] = [...val.slice(0, 15), `... (${val.length - 15} more matches omitted)`];
    } else {
      out[key] = val;
    }
  }
  return { value: out, changed };
}
function compactPart(part) {
  if (part.inlineData) {
    const { inlineData, ...rest } = part;
    return {
      ...rest,
      text: `[omitted earlier ${inlineData.mimeType || "binary"} attachment to stay within token limits]`
    };
  }
  if (part.functionCall) {
    const args = part.functionCall.args;
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      return part;
    }
    const { value, changed } = compactObjectFields(
      args,
      LARGE_ARG_KEYS,
      260,
      true
    );
    if (!changed) {
      return part;
    }
    return {
      ...part,
      functionCall: {
        ...part.functionCall,
        args: value
      }
    };
  }
  if (part.functionResponse) {
    const resp = part.functionResponse.response;
    if (!resp || typeof resp !== "object" || Array.isArray(resp)) {
      return part;
    }
    const { value, changed } = compactObjectFields(
      resp,
      LARGE_RESPONSE_KEYS,
      380,
      false
    );
    if (!changed) {
      return part;
    }
    return {
      ...part,
      functionResponse: {
        ...part.functionResponse,
        response: value
      }
    };
  }
  if (!part.thought && typeof part.text === "string" && part.text.length > 700) {
    return {
      ...part,
      text: summarizeText(part.text, 700)
    };
  }
  return part;
}
function compactAgentConversationContents(contents, keepRecentTurns = 4) {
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
      parts
    };
  });
}
function ensureThoughtSignaturesForCrossModelTurn(contents) {
  let mutatedAny = false;
  const nextContents = contents.map((turn) => {
    if (turn.role !== "model" || !Array.isArray(turn.parts)) {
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
    mutatedAny = true;
    let attachedToStep = false;
    const patchedParts = turn.parts.map((part) => {
      if (part.functionCall && !attachedToStep) {
        attachedToStep = true;
        return {
          ...part,
          thoughtSignature: "skip_thought_signature_validator"
        };
      }
      return part;
    });
    return {
      ...turn,
      parts: patchedParts
    };
  });
  return mutatedAny ? nextContents : contents;
}
function patchAllMissingFunctionCallSignatures(contents) {
  let mutatedAny = false;
  const nextContents = contents.map((turn) => {
    if (turn.role !== "model" || !Array.isArray(turn.parts)) {
      return turn;
    }
    let turnMutated = false;
    const patchedParts = turn.parts.map((part) => {
      if (part.functionCall && !part.thoughtSignature) {
        turnMutated = true;
        mutatedAny = true;
        return {
          ...part,
          thoughtSignature: "skip_thought_signature_validator"
        };
      }
      return part;
    });
    return turnMutated ? { ...turn, parts: patchedParts } : turn;
  });
  return mutatedAny ? nextContents : contents;
}

// server/geminiFailover.ts
var DEFAULT_GEMINI_MODEL_LABEL = "Gemini 4 Hydrogen";
var FREE_GEMINI_MODELS = [
  {
    id: "gemini-4-hydrogen",
    label: "Gemini 4 Hydrogen",
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.XHIGH
  },
  {
    id: "gemini-2.5-pro",
    label: "Gemini 2.5 Pro",
    supportsThinkingLevel: false
  },
  {
    id: "gemini-flash-latest",
    label: "Gemini Flash Latest",
    supportsThinkingLevel: false
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash",
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH
  },
  {
    id: "gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro Preview",
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH
  },
  {
    id: "gemini-3-flash-preview",
    label: "Gemini 3 Flash Preview",
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.HIGH
  },
  { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash", supportsThinkingLevel: false },
  {
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash Lite",
    supportsThinkingLevel: true,
    deepThinkingLevel: ThinkingLevel.MEDIUM
  },
  { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite", supportsThinkingLevel: false }
];
function parseRetryDurationToMs(raw) {
  const trimmed = raw.trim().toLowerCase();
  const match = trimmed.match(/^([\d.]+)\s*(ms|s|m)?$/);
  if (!match) return void 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num) || num <= 0) return void 0;
  const unit = match[2] ?? "s";
  if (unit === "ms") return Math.ceil(num);
  if (unit === "m") return Math.ceil(num * 6e4);
  return Math.ceil(num * 1e3);
}
function parseGeminiError(err) {
  const rawMessage = err instanceof Error ? err.message : String(err ?? "Unknown error");
  let status;
  let apiStatus;
  let message = rawMessage;
  let retryAfterMs;
  if (typeof err === "object" && err !== null) {
    const record = err;
    if (typeof record.status === "number") status = record.status;
    if (typeof record.code === "number") status = record.code;
  }
  const jsonStart = rawMessage.indexOf("{");
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(rawMessage.slice(jsonStart));
      if (parsed?.error) {
        if (typeof parsed.error.code === "number") status = parsed.error.code;
        if (typeof parsed.error.status === "string") apiStatus = parsed.error.status;
        if (typeof parsed.error.message === "string" && parsed.error.message.trim()) {
          message = parsed.error.message.trim();
        }
        if (Array.isArray(parsed.error.details)) {
          for (const detail of parsed.error.details) {
            if (typeof detail?.retryDelay === "string") {
              const ms = parseRetryDurationToMs(detail.retryDelay);
              if (ms) retryAfterMs = ms;
            }
          }
        }
      }
    } catch {
    }
  }
  if (!retryAfterMs) {
    const retryMatch = `${rawMessage}
${message}`.match(/retry\s+in\s+([\d.]+\s*(?:ms|s|m))/i);
    if (retryMatch) {
      retryAfterMs = parseRetryDurationToMs(retryMatch[1]);
    }
  }
  const lower = `${rawMessage} ${message} ${apiStatus ?? ""}`.toLowerCase();
  const modelUnavailable = status === 404 || lower.includes("not_found") || lower.includes("no longer available") || lower.includes("is not supported for generatecontent");
  const retryable = modelUnavailable || status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || lower.includes("unavailable") || lower.includes("high demand") || lower.includes("overloaded") || lower.includes("resource_exhausted") || lower.includes("rate limit") || lower.includes("quota") || lower.includes("temporarily") || lower.includes("timeout") || lower.includes("econnreset");
  return { status, apiStatus, message, retryable, modelUnavailable, retryAfterMs };
}
var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var modelCooldownUntil = /* @__PURE__ */ new Map();
async function generateWithModelFallback({
  generateContent,
  contents,
  systemInstruction,
  tools,
  reasoning,
  mode = "agent",
  preferredModelId,
  models = FREE_GEMINI_MODELS,
  backoffMs = 1500,
  maxPasses = 5,
  maxWaitPerPassMs = 65e3,
  useCooldownMemory = true,
  sleep = defaultSleep,
  onRetryWait,
  onModelSwitch
}) {
  const orderedModels = [...models];
  if (preferredModelId) {
    const idx = orderedModels.findIndex((m) => m.id === preferredModelId);
    if (idx > 0) {
      const [preferred] = orderedModels.splice(idx, 1);
      orderedModels.unshift(preferred);
    }
  }
  const switchedFrom = [];
  const permanentlySkipped = /* @__PURE__ */ new Set();
  let lastTransientError = null;
  let lastFallbackError = null;
  let lastRawError = null;
  let nextSuggestedRetryMs;
  for (let pass = 0; pass < maxPasses; pass++) {
    if (pass > 0 && backoffMs > 0) {
      const expDelay = Math.min(12e3, backoffMs * Math.pow(2, pass - 1));
      const requestedWait = typeof nextSuggestedRetryMs === "number" && nextSuggestedRetryMs > 0 ? Math.min(maxWaitPerPassMs, nextSuggestedRetryMs + 1200) : expDelay;
      const delayMs = Math.max(expDelay, requestedWait);
      const totalSec = Math.ceil(delayMs / 1e3);
      onRetryWait?.({
        pass,
        delayMs,
        message: nextSuggestedRetryMs && nextSuggestedRetryMs >= 4e3 ? `Free-tier token quota refreshing \u2014 waiting ~${totalSec}s before resuming (${pass + 1}/${maxPasses})...` : `Models rate-limited \u2014 waiting ${(delayMs / 1e3).toFixed(1)}s before retry (${pass + 1}/${maxPasses})...`
      });
      if (delayMs > 4e3) {
        let remaining = delayMs;
        while (remaining > 0) {
          const chunk = Math.min(4e3, remaining);
          await sleep(chunk);
          remaining -= chunk;
          if (remaining > 1e3) {
            onRetryWait?.({
              pass,
              delayMs: remaining,
              message: `Waiting ~${Math.ceil(remaining / 1e3)}s for fresh Gemini token quota...`
            });
          }
        }
      } else {
        await sleep(delayMs);
      }
      nextSuggestedRetryMs = void 0;
    }
    const now = Date.now();
    const candidatesNotSkipped = orderedModels.filter((c) => !permanentlySkipped.has(c.id));
    const activeCandidates = useCooldownMemory && backoffMs > 0 ? [
      ...candidatesNotSkipped.filter((c) => (modelCooldownUntil.get(c.id) ?? 0) <= now),
      ...candidatesNotSkipped.filter((c) => (modelCooldownUntil.get(c.id) ?? 0) > now)
    ] : candidatesNotSkipped;
    for (let i = 0; i < activeCandidates.length; i++) {
      const candidate = activeCandidates[i];
      const buildConfig = (includeThinking) => {
        const cfg = {
          systemInstruction,
          tools
        };
        if (includeThinking && candidate.supportsThinkingLevel) {
          cfg.thinkingConfig = {
            thinkingLevel: reasoning === "deep" || mode === "agent" ? candidate.deepThinkingLevel ?? ThinkingLevel.HIGH : ThinkingLevel.LOW
          };
        }
        return cfg;
      };
      try {
        let includeThinking = candidate.supportsThinkingLevel;
        let currentContents = candidate.supportsThinkingLevel && Array.isArray(contents) ? ensureThoughtSignaturesForCrossModelTurn(contents) : contents;
        let patchedAllSignatures = false;
        let response;
        for (let compatAttempt = 0; compatAttempt < 3; compatAttempt++) {
          try {
            response = await generateContent({
              model: candidate.id,
              contents: currentContents,
              config: buildConfig(includeThinking)
            });
            break;
          } catch (compatErr) {
            const parsedCompatErr = parseGeminiError(compatErr);
            const msgLower = parsedCompatErr.message.toLowerCase();
            if (includeThinking && parsedCompatErr.status === 400 && (msgLower.includes("thinking") || msgLower.includes("thinkinglevel"))) {
              includeThinking = false;
              continue;
            }
            if (!patchedAllSignatures && parsedCompatErr.status === 400 && Array.isArray(currentContents) && (msgLower.includes("thought_signature") || msgLower.includes("thoughtsignature"))) {
              const patched = patchAllMissingFunctionCallSignatures(currentContents);
              if (patched !== currentContents) {
                currentContents = patched;
                patchedAllSignatures = true;
                continue;
              }
            }
            throw compatErr;
          }
        }
        if (useCooldownMemory) {
          modelCooldownUntil.delete(candidate.id);
        }
        return {
          response,
          model: candidate,
          switchedFrom: switchedFrom.length > 0 ? Array.from(new Set(switchedFrom)) : void 0
        };
      } catch (err) {
        lastRawError = err;
        const parsed = parseGeminiError(err);
        lastFallbackError = parsed;
        if (!parsed.retryable) {
          throw err;
        }
        if (parsed.modelUnavailable) {
          permanentlySkipped.add(candidate.id);
        } else {
          lastTransientError = parsed;
          const cooldownMs = parsed.retryAfterMs ? Math.min(maxWaitPerPassMs, parsed.retryAfterMs) : parsed.status === 429 ? 15e3 : 6e3;
          if (useCooldownMemory && backoffMs > 0) {
            modelCooldownUntil.set(candidate.id, Date.now() + cooldownMs);
          }
          if (typeof nextSuggestedRetryMs !== "number" || cooldownMs < nextSuggestedRetryMs) {
            nextSuggestedRetryMs = cooldownMs;
          }
        }
        switchedFrom.push(candidate.id);
        const nextCandidate = activeCandidates.slice(i + 1).find((c) => !permanentlySkipped.has(c.id));
        if (nextCandidate) {
          onModelSwitch?.({
            fromModelId: candidate.id,
            toModelId: nextCandidate.id,
            toLabel: nextCandidate.label,
            reason: parsed.message
          });
        }
      }
    }
    if (permanentlySkipped.size >= orderedModels.length) {
      break;
    }
  }
  const reportedError = lastTransientError ?? lastFallbackError;
  if (reportedError) {
    const error = new Error(
      `All free Gemini models are currently busy (${reportedError.message}). Please wait a moment and try again.`
    );
    error.statusCode = reportedError.status ?? 503;
    throw error;
  }
  throw lastRawError instanceof Error ? lastRawError : new Error("Failed to reach Gemini models.");
}

// server/gitWorkspace.ts
import { execFile } from "node:child_process";
import fs2 from "node:fs/promises";
import os from "node:os";
import path2 from "node:path";
import { promisify } from "node:util";

// src/utils/languageRegistry.ts
var LANGUAGE_META = {
  typescript: {
    id: "typescript",
    label: "TypeScript",
    shortTag: "TS",
    color: "#3178c6",
    lineComment: "//"
  },
  tsx: {
    id: "tsx",
    label: "TypeScript React",
    shortTag: "TSX",
    color: "#38bdf8",
    lineComment: "//"
  },
  javascript: {
    id: "javascript",
    label: "JavaScript",
    shortTag: "JS",
    color: "#eab308",
    lineComment: "//"
  },
  jsx: {
    id: "jsx",
    label: "JavaScript React",
    shortTag: "JSX",
    color: "#facc15",
    lineComment: "//"
  },
  python: {
    id: "python",
    label: "Python",
    shortTag: "PY",
    color: "#3b82f6",
    lineComment: "#"
  },
  rust: {
    id: "rust",
    label: "Rust",
    shortTag: "RS",
    color: "#f97316",
    lineComment: "//"
  },
  go: {
    id: "go",
    label: "Go",
    shortTag: "GO",
    color: "#06b6d4",
    lineComment: "//"
  },
  cpp: {
    id: "cpp",
    label: "C++",
    shortTag: "C++",
    color: "#a855f7",
    lineComment: "//"
  },
  c: {
    id: "c",
    label: "C",
    shortTag: "C",
    color: "#8b5cf6",
    lineComment: "//"
  },
  java: {
    id: "java",
    label: "Java",
    shortTag: "JAVA",
    color: "#ef4444",
    lineComment: "//"
  },
  html: {
    id: "html",
    label: "HTML",
    shortTag: "HTML",
    color: "#f97316",
    lineComment: "<!--"
  },
  css: {
    id: "css",
    label: "CSS",
    shortTag: "CSS",
    color: "#38bdf8",
    lineComment: "/*"
  },
  json: {
    id: "json",
    label: "JSON",
    shortTag: "JSON",
    color: "#f59e0b",
    lineComment: ""
  },
  markdown: {
    id: "markdown",
    label: "Markdown",
    shortTag: "MD",
    color: "#94a3b8",
    lineComment: ""
  },
  sql: {
    id: "sql",
    label: "SQL",
    shortTag: "SQL",
    color: "#10b981",
    lineComment: "--"
  },
  yaml: {
    id: "yaml",
    label: "YAML",
    shortTag: "YML",
    color: "#ec4899",
    lineComment: "#"
  },
  xml: {
    id: "xml",
    label: "XML",
    shortTag: "XML",
    color: "#fb923c",
    lineComment: "<!--"
  },
  php: {
    id: "php",
    label: "PHP",
    shortTag: "PHP",
    color: "#818cf8",
    lineComment: "//"
  },
  shell: {
    id: "shell",
    label: "Shell Script",
    shortTag: "SH",
    color: "#22c55e",
    lineComment: "#"
  },
  plaintext: {
    id: "plaintext",
    label: "Plain Text",
    shortTag: "TXT",
    color: "#64748b",
    lineComment: ""
  }
};
var ALL_LANGUAGES = Object.values(LANGUAGE_META);
function detectLanguageFromPath(filePath) {
  const normalized = filePath.toLowerCase();
  const baseName = normalized.split("/").pop() ?? normalized;
  if (baseName === "dockerfile" || baseName.startsWith("dockerfile.")) return "shell";
  if (baseName === "makefile") return "shell";
  if (baseName === "cargo.toml" || baseName.endsWith(".toml")) return "yaml";
  if (baseName.startsWith(".env")) return "shell";
  const ext = baseName.includes(".") ? baseName.split(".").pop() ?? "" : "";
  switch (ext) {
    case "ts":
    case "mts":
    case "cts":
      return "typescript";
    case "tsx":
      return "tsx";
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "jsx":
      return "jsx";
    case "py":
    case "pyw":
      return "python";
    case "rs":
      return "rust";
    case "go":
      return "go";
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
    case "hh":
      return "cpp";
    case "c":
    case "h":
      return "c";
    case "java":
      return "java";
    case "html":
    case "htm":
      return "html";
    case "css":
    case "scss":
    case "less":
      return "css";
    case "json":
    case "jsonc":
      return "json";
    case "md":
    case "mdx":
      return "markdown";
    case "sql":
      return "sql";
    case "yaml":
    case "yml":
      return "yaml";
    case "xml":
    case "svg":
      return "xml";
    case "php":
      return "php";
    case "sh":
    case "bash":
    case "zsh":
      return "shell";
    default:
      return "plaintext";
  }
}

// server/security.ts
import crypto from "node:crypto";
var SESSION_SECRET_KEY = process.env.HCE_SESSION_SECRET && process.env.HCE_SESSION_SECRET.trim() || crypto.randomBytes(32).toString("hex");
var DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1e3;
function toBase64Url(input) {
  return Buffer.from(input).toString("base64url");
}
function signEncodedPayload(encodedPayload) {
  return crypto.createHmac("sha256", SESSION_SECRET_KEY).update(encodedPayload).digest("base64url");
}
function constantTimeEqualString(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
function createSessionId() {
  return crypto.randomBytes(16).toString("hex");
}
function signHceToken(payload) {
  const encoded = toBase64Url(JSON.stringify(payload));
  const sig = signEncodedPayload(encoded);
  return `${encoded}.${sig}`;
}
function verifySignedHceToken(token) {
  if (!token || typeof token !== "string") return null;
  const trimmed = token.trim();
  const dotIdx = trimmed.indexOf(".");
  if (dotIdx <= 0 || dotIdx === trimmed.length - 1) return null;
  const encoded = trimmed.slice(0, dotIdx);
  const sig = trimmed.slice(dotIdx + 1);
  if (!encoded || !sig || sig.includes(".")) return null;
  const expectedSig = signEncodedPayload(encoded);
  if (!constantTimeEqualString(sig, expectedSig)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.exp !== "number" || Date.now() > parsed.exp) return null;
    return parsed;
  } catch {
    return null;
  }
}
function issueSessionToken(sid = createSessionId(), ttlMs = DEFAULT_SESSION_TTL_MS) {
  const now = Date.now();
  const expiresAt = now + ttlMs;
  const payload = {
    typ: "session",
    sid,
    iat: now,
    exp: expiresAt
  };
  return { token: signHceToken(payload), sid, expiresAt };
}
function verifySessionToken(token) {
  const parsed = verifySignedHceToken(token);
  if (!parsed || parsed.typ !== "session" || typeof parsed.sid !== "string" || !parsed.sid) {
    return null;
  }
  return parsed;
}
function issueScopedToken(params, ttlMs = DEFAULT_SESSION_TTL_MS) {
  const now = Date.now();
  return signHceToken({
    ...params,
    iat: now,
    exp: now + ttlMs
  });
}
function verifyScopedToken(token, expectedType) {
  const parsed = verifySignedHceToken(token);
  if (!parsed || parsed.typ !== expectedType || typeof parsed.sid !== "string" || !parsed.sid) {
    return null;
  }
  return parsed;
}
function verifyOptionalAccessCode(candidate) {
  const configured = process.env.HCE_ACCESS_CODE;
  if (!configured || !configured.trim()) return true;
  if (typeof candidate !== "string") return false;
  return constantTimeEqualString(candidate.trim(), configured.trim());
}
function isAccessCodeRequired() {
  return Boolean(process.env.HCE_ACCESS_CODE && process.env.HCE_ACCESS_CODE.trim());
}
function extractBearerToken(req) {
  const header = req.headers.authorization;
  if (typeof header !== "string") return "";
  if (!header.startsWith("Bearer ")) return "";
  return header.slice(7).trim();
}
function getExpectedRequestHost(req) {
  const forwarded = req.headers["x-forwarded-host"];
  const rawHost = (Array.isArray(forwarded) ? forwarded[0] : forwarded) || req.get("host") || "";
  return rawHost.split(",")[0].trim().toLowerCase();
}
function isSameOriginOrNonBrowser(req) {
  const expectedHost = getExpectedRequestHost(req);
  const originHeader = req.headers.origin;
  if (typeof originHeader === "string" && originHeader.trim()) {
    try {
      const originUrl = new URL(originHeader.trim());
      return Boolean(expectedHost) && originUrl.host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }
  const refererHeader = req.headers.referer;
  if (typeof refererHeader === "string" && refererHeader.trim()) {
    try {
      const refUrl = new URL(refererHeader.trim());
      return Boolean(expectedHost) && refUrl.host.toLowerCase() === expectedHost;
    } catch {
      return false;
    }
  }
  return true;
}
function enforceSameOriginMutation(req, res, next) {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    next();
    return;
  }
  if (!isSameOriginOrNonBrowser(req)) {
    res.status(403).json({ error: "Cross-origin mutation request rejected." });
    return;
  }
  next();
}
function requireApiSession(req, res, next) {
  const bearer = extractBearerToken(req);
  const verified = verifySessionToken(bearer);
  if (!verified) {
    res.status(401).json({
      error: "Authentication required. Missing or expired HCE session token."
    });
    return;
  }
  req.hceSession = verified;
  next();
}
function createRateLimiter(options) {
  const buckets = /* @__PURE__ */ new Map();
  let lastCleanup = Date.now();
  return (req, res, next) => {
    const now = Date.now();
    if (now - lastCleanup > Math.max(options.windowMs, 3e4) || buckets.size > 5e3) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAt <= now) buckets.delete(k);
      }
      lastCleanup = now;
    }
    const identity = req.hceSession?.sid || req.ip || req.socket.remoteAddress || "anon";
    const key = `${options.keyPrefix}:${identity}`;
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      res.setHeader("X-RateLimit-Limit", String(options.max));
      res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.max - 1)));
      next();
      return;
    }
    if (existing.count >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1e3));
      res.setHeader("Retry-After", String(retryAfterSec));
      res.setHeader("X-RateLimit-Limit", String(options.max));
      res.setHeader("X-RateLimit-Remaining", "0");
      res.status(429).json({
        error: `Rate limit exceeded. Please wait ${retryAfterSec}s before retrying.`
      });
      return;
    }
    existing.count += 1;
    res.setHeader("X-RateLimit-Limit", String(options.max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, options.max - existing.count)));
    next();
  };
}
function validateWorkspaceRelativePath(rawPath, options = {}) {
  if (typeof rawPath !== "string") {
    return { ok: false, error: "Path must be a string." };
  }
  if (/[\0\r\n]/.test(rawPath)) {
    return { ok: false, error: "Path contains invalid control characters." };
  }
  let normalized = rawPath.trim().replace(/\\/g, "/");
  if (normalized === "." && options.allowDotDir) {
    normalized = "";
  }
  normalized = normalized.replace(/^\/+|\/+$/g, "");
  if (!normalized) {
    if (options.allowEmpty) return { ok: true, path: "" };
    return { ok: false, error: "Path cannot be empty." };
  }
  if (normalized.length > 512) {
    return { ok: false, error: "Path exceeds maximum length (512 characters)." };
  }
  if (rawPath.trim().startsWith("/") || rawPath.trim().startsWith("\\") || /^[A-Za-z]:/.test(normalized)) {
    return { ok: false, error: `Absolute paths are not allowed: ${rawPath}` };
  }
  const segments = normalized.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      return { ok: false, error: `Invalid or unsafe path segment in "${rawPath}".` };
    }
  }
  return { ok: true, path: segments.join("/") };
}
function getEnvCaseInsensitive(env, targetKey) {
  if (env[targetKey] !== void 0) return env[targetKey];
  const lowerTarget = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lowerTarget && v !== void 0) {
      return v;
    }
  }
  return void 0;
}
var WINDOWS_SAFE_SYSTEM_VARS = [
  "SystemRoot",
  "WINDIR",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "OS",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramW6432",
  "CommonProgramFiles",
  "CommonProgramFiles(x86)",
  "ProgramData",
  "LOCALAPPDATA",
  "APPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH"
];
function buildSanitizedChildEnv(sandboxRoot, extraAllowedEnv = {}, options = {}) {
  const platform = options.platform ?? process.platform;
  const parentEnv = options.parentEnv ?? process.env;
  const prepended = (options.prependedPathEntries ?? []).filter(
    (entry) => Boolean(entry && !/[\0\r\n"']/.test(entry))
  );
  if (platform === "win32") {
    const rawPath = getEnvCaseInsensitive(parentEnv, "PATH") ?? "";
    const systemRoot = getEnvCaseInsensitive(parentEnv, "SystemRoot") || "C:\\Windows";
    const system32 = `${systemRoot.replace(/[\\/]+$/, "")}\\System32`;
    const existingParts = rawPath.split(";").map((p) => p.trim().replace(/^"(.*)"$/, "$1")).filter((p) => {
      if (!p || /[\0\r\n;"']/.test(p)) return false;
      return /^[A-Za-z]:[\\/]/.test(p);
    });
    const dedupedPath = [];
    const seen = /* @__PURE__ */ new Set();
    const addPath = (entry) => {
      const cleaned = entry.trim();
      if (!cleaned) return;
      const key = cleaned.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        dedupedPath.push(cleaned);
      }
    };
    for (const p of prepended) addPath(p);
    for (const p of existingParts) addPath(p);
    addPath(system32);
    addPath(systemRoot);
    const winEnv = {
      PATH: dedupedPath.join(";"),
      PATHEXT: getEnvCaseInsensitive(parentEnv, "PATHEXT") || ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC",
      HOME: sandboxRoot,
      TMPDIR: sandboxRoot,
      TEMP: sandboxRoot,
      TMP: sandboxRoot,
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONNOUSERSITE: options.allowPythonUserSite ? "0" : "1",
      PYTHONIOENCODING: "utf-8",
      NODE_OPTIONS: "",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "NUL"
    };
    for (const sysVar of WINDOWS_SAFE_SYSTEM_VARS) {
      const val = getEnvCaseInsensitive(parentEnv, sysVar);
      if (val !== void 0 && val !== "") {
        winEnv[sysVar] = val;
      }
    }
    if (!winEnv.SystemRoot) winEnv.SystemRoot = systemRoot;
    if (!winEnv.ComSpec) winEnv.ComSpec = `${system32}\\cmd.exe`;
    return {
      ...winEnv,
      ...extraAllowedEnv
    };
  }
  const rawPosixPath = parentEnv.PATH ?? "/usr/local/bin:/usr/bin:/bin";
  const safePathEntries = rawPosixPath.split(":").map((p) => p.trim()).filter(
    (p) => p === "/usr/local/bin" || p === "/usr/bin" || p === "/bin" || p === "/usr/local/sbin" || p === "/usr/sbin"
  );
  const combinedPosix = [];
  const seenPosix = /* @__PURE__ */ new Set();
  for (const p of [...prepended, ...safePathEntries.length > 0 ? safePathEntries : ["/usr/local/bin", "/usr/bin", "/bin"]]) {
    if (p && !seenPosix.has(p)) {
      seenPosix.add(p);
      combinedPosix.push(p);
    }
  }
  return {
    PATH: combinedPosix.join(":"),
    HOME: sandboxRoot,
    TMPDIR: sandboxRoot,
    TEMP: sandboxRoot,
    TMP: sandboxRoot,
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: options.allowPythonUserSite ? "0" : "1",
    PYTHONIOENCODING: "utf-8",
    NODE_OPTIONS: "",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    ...extraAllowedEnv
  };
}

// server/gitWorkspace.ts
var execFileAsync = promisify(execFile);
var VALID_SEGMENT_RE = /^[A-Za-z0-9_.-]+$/;
var VALID_BRANCH_RE = /^[A-Za-z0-9._/-]+$/;
var SSH_GITHUB_RE = /^git@github\.com:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i;
function parseGitHubRepoUrl(rawInput, rawBranch) {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error("Please enter a GitHub repository URL or owner/repo.");
  }
  if (trimmed.includes("..") || /[\r\n]/.test(trimmed)) {
    throw new Error("Repository owner or name contains unsupported characters.");
  }
  let normalizedUrl = trimmed;
  const sshMatch = trimmed.match(SSH_GITHUB_RE);
  if (sshMatch) {
    normalizedUrl = `https://github.com/${sshMatch[1]}/${sshMatch[2]}`;
  } else if (!trimmed.includes("://")) {
    const cleanedShorthand = trimmed.replace(/^github\.com\//i, "").replace(/\/+$/, "");
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/.test(cleanedShorthand)) {
      normalizedUrl = `https://github.com/${cleanedShorthand}`;
    } else {
      throw new Error(
        "Enter a valid GitHub URL (https://github.com/owner/repo), SSH URL (git@github.com:owner/repo.git), or owner/repo shorthand."
      );
    }
  }
  let parsed;
  try {
    parsed = new URL(normalizedUrl);
  } catch {
    throw new Error("Invalid repository URL format.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS GitHub URLs are supported.");
  }
  if (parsed.hostname.toLowerCase() !== "github.com") {
    throw new Error("Only github.com repositories are supported.");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Repository URL cannot contain embedded credentials or query parameters.");
  }
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) {
    throw new Error(
      "Repository URL must include both username and repository name (for example: https://github.com/your-username/your-repo)."
    );
  }
  const owner = segments[0];
  const repo = segments[1].replace(/\.git$/i, "");
  if (!VALID_SEGMENT_RE.test(owner) || !VALID_SEGMENT_RE.test(repo) || owner === "." || owner === ".." || repo === "." || repo === ".." || owner.startsWith("-") || repo.startsWith("-")) {
    throw new Error("Repository owner or name contains unsupported characters.");
  }
  let branchFromUrl;
  if ((segments[2] === "tree" || segments[2] === "blob") && segments[3]) {
    const candidate = segments[3];
    if (VALID_BRANCH_RE.test(candidate) && !candidate.startsWith("-") && !candidate.includes("..")) {
      branchFromUrl = candidate;
    }
  }
  let branch;
  if (rawBranch && rawBranch.trim()) {
    const b = rawBranch.trim();
    if (!VALID_BRANCH_RE.test(b) || b.startsWith("-") || b.includes("..")) {
      throw new Error("Invalid branch name.");
    }
    branch = b;
  } else if (branchFromUrl) {
    branch = branchFromUrl;
  }
  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    repoWebUrl: `https://github.com/${owner}/${repo}`,
    branch
  };
}
function resolveConfinedPath(baseDir, targetPath) {
  const resolvedBase = path2.resolve(baseDir);
  const resolvedTarget = path2.resolve(resolvedBase, targetPath);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path2.sep)) {
    throw new Error(`Path escapes workspace boundary: ${targetPath}`);
  }
  return resolvedTarget;
}
var SKIP_DIRS = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".nuxt",
  "__pycache__",
  ".venv",
  "venv",
  "target"
]);
var MAX_FILES = 3e3;
var MAX_FILE_BYTES = 512 * 1024;
var MAX_TOTAL_BYTES = 45 * 1024 * 1024;
function isProbablyBinary(buf) {
  const checkLen = Math.min(buf.length, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}
async function collectWorkspaceFromDirectory(targetDir, options = {}) {
  const maxFiles = options.maxFiles ?? MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? MAX_TOTAL_BYTES;
  const files = {};
  const folders = /* @__PURE__ */ new Set();
  let fileCount = 0;
  let totalBytes = 0;
  let skippedCount = 0;
  const queue = [{ dir: targetDir, prefix: "" }];
  while (queue.length > 0) {
    const current = queue.shift();
    const entries = await fs2.readdir(current.dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const childDirs = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relPath = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      const fullPath = resolveConfinedPath(targetDir, relPath);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        folders.add(relPath);
        if (fileCount < maxFiles) {
          childDirs.push({ dir: fullPath, prefix: relPath });
        }
      } else if (entry.isFile()) {
        if (fileCount >= maxFiles) {
          skippedCount++;
          continue;
        }
        const stat = await fs2.stat(fullPath);
        if (stat.size > maxFileBytes || totalBytes + stat.size > maxTotalBytes) {
          skippedCount++;
          continue;
        }
        const buf = await fs2.readFile(fullPath);
        if (isProbablyBinary(buf)) {
          skippedCount++;
          continue;
        }
        const text = buf.toString("utf8");
        totalBytes += stat.size;
        files[relPath] = {
          path: relPath,
          content: text,
          originalContent: text,
          language: detectLanguageFromPath(relPath),
          lastModified: stat.mtimeMs || Date.now()
        };
        fileCount++;
      }
    }
    if (fileCount < maxFiles) {
      for (const sub of childDirs) {
        queue.push(sub);
      }
    }
  }
  return {
    files,
    folders: Array.from(folders).sort(),
    skippedCount
  };
}
async function createGitCredentialArgsAndEnv(tempRoot, token) {
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (!cleanToken) {
    return {
      gitPrefixArgs: [],
      env: buildSanitizedChildEnv(tempRoot)
    };
  }
  if (/[\r\n]/.test(cleanToken)) {
    throw new Error("Invalid GitHub token format.");
  }
  const helperPath = path2.join(tempRoot, "git-cred-helper.sh");
  await fs2.writeFile(
    helperPath,
    '#!/bin/sh\nprintf "username=x-access-token\\npassword=%s\\n" "$HCE_GIT_TOKEN"\n',
    { mode: 448 }
  );
  return {
    gitPrefixArgs: ["-c", `credential.helper=${helperPath}`],
    env: buildSanitizedChildEnv(tempRoot, { HCE_GIT_TOKEN: cleanToken })
  };
}
async function listGitHubRepositories(token) {
  const cleanToken = token.trim();
  if (!cleanToken || /[\r\n]/.test(cleanToken)) {
    throw new Error("Please sign in with a valid GitHub token to list repositories.");
  }
  const res = await fetch(
    "https://api.github.com/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member",
    {
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${cleanToken}`,
        "User-Agent": "Hafiz-Code-Editor"
      },
      signal: AbortSignal.timeout(1e4)
    }
  );
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error("GitHub token rejected or missing repo permission.");
    }
    throw new Error(`Failed to fetch GitHub repositories (${res.status}).`);
  }
  const raw = await res.json();
  return raw.filter((r) => typeof r.full_name === "string" && typeof r.html_url === "string").map((r) => ({
    fullName: r.full_name,
    name: r.name || r.full_name.split("/")[1] || r.full_name,
    cloneUrl: r.clone_url || `${r.html_url}.git`,
    htmlUrl: r.html_url,
    defaultBranch: r.default_branch || "main",
    private: Boolean(r.private),
    description: r.description || "",
    updatedAt: r.updated_at || ""
  }));
}
async function cloneGitHubRepository(rawUrl, rawBranch, token) {
  const parsed = parseGitHubRepoUrl(rawUrl, rawBranch);
  const tempRoot = await fs2.mkdtemp(path2.join(os.tmpdir(), "hce-clone-"));
  const targetDir = path2.join(tempRoot, parsed.repo);
  try {
    const { gitPrefixArgs, env } = await createGitCredentialArgsAndEnv(tempRoot, token);
    const gitArgs = [...gitPrefixArgs, "clone", "--depth", "20"];
    if (parsed.branch) {
      gitArgs.push("--branch", parsed.branch);
    }
    gitArgs.push("--", parsed.cloneUrl, targetDir);
    await execFileAsync("git", gitArgs, {
      timeout: 45e3,
      maxBuffer: 8 * 1024 * 1024,
      env
    });
    let detectedBranch = parsed.branch ?? "main";
    let headCommit = "";
    let headMessage = "";
    let branches = [];
    const recentCommits = [];
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", targetDir, "rev-parse", "--abbrev-ref", "HEAD"],
        { timeout: 5e3 }
      );
      if (stdout.trim()) detectedBranch = stdout.trim();
    } catch {
    }
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", targetDir, "branch", "-r", "--format=%(refname:short)"],
        { timeout: 5e3 }
      );
      branches = stdout.split("\n").map((line) => line.trim().replace(/^origin\//, "")).filter((b) => b && b !== "HEAD");
    } catch {
      branches = [detectedBranch];
    }
    if (!branches.includes(detectedBranch)) {
      branches.unshift(detectedBranch);
    }
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", targetDir, "log", "-n", "20", "--format=%h%x1f%ct%x1f%s"],
        { timeout: 5e3 }
      );
      for (const line of stdout.trim().split("\n")) {
        if (!line.trim()) continue;
        const [hash = "", unixSec = "", message = ""] = line.split("");
        const tsNum = Number(unixSec);
        recentCommits.push({
          hash: hash.trim(),
          message: message.trim(),
          timestamp: Number.isFinite(tsNum) && tsNum > 0 ? tsNum * 1e3 : Date.now()
        });
      }
      if (recentCommits.length > 0) {
        headCommit = recentCommits[0].hash;
        headMessage = recentCommits[0].message;
      }
    } catch {
    }
    const { files, folders, skippedCount } = await collectWorkspaceFromDirectory(targetDir);
    return {
      workspaceName: parsed.repo,
      repoUrl: parsed.repoWebUrl,
      branch: detectedBranch,
      branches: Array.from(new Set(branches)),
      headCommit,
      headMessage,
      recentCommits,
      files,
      folders: Array.from(folders).sort(),
      skippedCount
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = token ? rawMsg.split(token).join("[REDACTED]") : rawMsg;
    if (sanitized.includes("Repository not found") || sanitized.includes("could not read Username") || sanitized.includes("Authentication failed") || sanitized.includes("403")) {
      throw new Error(
        `Unable to access "${parsed.owner}/${parsed.repo}". Verify the repository URL/branch exists, or provide a GitHub Personal Access Token if it is private.`
      );
    }
    throw new Error(`Git clone failed: ${sanitized}`);
  } finally {
    await fs2.rm(tempRoot, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function pullGitHubRepository(params) {
  const remote = await cloneGitHubRepository(params.repoUrl, params.branch, params.token);
  const updatedFiles = [];
  const deletedPaths = [];
  const skippedConflicts = [];
  let unchangedCount = 0;
  for (const [relPath, remoteFile] of Object.entries(remote.files)) {
    const localFile = params.existingFiles[relPath];
    if (!localFile) {
      updatedFiles.push(remoteFile);
      continue;
    }
    const isLocallyDirty = localFile.content !== localFile.originalContent;
    if (localFile.content === remoteFile.content) {
      if (localFile.originalContent !== remoteFile.content) {
        updatedFiles.push(remoteFile);
      } else {
        unchangedCount++;
      }
      continue;
    }
    if (isLocallyDirty) {
      skippedConflicts.push(relPath);
    } else {
      updatedFiles.push(remoteFile);
    }
  }
  for (const [relPath, localFile] of Object.entries(params.existingFiles)) {
    if (!remote.files[relPath]) {
      if (localFile.content === localFile.originalContent) {
        deletedPaths.push(relPath);
      } else {
        skippedConflicts.push(relPath);
      }
    }
  }
  return {
    repoUrl: remote.repoUrl,
    branch: remote.branch,
    headCommit: remote.headCommit,
    headMessage: remote.headMessage,
    updatedFiles,
    deletedPaths,
    createdFolders: remote.folders,
    skippedConflicts,
    unchangedCount
  };
}
async function verifyGitHubToken(token) {
  const cleanToken = token.trim();
  if (!cleanToken || /[\r\n]/.test(cleanToken)) {
    throw new Error("Please enter a valid GitHub access token.");
  }
  const res = await fetch("https://api.github.com/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${cleanToken}`,
      "User-Agent": "Hafiz-Code-Editor"
    }
  });
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) {
      throw new Error("Invalid or expired GitHub token. Please check your token permissions (repo scope).");
    }
    throw new Error(`GitHub authentication failed (${res.status}).`);
  }
  const user = await res.json();
  if (!user.login) {
    throw new Error("Could not retrieve GitHub user profile.");
  }
  let email = user.email || "";
  if (!email) {
    try {
      const emailRes = await fetch("https://api.github.com/user/emails", {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${cleanToken}`,
          "User-Agent": "Hafiz-Code-Editor"
        }
      });
      if (emailRes.ok) {
        const emails = await emailRes.json();
        email = emails.find((e) => e.primary)?.email || emails[0]?.email || "";
      }
    } catch {
    }
  }
  return {
    login: user.login,
    name: user.name || user.login,
    email: email || `${user.login}@users.noreply.github.com`,
    avatarUrl: user.avatar_url || ""
  };
}
async function pushGitHubRepository(params) {
  const cleanToken = (params.token || "").trim();
  if (!cleanToken) {
    throw new Error("Please sign in to GitHub first before pushing code.");
  }
  const commitMsg = (params.commitMessage || "").trim() || "Update workspace from Hafiz Code Editor";
  const parsed = parseGitHubRepoUrl(params.repoUrl, params.branch);
  const targetBranch = parsed.branch || "main";
  const tempRoot = await fs2.mkdtemp(path2.join(os.tmpdir(), "hce-push-"));
  const targetDir = path2.join(tempRoot, parsed.repo);
  try {
    const { gitPrefixArgs, env } = await createGitCredentialArgsAndEnv(tempRoot, cleanToken);
    let clonedExisting = false;
    try {
      const cloneArgs = [...gitPrefixArgs, "clone", "--depth", "1"];
      if (parsed.branch) {
        cloneArgs.push("--branch", parsed.branch, "--single-branch");
      }
      cloneArgs.push("--", parsed.cloneUrl, targetDir);
      await execFileAsync("git", cloneArgs, {
        timeout: 45e3,
        maxBuffer: 8 * 1024 * 1024,
        env
      });
      clonedExisting = true;
    } catch (cloneErr) {
      const msg = cloneErr instanceof Error ? cloneErr.message : String(cloneErr);
      if (msg.includes("Remote branch") || msg.includes("not found in upstream origin") || msg.includes("appears to have cloned an empty repository")) {
        await fs2.mkdir(targetDir, { recursive: true });
        await execFileAsync("git", ["-C", targetDir, "init"], { env });
        await execFileAsync("git", ["-C", targetDir, "checkout", "-b", targetBranch], { env });
        await execFileAsync("git", ["-C", targetDir, "remote", "add", "origin", parsed.cloneUrl], { env });
      } else {
        throw cloneErr;
      }
    }
    if (clonedExisting) {
      const existingEntries = await fs2.readdir(targetDir, { withFileTypes: true });
      for (const entry of existingEntries) {
        if (entry.name === ".git") continue;
        await fs2.rm(path2.join(targetDir, entry.name), { recursive: true, force: true });
      }
    }
    let writtenCount = 0;
    for (const f of params.files) {
      const cleanRel = f.path.replace(/^\/+/, "");
      if (!cleanRel || cleanRel.startsWith(".git/")) continue;
      const dest = resolveConfinedPath(targetDir, cleanRel);
      await fs2.mkdir(path2.dirname(dest), { recursive: true });
      await fs2.writeFile(dest, f.content, "utf8");
      writtenCount++;
    }
    const authorName = (params.authorName || "HCE User").replace(/[\r\n]/g, "");
    const authorEmail = (params.authorEmail || "user@users.noreply.github.com").replace(/[\r\n]/g, "");
    await execFileAsync("git", ["-C", targetDir, "config", "user.name", authorName], { env });
    await execFileAsync("git", ["-C", targetDir, "config", "user.email", authorEmail], { env });
    await execFileAsync("git", ["-C", targetDir, "add", "-A"], { env });
    const statusRes = await execFileAsync("git", ["-C", targetDir, "status", "--porcelain"], { env });
    const hasChanges = statusRes.stdout.trim().length > 0;
    if (!hasChanges && clonedExisting) {
      let headCommit2 = "";
      let headMessage2 = "";
      try {
        const { stdout } = await execFileAsync("git", ["-C", targetDir, "log", "-1", "--format=%h%n%s"], { env });
        const parts = stdout.trim().split("\n");
        headCommit2 = parts[0] ?? "";
        headMessage2 = parts[1] ?? "";
      } catch {
      }
      return {
        repoUrl: parsed.repoWebUrl,
        branch: targetBranch,
        headCommit: headCommit2,
        headMessage: headMessage2,
        filesPushed: 0,
        nothingToCommit: true
      };
    }
    await execFileAsync("git", ["-C", targetDir, "commit", "-m", commitMsg], { env });
    let activeBranch = targetBranch;
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["-C", targetDir, "rev-parse", "--abbrev-ref", "HEAD"],
        { env }
      );
      if (stdout.trim() && stdout.trim() !== "HEAD") {
        activeBranch = stdout.trim();
      }
    } catch {
    }
    await execFileAsync(
      "git",
      [...gitPrefixArgs, "-C", targetDir, "push", "-u", "origin", `HEAD:${activeBranch}`],
      {
        timeout: 45e3,
        maxBuffer: 8 * 1024 * 1024,
        env
      }
    );
    let headCommit = "";
    let headMessage = commitMsg;
    try {
      const { stdout } = await execFileAsync("git", ["-C", targetDir, "log", "-1", "--format=%h%n%s"], { env });
      const parts = stdout.trim().split("\n");
      headCommit = parts[0] ?? "";
      headMessage = parts[1] ?? commitMsg;
    } catch {
    }
    return {
      repoUrl: parsed.repoWebUrl,
      branch: activeBranch,
      headCommit,
      headMessage,
      filesPushed: writtenCount,
      nothingToCommit: false
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitized = cleanToken ? rawMsg.split(cleanToken).join("[REDACTED]") : rawMsg;
    if (sanitized.includes("Permission to") || sanitized.includes("403") || sanitized.includes("Authentication failed") || sanitized.includes("could not read Username")) {
      throw new Error(
        `Git push rejected: verify your signed-in GitHub account has write ("repo") permission to ${parsed.owner}/${parsed.repo}.`
      );
    }
    throw new Error(`Git push failed: ${sanitized}`);
  } finally {
    await fs2.rm(tempRoot, { recursive: true, force: true }).catch(() => void 0);
  }
}

// server/terminalRunner.ts
import { execFile as execFile3, spawn } from "node:child_process";
import crypto2 from "node:crypto";
import fs4 from "node:fs/promises";
import os2 from "node:os";
import path4 from "node:path";
import { promisify as promisify3 } from "node:util";

// server/toolchain.ts
import { execFile as execFile2 } from "node:child_process";
import fs3 from "node:fs/promises";
import path3 from "node:path";
import { promisify as promisify2 } from "node:util";
var execFileAsync2 = promisify2(execFile2);
var defaultFsProbe = {
  stat: (targetPath) => fs3.stat(targetPath),
  readdir: (dirPath) => fs3.readdir(dirPath)
};
function getEnvValueCI(env, key) {
  if (env[key] !== void 0) return env[key] ?? "";
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === lower && v !== void 0) {
      return v;
    }
  }
  return "";
}
function getPathModule(platform) {
  return platform === "win32" ? path3.win32 : path3.posix;
}
function isWindowsBatchFile(filePath) {
  return /\.(?:cmd|bat)$/i.test(filePath);
}
function isWindowsStoreStub(filePath, size, platform) {
  if (platform !== "win32") return false;
  return /\\Microsoft\\WindowsApps\\/i.test(filePath) && size === 0;
}
async function probeExecutableFile(candidate, platform, fsProbe) {
  try {
    const stat = await fsProbe.stat(candidate);
    if (!stat.isFile()) return { exists: false, stub: false };
    if (isWindowsStoreStub(candidate, stat.size, platform)) {
      return { exists: false, stub: true };
    }
    return { exists: true, stub: false };
  } catch {
    return { exists: false, stub: false };
  }
}
async function detectWorkspaceVenv(sandboxRoot, options = {}) {
  if (!sandboxRoot) return null;
  const platform = options.platform ?? process.platform;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const p = getPathModule(platform);
  for (const venvName of [".venv", "venv"]) {
    const venvDir = p.join(sandboxRoot, venvName);
    const binDir = platform === "win32" ? p.join(venvDir, "Scripts") : p.join(venvDir, "bin");
    const pythonCandidates = platform === "win32" ? [p.join(binDir, "python.exe"), p.join(binDir, "python3.exe")] : [p.join(binDir, "python3"), p.join(binDir, "python")];
    for (const pyCand of pythonCandidates) {
      const probed = await probeExecutableFile(pyCand, platform, fsProbe);
      if (probed.exists) {
        const pipCandidates = platform === "win32" ? [p.join(binDir, "pip.exe"), p.join(binDir, "pip3.exe")] : [p.join(binDir, "pip3"), p.join(binDir, "pip")];
        let pipBin;
        for (const pipCand of pipCandidates) {
          const pipProbe = await probeExecutableFile(pipCand, platform, fsProbe);
          if (pipProbe.exists) {
            pipBin = pipCand;
            break;
          }
        }
        return {
          venvName,
          venvDir,
          binDir,
          pythonBin: pyCand,
          pipBin
        };
      }
    }
  }
  return null;
}
async function getWindowsFallbackPythonDirs(env, fsProbe) {
  const winPath = path3.win32;
  const candidateDirs = [];
  const localAppData = getEnvValueCI(env, "LOCALAPPDATA");
  const programFiles = getEnvValueCI(env, "ProgramFiles") || "C:\\Program Files";
  const programW6432 = getEnvValueCI(env, "ProgramW6432");
  const userProfile = getEnvValueCI(env, "USERPROFILE");
  const programData = getEnvValueCI(env, "ProgramData") || "C:\\ProgramData";
  const winDir = getEnvValueCI(env, "WINDIR") || getEnvValueCI(env, "SystemRoot") || "C:\\Windows";
  const parentRoots = [
    localAppData ? winPath.join(localAppData, "Programs", "Python") : "",
    programFiles,
    programW6432 && programW6432 !== programFiles ? programW6432 : "",
    "C:\\"
  ].filter(Boolean);
  for (const parent of parentRoots) {
    try {
      const entries = await fsProbe.readdir?.(parent) ?? [];
      const pyDirs = entries.filter((name) => /^Python3\d+$/i.test(name)).sort((a, b) => b.localeCompare(a, void 0, { numeric: true }));
      for (const dirName of pyDirs) {
        const fullDir = winPath.join(parent, dirName);
        candidateDirs.push(fullDir);
        candidateDirs.push(winPath.join(fullDir, "Scripts"));
      }
    } catch {
    }
  }
  for (const ver of ["313", "312", "311", "310", "39"]) {
    if (localAppData) {
      candidateDirs.push(winPath.join(localAppData, "Programs", "Python", `Python${ver}`));
      candidateDirs.push(winPath.join(localAppData, "Programs", "Python", `Python${ver}`, "Scripts"));
    }
    candidateDirs.push(winPath.join(programFiles, `Python${ver}`));
    candidateDirs.push(`C:\\Python${ver}`);
  }
  if (userProfile) {
    candidateDirs.push(winPath.join(userProfile, "anaconda3"));
    candidateDirs.push(winPath.join(userProfile, "miniconda3"));
    candidateDirs.push(winPath.join(userProfile, "AppData", "Local", "anaconda3"));
    candidateDirs.push(winPath.join(userProfile, "AppData", "Local", "miniconda3"));
  }
  candidateDirs.push(winPath.join(programData, "Anaconda3"));
  candidateDirs.push(winPath.join(programData, "Miniconda3"));
  if (localAppData) {
    candidateDirs.push(winPath.join(localAppData, "Programs", "Python", "Launcher"));
  }
  candidateDirs.push(winDir);
  return candidateDirs;
}
async function searchDirsForCommand(names, dirs, extensions, platform, fsProbe) {
  const p = getPathModule(platform);
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const hasExt = Boolean(p.extname(name));
      const candidates = hasExt ? [p.join(dir, name)] : [
        p.join(dir, name),
        ...extensions.map((ext) => p.join(dir, `${name}${ext.toLowerCase()}`))
      ];
      for (const candidate of candidates) {
        const probed = await probeExecutableFile(candidate, platform, fsProbe);
        if (probed.exists) {
          return candidate;
        }
      }
    }
  }
  return null;
}
async function resolveExecutable(commandName, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const p = getPathModule(platform);
  const rawTrimmed = commandName.trim();
  if (!rawTrimmed || /[\0\r\n]/.test(rawTrimmed)) {
    return null;
  }
  const extList = platform === "win32" ? (getEnvValueCI(env, "PATHEXT") || ".EXE;.CMD;.BAT;.COM").split(";").map((e) => e.trim()).filter(Boolean) : [""];
  if (rawTrimmed.startsWith("./") || rawTrimmed.startsWith(".\\") || rawTrimmed.includes("/") || rawTrimmed.includes("\\")) {
    if (!options.sandboxRoot || !options.cwd) return null;
    const rel = rawTrimmed.replace(/\\/g, "/");
    if (path3.isAbsolute(rawTrimmed) || /^[A-Za-z]:/.test(rel)) return null;
    const base = p.resolve(options.sandboxRoot);
    const targetBase = p.resolve(options.cwd, rawTrimmed);
    if (targetBase !== base && !targetBase.startsWith(base + p.sep)) {
      return null;
    }
    const candidates = platform === "win32" && !p.extname(targetBase) ? [targetBase, ...extList.map((ext) => `${targetBase}${ext.toLowerCase()}`)] : [targetBase];
    for (const cand of candidates) {
      const probed = await probeExecutableFile(cand, platform, fsProbe);
      if (probed.exists) {
        return {
          resolvedPath: cand,
          isBatchScript: isWindowsBatchFile(cand),
          viaVenv: false,
          source: "workspace-binary"
        };
      }
    }
    return null;
  }
  const cmdLower = rawTrimmed.toLowerCase();
  if (options.sandboxRoot && (cmdLower === "python" || cmdLower === "python3" || cmdLower === "pip" || cmdLower === "pip3" || cmdLower === "pytest")) {
    const venv = await detectWorkspaceVenv(options.sandboxRoot, { platform, fsProbe });
    if (venv) {
      if (cmdLower === "python" || cmdLower === "python3") {
        return {
          resolvedPath: venv.pythonBin,
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`
        };
      }
      if (cmdLower === "pip" || cmdLower === "pip3") {
        if (venv.pipBin) {
          return {
            resolvedPath: venv.pipBin,
            isBatchScript: isWindowsBatchFile(venv.pipBin),
            viaVenv: true,
            source: `${venv.venvName}`
          };
        }
        return {
          resolvedPath: venv.pythonBin,
          prependArgs: ["-m", "pip"],
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`
        };
      }
      const venvTool = await searchDirsForCommand([rawTrimmed], [venv.binDir], extList, platform, fsProbe);
      if (venvTool) {
        return {
          resolvedPath: venvTool,
          isBatchScript: isWindowsBatchFile(venvTool),
          viaVenv: true,
          source: `${venv.venvName}`
        };
      }
      if (cmdLower === "pytest") {
        return {
          resolvedPath: venv.pythonBin,
          prependArgs: ["-m", "pytest"],
          isBatchScript: false,
          viaVenv: true,
          source: `${venv.venvName}`
        };
      }
    }
  }
  if (options.sandboxRoot) {
    const nodeBinDir = p.join(options.sandboxRoot, "node_modules", ".bin");
    const localNodeBin = await searchDirsForCommand(
      [rawTrimmed],
      [nodeBinDir],
      extList,
      platform,
      fsProbe
    );
    if (localNodeBin) {
      return {
        resolvedPath: localNodeBin,
        isBatchScript: isWindowsBatchFile(localNodeBin),
        viaVenv: false,
        source: "workspace-node-bin"
      };
    }
  }
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const rawPathEnv = getEnvValueCI(env, "PATH");
  const pathDirs = rawPathEnv.split(pathDelimiter).map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  const nameOrder = [rawTrimmed];
  if (cmdLower === "python3" && !nameOrder.includes("python")) nameOrder.push("python");
  if (cmdLower === "python" && !nameOrder.includes("python3")) nameOrder.push("python3");
  if (cmdLower === "pip3" && !nameOrder.includes("pip")) nameOrder.push("pip");
  if (cmdLower === "pip" && !nameOrder.includes("pip3")) nameOrder.push("pip3");
  const pathMatch = await searchDirsForCommand(nameOrder, pathDirs, extList, platform, fsProbe);
  if (pathMatch) {
    return {
      resolvedPath: pathMatch,
      isBatchScript: isWindowsBatchFile(pathMatch),
      viaVenv: false,
      source: "path"
    };
  }
  if (platform === "win32" && (cmdLower === "python" || cmdLower === "python3" || cmdLower === "pip" || cmdLower === "pip3" || cmdLower === "pytest")) {
    const winPyDirs = await getWindowsFallbackPythonDirs(env, fsProbe);
    const pyExe = await searchDirsForCommand(["python", "python3"], winPyDirs, extList, platform, fsProbe);
    if (pyExe) {
      if (cmdLower === "pip" || cmdLower === "pip3") {
        const directPip = await searchDirsForCommand(["pip", "pip3"], winPyDirs, extList, platform, fsProbe);
        if (directPip) {
          return {
            resolvedPath: directPip,
            isBatchScript: isWindowsBatchFile(directPip),
            viaVenv: false,
            source: "windows-python"
          };
        }
        return {
          resolvedPath: pyExe,
          prependArgs: ["-m", "pip"],
          isBatchScript: false,
          viaVenv: false,
          source: "windows-python-module"
        };
      }
      if (cmdLower === "pytest") {
        return {
          resolvedPath: pyExe,
          prependArgs: ["-m", "pytest"],
          isBatchScript: false,
          viaVenv: false,
          source: "windows-python-module"
        };
      }
      return {
        resolvedPath: pyExe,
        isBatchScript: false,
        viaVenv: false,
        source: "windows-python"
      };
    }
    const pyLauncher = await searchDirsForCommand(["py"], [...pathDirs, ...winPyDirs], extList, platform, fsProbe);
    if (pyLauncher) {
      if (cmdLower === "pip" || cmdLower === "pip3") {
        return {
          resolvedPath: pyLauncher,
          prependArgs: ["-3", "-m", "pip"],
          isBatchScript: false,
          viaVenv: false,
          source: "windows-py-launcher"
        };
      }
      if (cmdLower === "pytest") {
        return {
          resolvedPath: pyLauncher,
          prependArgs: ["-3", "-m", "pytest"],
          isBatchScript: false,
          viaVenv: false,
          source: "windows-py-launcher"
        };
      }
      return {
        resolvedPath: pyLauncher,
        prependArgs: ["-3"],
        isBatchScript: false,
        viaVenv: false,
        source: "windows-py-launcher"
      };
    }
  }
  if (cmdLower === "pip" || cmdLower === "pip3" || cmdLower === "pytest") {
    const pyResolved = await resolveExecutable("python3", options);
    if (pyResolved) {
      return {
        resolvedPath: pyResolved.resolvedPath,
        prependArgs: [...pyResolved.prependArgs ?? [], "-m", cmdLower === "pytest" ? "pytest" : "pip"],
        isBatchScript: pyResolved.isBatchScript,
        viaVenv: pyResolved.viaVenv,
        source: `${pyResolved.source}:module`
      };
    }
  }
  return null;
}
var WINDOWS_CMD_UNSAFE_CHARS = /[&|<>^%!\r\n\0]/;
function quoteCmdArg(arg) {
  if (WINDOWS_CMD_UNSAFE_CHARS.test(arg)) {
    throw new Error(`Argument "${arg}" contains disallowed Windows cmd metacharacters.`);
  }
  if (!arg) return '""';
  if (/[\s"]/.test(arg)) {
    return `"${arg.replace(/"/g, '\\"')}"`;
  }
  return arg;
}
async function buildSafeSpawnCommand(resolved, args, options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const fullArgs = [...resolved.prependArgs ?? [], ...args];
  if (platform === "win32" && resolved.isBatchScript) {
    const baseLower = path3.win32.basename(resolved.resolvedPath).toLowerCase();
    if (baseLower === "npm.cmd" || baseLower === "npx.cmd") {
      const binDir = path3.win32.dirname(resolved.resolvedPath);
      const cliName = baseLower === "npm.cmd" ? "npm-cli.js" : "npx-cli.js";
      const cliCandidate = path3.win32.join(binDir, "node_modules", "npm", "bin", cliName);
      const nodeCandidate = path3.win32.join(binDir, "node.exe");
      const [cliProbe, nodeProbe] = await Promise.all([
        probeExecutableFile(cliCandidate, platform, fsProbe),
        probeExecutableFile(nodeCandidate, platform, fsProbe)
      ]);
      if (cliProbe.exists) {
        return {
          command: nodeProbe.exists ? nodeCandidate : process.execPath,
          args: [cliCandidate, ...fullArgs],
          resolved
        };
      }
    }
    const comSpec = getEnvValueCI(env, "ComSpec") || "C:\\Windows\\System32\\cmd.exe";
    const cmdLine = [quoteCmdArg(resolved.resolvedPath), ...fullArgs.map(quoteCmdArg)].join(" ");
    return {
      command: comSpec,
      args: ["/d", "/s", "/c", `"${cmdLine}"`],
      windowsVerbatimArguments: true,
      resolved
    };
  }
  return {
    command: resolved.resolvedPath,
    args: fullArgs,
    resolved
  };
}
async function commandExistsOnHost(bin, options = {}) {
  const resolved = await resolveExecutable(bin, options);
  return resolved !== null;
}
async function readToolVersion(spec, versionFlag = "--version", sandboxRoot = process.cwd()) {
  try {
    const { stdout, stderr } = await execFileAsync2(spec.command, [...spec.args, versionFlag], {
      timeout: 3e3,
      windowsHide: true,
      env: buildSanitizedChildEnv(sandboxRoot)
    });
    const combined = `${stdout}
${stderr}`.trim();
    const firstLine = combined.split(/\r?\n/).find((l) => l.trim().length > 0);
    return firstLine?.trim().slice(0, 120);
  } catch {
    return void 0;
  }
}
async function detectInstalledToolchains(sandboxRoot) {
  const venv = await detectWorkspaceVenv(sandboxRoot);
  const probes = [
    { key: "python", bin: "python" },
    { key: "pip", bin: "pip" },
    { key: "node", bin: "node" },
    { key: "npm", bin: "npm" },
    { key: "git", bin: "git" },
    { key: "g++", bin: "g++" },
    { key: "clang++", bin: "clang++" },
    { key: "gcc", bin: "gcc" },
    { key: "javac", bin: "javac", flag: "-version" },
    { key: "java", bin: "java", flag: "-version" },
    { key: "tsc", bin: "tsc", flag: "-v" },
    { key: "gradle", bin: "gradle", flag: "-v" }
  ];
  const entries = await Promise.all(
    probes.map(async (item) => {
      const resolved = await resolveExecutable(item.bin, { sandboxRoot });
      if (!resolved) {
        return [item.key, { available: false }];
      }
      const spec = await buildSafeSpawnCommand(resolved, []);
      const version = await readToolVersion(spec, item.flag ?? "--version", sandboxRoot);
      return [
        item.key,
        {
          available: true,
          path: resolved.resolvedPath,
          version,
          viaVenv: resolved.viaVenv
        }
      ];
    })
  );
  return {
    platform: process.platform,
    venv,
    toolchains: Object.fromEntries(entries)
  };
}

// server/terminalRunner.ts
var execFileAsync3 = promisify3(execFile3);
var ALLOWED_BINARIES = /* @__PURE__ */ new Set([
  "python3",
  "python",
  "py",
  "node",
  "npm",
  "npx",
  "git",
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "find",
  "wc",
  "mkdir",
  "touch",
  "rm",
  "cp",
  "mv",
  "which",
  "where",
  "pytest",
  "pip",
  "pip3",
  "sort",
  "uniq",
  "date",
  "uname",
  "whoami",
  "printf",
  "tsc",
  "tsx",
  "vitest",
  "jest",
  "g++",
  "clang++",
  "gcc",
  "clang",
  "gradle",
  "javac",
  "java",
  "pyinstaller",
  "makensis"
]);
var TOOLCHAIN_AVAILABILITY_HINTS = {
  python: "Python interpreter was not found on this machine. Install Python 3 from https://www.python.org/downloads/ (or create a .venv in your workspace).",
  python3: "Python 3 interpreter was not found on this machine. Install Python 3 from https://www.python.org/downloads/ (or create a .venv in your workspace).",
  pip: "pip is not installed in the active Python environment. On Windows, run `python -m ensurepip --upgrade` or reinstall Python with pip selected.",
  pip3: "pip3 is not installed in the active Python environment. Try `python -m ensurepip --upgrade` or `python -m pip`.",
  "g++": "C++ compiler (g++) is not installed on this machine. Install MinGW-w64 / MSYS2 / GCC (Windows) or g++ / build-essential (Linux/macOS).",
  "clang++": "C++ compiler (clang++) is not installed on this machine.",
  gcc: "C compiler (gcc) is not installed on this machine.",
  javac: "Java JDK compiler (javac) is not installed on this machine. Install JDK 17+ to compile Java files.",
  java: "Java Runtime (java) is not installed on this machine.",
  gradle: 'Gradle / Android SDK is not installed on this host. Use `build_deliverable_package` with target "android-apk" to bundle an Android Gradle & GitHub Actions APK build kit, or install Android Studio + Gradle locally.',
  pyinstaller: 'PyInstaller is not installed on this host. Run `pip install pyinstaller` or use `build_deliverable_package` with target "desktop-python".',
  makensis: 'NSIS (makensis) is not installed on this host. Use `build_deliverable_package` with target "windows-exe" to generate an installer kit.'
};
var COMMAND_ALIASES = {
  dir: { cmd: "ls", prependArgs: ["-la"] },
  cls: { cmd: "clear" },
  type: { cmd: "cat" },
  del: { cmd: "rm", prependArgs: ["-f"] },
  erase: { cmd: "rm", prependArgs: ["-f"] },
  copy: { cmd: "cp", prependArgs: ["-r"] },
  move: { cmd: "mv" },
  ren: { cmd: "mv" },
  md: { cmd: "mkdir", prependArgs: ["-p"] },
  rmdir: { cmd: "rm", prependArgs: ["-rf"] },
  rd: { cmd: "rm", prependArgs: ["-rf"] },
  findstr: { cmd: "grep", prependArgs: ["-rn"] },
  "Get-ChildItem": { cmd: "ls", prependArgs: ["-la"] },
  gci: { cmd: "ls", prependArgs: ["-la"] },
  "Get-Content": { cmd: "cat" },
  gc: { cmd: "cat" },
  "Clear-Host": { cmd: "clear" },
  "Remove-Item": { cmd: "rm", prependArgs: ["-rf"] },
  ri: { cmd: "rm", prependArgs: ["-rf"] },
  "New-Item": { cmd: "touch" },
  ni: { cmd: "touch" },
  "Get-Location": { cmd: "pwd" },
  gl: { cmd: "pwd" },
  "Set-Location": { cmd: "cd" },
  sl: { cmd: "cd" },
  "Write-Output": { cmd: "echo" }
};
var SANDBOX_BASE_DIR = path4.join(os2.tmpdir(), "hce-terminal-sandboxes");
var SANDBOX_TTL_MS = 4 * 60 * 60 * 1e3;
var SYNC_MANIFEST_FILENAME = ".hce-sync-manifest.json";
var MAX_OUTPUT_BYTES = 1024 * 1024;
var activeTerminalProcesses = /* @__PURE__ */ new Map();
async function terminateProcessTree(entry) {
  entry.killRequested = true;
  const pid = entry.pid;
  if (!pid || pid <= 0) return;
  if (process.platform === "win32") {
    try {
      await execFileAsync3("taskkill", ["/PID", String(pid), "/T", "/F"], {
        timeout: 4e3,
        windowsHide: true
      });
      return;
    } catch {
      try {
        entry.child.kill("SIGTERM");
      } catch {
      }
    }
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      entry.child.kill("SIGTERM");
    } catch {
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  if (entry.child.exitCode === null && entry.child.signalCode === null) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      try {
        entry.child.kill("SIGKILL");
      } catch {
      }
    }
  }
}
async function killWorkspaceProcess(sessionId) {
  const entry = activeTerminalProcesses.get(sessionId);
  if (!entry) {
    return { killed: false };
  }
  const pid = entry.pid;
  await terminateProcessTree(entry);
  return { killed: true, pid };
}
async function killAllWorkspaceProcesses() {
  const entries = Array.from(activeTerminalProcesses.values());
  await Promise.all(entries.map((entry) => terminateProcessTree(entry)));
  activeTerminalProcesses.clear();
}
function resolveConfinedWorkspacePath(rootDir, relativePath) {
  const normalizedBase = path4.resolve(rootDir);
  if (/[\0\r\n]/.test(relativePath)) {
    throw new Error("Path contains invalid control characters.");
  }
  const normalizedRel = relativePath.replace(/\\/g, "/");
  if (path4.isAbsolute(relativePath) || normalizedRel.startsWith("/") || /^[A-Za-z]:/.test(normalizedRel)) {
    throw new Error(`Absolute paths outside project root are not allowed: ${relativePath}`);
  }
  const resolved = path4.resolve(normalizedBase, normalizedRel);
  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path4.sep)) {
    throw new Error(`Path escapes project root directory: ${relativePath}`);
  }
  return resolved;
}
async function assertRealPathWithinSandbox(realSandboxRoot, targetPath) {
  let cursor = path4.resolve(targetPath);
  while (true) {
    try {
      const stat = await fs4.lstat(cursor);
      if (stat.isSymbolicLink()) {
        throw new Error(`Symbolic links are blocked inside workspace sandbox: ${cursor}`);
      }
      const realCursor = await fs4.realpath(cursor);
      if (realCursor !== realSandboxRoot && !realCursor.startsWith(realSandboxRoot + path4.sep)) {
        throw new Error("Resolved path escapes sandbox boundary.");
      }
      return;
    } catch (err) {
      const code = err?.code;
      if (code === "ENOENT") {
        const parent = path4.dirname(cursor);
        if (parent === cursor) return;
        if (cursor === realSandboxRoot) return;
        cursor = parent;
        continue;
      }
      throw err;
    }
  }
}
var READ_ONLY_COMMANDS = /* @__PURE__ */ new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "grep",
  "find",
  "wc",
  "pwd",
  "tree",
  "which",
  "where",
  "date",
  "uname",
  "whoami",
  "printf",
  "sort",
  "uniq",
  "clear",
  "help",
  "env",
  "printenv"
]);
function classifyCommandSensitivity(rawCommand) {
  const segments = parseCommandSegments(rawCommand);
  if (segments.length === 0) {
    return { requiresApproval: false, reason: "" };
  }
  for (const seg of segments) {
    if (seg.redirectOut) {
      return {
        requiresApproval: true,
        reason: `Redirects output to workspace file "${seg.redirectOut.path}".`
      };
    }
    if (seg.cmd === "git") {
      const sub = (seg.args[0] ?? "").toLowerCase();
      const readOnlyGitSubs = /* @__PURE__ */ new Set(["", "--help", "status", "log", "diff", "remote"]);
      const isReadOnlyBranch = sub === "branch" && seg.args.slice(1).every((a) => a === "-a" || a === "-r" || a === "--list" || a === "-v" || a === "-vv");
      if (!readOnlyGitSubs.has(sub) && !isReadOnlyBranch) {
        return {
          requiresApproval: true,
          reason: `Git subcommand "git ${sub}" modifies repository or remote state.`
        };
      }
      continue;
    }
    if (!READ_ONLY_COMMANDS.has(seg.cmd)) {
      return {
        requiresApproval: true,
        reason: `Command "${seg.cmd}" executes runtime scripts, modifies files, or installs packages.`
      };
    }
  }
  return { requiresApproval: false, reason: "Read-only inspection command." };
}
function tokenizeCommandArgs(segment) {
  const tokens = [];
  let current = "";
  let quote = null;
  let escaping = false;
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      const next = segment[i + 1];
      if (next && /[A-Za-z0-9_.]/.test(next)) {
        current += "/";
        continue;
      }
      escaping = true;
      continue;
    }
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    if (ch === ">" && segment[i + 1] === ">" || ch === ">") {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      if (segment[i + 1] === ">") {
        tokens.push(">>");
        i++;
      } else {
        tokens.push(">");
      }
      continue;
    }
    current += ch;
  }
  if (quote) {
    throw new Error("Unterminated quote in command.");
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}
function parseCommandSegments(rawCommand) {
  const trimmed = rawCommand.trim();
  if (!trimmed) return [];
  const segments = [];
  let buf = "";
  let quote = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (quote) {
      if (ch === quote && trimmed[i - 1] !== "\\") quote = null;
      buf += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === "&" && trimmed[i + 1] === "&") {
      if (buf.trim()) segments.push(buf.trim());
      buf = "";
      i++;
      continue;
    }
    if (ch === ";") {
      if (buf.trim()) segments.push(buf.trim());
      buf = "";
      continue;
    }
    if (ch === "|" || ch === "`") {
      throw new Error(`Unsupported shell operator "${ch}". Use simple commands, ";", or "&&" chaining.`);
    }
    buf += ch;
  }
  if (buf.trim()) segments.push(buf.trim());
  return segments.map((seg) => {
    const tokens = tokenizeCommandArgs(seg);
    if (tokens.length === 0) {
      throw new Error("Empty command segment.");
    }
    let redirectOut;
    const cleanTokens = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] === ">" || tokens[i] === ">>") {
        const target = tokens[i + 1];
        if (!target) throw new Error("Missing output file after redirection.");
        redirectOut = { path: target, append: tokens[i] === ">>" };
        i++;
      } else {
        cleanTokens.push(tokens[i]);
      }
    }
    const [rawCmd, ...rawArgs] = cleanTokens;
    if (!rawCmd) throw new Error("Missing command name.");
    const alias = COMMAND_ALIASES[rawCmd] ?? COMMAND_ALIASES[rawCmd.toLowerCase()];
    if (alias) {
      return {
        cmd: alias.cmd,
        args: [...alias.prependArgs ?? [], ...rawArgs],
        redirectOut
      };
    }
    return { cmd: rawCmd, args: rawArgs, redirectOut };
  });
}
var SAFE_PYTHON_MODULES = /* @__PURE__ */ new Set([
  "unittest",
  "py_compile",
  "doctest",
  "pytest",
  "json.tool",
  "venv",
  "pip",
  "ensurepip"
]);
function validateGitArgsForSandbox(args) {
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-C" || a === "-c" || a.startsWith("--upload-pack") || a.startsWith("--exec") || a.startsWith("--git-dir") || a.startsWith("--work-tree") || a.startsWith("--config") || a.startsWith("--receive-pack")) {
      throw new Error(`Restricted git flag "${a}" is disabled for workspace safety.`);
    }
  }
}
function isWorkspaceCompiledBinaryInvocation(cmd) {
  const normalized = cmd.replace(/\\/g, "/");
  return normalized.startsWith("./") || normalized.startsWith(".hce-bin/");
}
function validateArgsForSandbox(cmd, args, sandboxRoot, cwdDir) {
  if (cmd === "find" && args.some(
    (a) => ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fls", "-fprint", "-fprint0", "-fprintf"].includes(a)
  )) {
    throw new Error("Destructive or command-executing find flags are disabled for workspace safety.");
  }
  if (cmd === "git") {
    validateGitArgsForSandbox(args);
  }
  if (cmd === "python3" || cmd === "python" || cmd === "py") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-c" || arg === "--command" || arg === "-i" || arg === "--interactive" || arg === "-" || /^-[A-Za-z]*[ci]/.test(arg) || arg.startsWith("--command=")) {
        throw new Error(
          `Inline or interactive Python execution flag "${arg}" is blocked. Write code to a workspace .py file and run python <file.py> instead.`
        );
      }
      if (arg === "-m" || arg.startsWith("-m")) {
        const modName = arg === "-m" ? args[i + 1] ?? "" : arg.slice(2);
        if (!SAFE_PYTHON_MODULES.has(modName)) {
          throw new Error(
            `Python module "-m ${modName}" is not in the sandbox allowlist (${Array.from(SAFE_PYTHON_MODULES).join(", ")}).`
          );
        }
      }
    }
  }
  if (cmd === "node") {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (arg === "-e" || arg === "--eval" || arg.startsWith("--eval=") || arg === "-p" || arg === "--print" || arg.startsWith("--print=") || arg === "-i" || arg === "--interactive" || arg === "-" || arg === "-r" || arg === "--require" || arg.startsWith("--require=") || arg === "--import" || arg.startsWith("--import=") || arg === "--loader" || arg.startsWith("--loader=") || arg === "--experimental-loader" || arg.startsWith("--experimental-loader=") || arg === "--input-type" || arg.startsWith("--input-type=") || /^-[A-Za-z]*[epri]/.test(arg)) {
        throw new Error(
          `Inline or module-preload Node.js flag "${arg}" is blocked. Write code to a workspace .js file and run node <file.js> instead.`
        );
      }
    }
  }
  const isPipCmd = cmd === "pip" || cmd === "pip3" || (cmd === "python" || cmd === "python3") && args[0] === "-m" && args[1] === "pip";
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("-")) {
      const eqIdx = arg.indexOf("=");
      if (eqIdx !== -1) {
        const flagValue = arg.slice(eqIdx + 1);
        if (flagValue && (flagValue.includes("/") || flagValue.includes("\\") || flagValue.includes(".."))) {
          validatePathTokenInSandbox(flagValue, sandboxRoot, cwdDir);
        }
      }
      continue;
    }
    if (isPipCmd && !arg.includes("/") && !arg.includes("\\") && !arg.includes("..")) {
      continue;
    }
    validatePathTokenInSandbox(arg, sandboxRoot, cwdDir);
  }
}
function validatePathTokenInSandbox(token, sandboxRoot, cwdDir) {
  const normalizedTok = token.replace(/\\/g, "/");
  if (path4.isAbsolute(token) || normalizedTok.startsWith("/") || /^[A-Za-z]:/.test(normalizedTok)) {
    throw new Error(`Absolute path "${token}" is outside the project root directory.`);
  }
  if (normalizedTok.includes("..")) {
    const resolved = path4.resolve(cwdDir, normalizedTok);
    const base = path4.resolve(sandboxRoot);
    if (resolved !== base && !resolved.startsWith(base + path4.sep)) {
      throw new Error(`Path "${token}" escapes the project root directory.`);
    }
  }
}
var SKIP_SYNC_DIRS = /* @__PURE__ */ new Set([".git", "node_modules", "__pycache__", ".venv", "venv", ".hce-bin"]);
async function snapshotSandboxFiles(rootDir) {
  const map = /* @__PURE__ */ new Map();
  async function walk(dir, prefix) {
    const entries = await fs4.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (entry.name === SYNC_MANIFEST_FILENAME) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = resolveConfinedWorkspacePath(rootDir, rel);
      if (entry.isDirectory()) {
        if (SKIP_SYNC_DIRS.has(entry.name)) continue;
        await walk(full, rel);
      } else if (entry.isFile()) {
        const stat = await fs4.stat(full);
        if (stat.size > 512 * 1024) continue;
        const buf = await fs4.readFile(full);
        if (buf.subarray(0, 2048).includes(0)) continue;
        map.set(rel, buf.toString("utf8"));
      }
    }
  }
  await walk(rootDir, "");
  return map;
}
async function buildDirectoryTree(dir, prefix = "") {
  const entries = await fs4.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const visible = entries.filter((e) => !SKIP_SYNC_DIRS.has(e.name) && e.name !== SYNC_MANIFEST_FILENAME);
  const lines = [];
  for (let i = 0; i < visible.length; i++) {
    const entry = visible[i];
    const isLast = i === visible.length - 1;
    const connector = isLast ? "\u2514\u2500\u2500 " : "\u251C\u2500\u2500 ";
    const childPrefix = prefix + (isLast ? "    " : "\u2502   ");
    lines.push(`${prefix}${connector}${entry.name}${entry.isDirectory() ? "/" : ""}`);
    if (entry.isDirectory()) {
      const sub = await buildDirectoryTree(path4.join(dir, entry.name), childPrefix);
      lines.push(...sub);
    }
  }
  return lines;
}
async function pruneOldSandboxes() {
  try {
    const entries = await fs4.readdir(SANDBOX_BASE_DIR, { withFileTypes: true });
    const cutoff = Date.now() - SANDBOX_TTL_MS;
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = path4.join(SANDBOX_BASE_DIR, entry.name);
      try {
        const stat = await fs4.stat(dirPath);
        if (stat.mtimeMs < cutoff) {
          await fs4.rm(dirPath, { recursive: true, force: true }).catch(() => void 0);
        }
      } catch {
      }
    }
  } catch {
  }
}
async function syncWorkspaceFilesToPersistentSandbox(params) {
  await fs4.mkdir(params.sandboxRoot, { recursive: true });
  const realSandboxRoot = await fs4.realpath(params.sandboxRoot);
  const manifestPath = path4.join(params.sandboxParent, SYNC_MANIFEST_FILENAME);
  let prevSynced = /* @__PURE__ */ new Set();
  try {
    const rawManifest = await fs4.readFile(manifestPath, "utf8");
    const parsed = JSON.parse(rawManifest);
    if (Array.isArray(parsed.files)) {
      prevSynced = new Set(parsed.files.filter((x) => typeof x === "string"));
    }
  } catch {
    prevSynced = /* @__PURE__ */ new Set();
  }
  const originalMap = /* @__PURE__ */ new Map();
  const nextSynced = /* @__PURE__ */ new Set();
  for (const f of params.files) {
    if (!f.path || f.content.length > 1e6) continue;
    const checkedPath = validateWorkspaceRelativePath(f.path);
    if (!checkedPath.ok) {
      throw new Error(checkedPath.error);
    }
    const full = resolveConfinedWorkspacePath(params.sandboxRoot, checkedPath.path);
    await assertRealPathWithinSandbox(realSandboxRoot, full);
    await fs4.mkdir(path4.dirname(full), { recursive: true });
    await fs4.writeFile(full, f.content, "utf8");
    originalMap.set(checkedPath.path, f.content);
    nextSynced.add(checkedPath.path);
  }
  for (const oldRel of prevSynced) {
    if (!nextSynced.has(oldRel)) {
      try {
        const checkedOld = validateWorkspaceRelativePath(oldRel);
        if (checkedOld.ok) {
          const oldAbs = resolveConfinedWorkspacePath(params.sandboxRoot, checkedOld.path);
          await assertRealPathWithinSandbox(realSandboxRoot, oldAbs);
          await fs4.rm(oldAbs, { force: true }).catch(() => void 0);
        }
      } catch {
      }
    }
  }
  for (const folder of params.folders) {
    const checkedFolder = validateWorkspaceRelativePath(folder, { allowEmpty: true });
    if (!checkedFolder.ok) {
      throw new Error(checkedFolder.error);
    }
    if (!checkedFolder.path) continue;
    const full = resolveConfinedWorkspacePath(params.sandboxRoot, checkedFolder.path);
    await assertRealPathWithinSandbox(realSandboxRoot, full);
    await fs4.mkdir(full, { recursive: true });
  }
  await fs4.writeFile(
    manifestPath,
    JSON.stringify({ updatedAt: Date.now(), files: Array.from(nextSynced) }),
    "utf8"
  );
  return originalMap;
}
async function runBuiltinFileCommandFallback(params) {
  const { cmd, args, realSandboxRoot, currentAbsCwd } = params;
  if (cmd === "ls") {
    const flags = args.filter((a) => a.startsWith("-")).join("");
    const targetArg = args.find((a) => !a.startsWith("-")) ?? ".";
    const targetAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, targetArg)) || "."
    );
    await assertRealPathWithinSandbox(realSandboxRoot, targetAbs);
    const entries = await fs4.readdir(targetAbs, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const showAll = flags.includes("a");
    const visible = entries.filter((e) => showAll || !e.name.startsWith("."));
    if (flags.includes("l")) {
      const lines = await Promise.all(
        visible.map(async (e) => {
          const st = await fs4.stat(path4.join(targetAbs, e.name)).catch(() => null);
          const typeChar = e.isDirectory() ? "d" : "-";
          const sizeStr = String(st?.size ?? 0).padStart(8, " ");
          return `${typeChar}rwxr-xr-x ${sizeStr} ${e.name}${e.isDirectory() ? "/" : ""}`;
        })
      );
      return { handled: true, stdout: lines.join("\n"), stderr: "", exitCode: 0 };
    }
    return {
      handled: true,
      stdout: visible.map((e) => `${e.name}${e.isDirectory() ? "/" : ""}`).join("  "),
      stderr: "",
      exitCode: 0
    };
  }
  if (cmd === "cat") {
    const files = args.filter((a) => !a.startsWith("-"));
    if (files.length === 0) {
      return { handled: true, stdout: "", stderr: "cat: missing file operand", exitCode: 1 };
    }
    const out = [];
    for (const f of files) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, f))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      out.push(await fs4.readFile(abs, "utf8"));
    }
    return { handled: true, stdout: out.join("\n"), stderr: "", exitCode: 0 };
  }
  if (cmd === "mkdir") {
    const dirs = args.filter((a) => !a.startsWith("-"));
    for (const d of dirs) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, d))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs4.mkdir(abs, { recursive: true });
    }
    return { handled: true, stdout: "", stderr: "", exitCode: 0 };
  }
  if (cmd === "touch") {
    const files = args.filter((a) => !a.startsWith("-"));
    for (const f of files) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, f))
      );
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs4.mkdir(path4.dirname(abs), { recursive: true });
      try {
        await fs4.access(abs);
        const now = /* @__PURE__ */ new Date();
        await fs4.utimes(abs, now, now);
      } catch {
        await fs4.writeFile(abs, "", "utf8");
      }
    }
    return { handled: true, stdout: "", stderr: "", exitCode: 0 };
  }
  if (cmd === "rm") {
    const recursive = args.some((a) => a.startsWith("-") && (a.includes("r") || a.includes("R")));
    const force = args.some((a) => a.startsWith("-") && a.includes("f"));
    const targets = args.filter((a) => !a.startsWith("-"));
    for (const t of targets) {
      const abs = resolveConfinedWorkspacePath(
        params.sandboxRoot,
        path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, t))
      );
      if (abs === path4.resolve(params.sandboxRoot)) {
        return { handled: true, stdout: "", stderr: "rm: refusing to delete project root", exitCode: 1 };
      }
      await assertRealPathWithinSandbox(realSandboxRoot, abs);
      await fs4.rm(abs, { recursive, force });
    }
    return { handled: true, stdout: "", stderr: "", exitCode: 0 };
  }
  if (cmd === "mv" || cmd === "cp") {
    const positional = args.filter((a) => !a.startsWith("-"));
    if (positional.length < 2) {
      return { handled: true, stdout: "", stderr: `${cmd}: missing source or destination`, exitCode: 1 };
    }
    const srcAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, positional[0]))
    );
    const dstAbs = resolveConfinedWorkspacePath(
      params.sandboxRoot,
      path4.relative(params.sandboxRoot, path4.resolve(currentAbsCwd, positional[1]))
    );
    await assertRealPathWithinSandbox(realSandboxRoot, srcAbs);
    await assertRealPathWithinSandbox(realSandboxRoot, dstAbs);
    await fs4.mkdir(path4.dirname(dstAbs), { recursive: true });
    if (cmd === "mv") {
      await fs4.rename(srcAbs, dstAbs);
    } else {
      await fs4.cp(srcAbs, dstAbs, { recursive: true });
    }
    return { handled: true, stdout: "", stderr: "", exitCode: 0 };
  }
  return { handled: false, stdout: "", stderr: "", exitCode: 127 };
}
async function spawnStreamedSegment(params) {
  return new Promise((resolve) => {
    const child = spawn(params.command, params.args, {
      cwd: params.cwd,
      env: params.env,
      windowsHide: true,
      windowsVerbatimArguments: params.windowsVerbatimArguments,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    const entry = {
      child,
      pid: child.pid ?? 0,
      killRequested: false,
      startedAt: Date.now()
    };
    activeTerminalProcesses.set(params.sessionId, entry);
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutBuf = "";
    let stderrBuf = "";
    let outputTruncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void terminateProcessTree(entry);
    }, params.timeoutMs);
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stdoutBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stdoutBytes;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining).toString("utf8") : text;
        stdoutBytes += Buffer.byteLength(slice, "utf8");
        stdoutBuf += slice;
        if (!params.captureOnlyStdout) {
          params.onStdout?.(slice);
        }
      } else if (!outputTruncated) {
        outputTruncated = true;
        const notice = "\n[Output truncated at 1 MB limit]";
        stderrBuf += notice;
        params.onStderr?.(notice);
      }
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString("utf8");
      if (stderrBytes < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - stderrBytes;
        const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining).toString("utf8") : text;
        stderrBytes += Buffer.byteLength(slice, "utf8");
        stderrBuf += slice;
        params.onStderr?.(slice);
      }
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      activeTerminalProcesses.delete(params.sessionId);
      const errMsg = err.message || "Process spawn failed.";
      params.onStderr?.(errMsg);
      resolve({
        stdout: stdoutBuf,
        stderr: stderrBuf ? `${stderrBuf}
${errMsg}` : errMsg,
        exitCode: 1,
        killed: entry.killRequested,
        timedOut
      });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      activeTerminalProcesses.delete(params.sessionId);
      if (timedOut) {
        const msg = `
Process timed out after ${Math.round(params.timeoutMs / 1e3)}s.`;
        stderrBuf += msg;
        params.onStderr?.(msg);
      } else if (entry.killRequested) {
        const msg = "\nProcess stopped by user (SIGINT/SIGTERM).";
        stderrBuf += msg;
        params.onStderr?.(msg);
      }
      const normalizedExit = typeof code === "number" ? code : entry.killRequested ? 130 : timedOut ? 124 : signal ? 1 : 0;
      resolve({
        stdout: stdoutBuf,
        stderr: stderrBuf,
        exitCode: normalizedExit,
        killed: entry.killRequested,
        timedOut
      });
    });
  });
}
async function runWorkspaceCommand(params) {
  const segments = parseCommandSegments(params.command);
  if (segments.length === 0) {
    return {
      stdout: "",
      stderr: "",
      exitCode: 0,
      newCwd: params.cwd,
      updatedFiles: [],
      deletedPaths: [],
      createdFolders: []
    };
  }
  void pruneOldSandboxes();
  const safeProjectName = (params.workspaceName || "workspace").replace(/[^A-Za-z0-9._-]/g, "_") || "workspace";
  const sessionHash = crypto2.createHash("sha256").update(params.sessionId || "default").digest("hex").slice(0, 16);
  const sandboxParent = path4.join(SANDBOX_BASE_DIR, sessionHash);
  const sandboxRoot = path4.join(sandboxParent, safeProjectName);
  const originalMap = await syncWorkspaceFilesToPersistentSandbox({
    sandboxParent,
    sandboxRoot,
    files: params.files,
    folders: params.folders
  });
  const realSandboxRoot = await fs4.realpath(sandboxRoot);
  const checkedCwd = validateWorkspaceRelativePath(params.cwd || "", {
    allowEmpty: true,
    allowDotDir: true
  });
  if (!checkedCwd.ok) {
    throw new Error(checkedCwd.error);
  }
  let currentRelCwd = checkedCwd.path;
  if (currentRelCwd) {
    const checkDir = resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd);
    await assertRealPathWithinSandbox(realSandboxRoot, checkDir);
    await fs4.mkdir(checkDir, { recursive: true });
  }
  const stdoutChunks = [];
  const stderrChunks = [];
  let exitCode = 0;
  let shouldClear = false;
  let processKilled = false;
  let processTimedOut = false;
  let clonedWorkspace;
  let gitStatusUpdate;
  const stagedSet = new Set(params.gitContext?.stagedPaths ?? []);
  let stageTouched = false;
  let gitCommitCreated;
  let activeBranch = params.gitContext?.branch || "main";
  let lastCommitMessage = params.gitContext?.commits?.[0]?.message || "";
  const emitStdout = (text) => {
    if (!text) return;
    const clean = text.replace(/\n$/, "");
    stdoutChunks.push(clean);
    params.callbacks?.onStdout?.(text);
  };
  const emitStderr = (text) => {
    if (!text) return;
    const clean = text.replace(/\n$/, "");
    stderrChunks.push(clean);
    params.callbacks?.onStderr?.(text);
  };
  for (const seg of segments) {
    const currentAbsCwd = currentRelCwd ? resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd) : sandboxRoot;
    if (seg.cmd === "clear") {
      shouldClear = true;
      continue;
    }
    if (seg.cmd === "pwd") {
      const display = currentRelCwd ? `/${safeProjectName}/${currentRelCwd}` : `/${safeProjectName}`;
      emitStdout(`${display}
`);
      continue;
    }
    if (seg.cmd === "env" || seg.cmd === "printenv") {
      const venvInfo = await detectWorkspaceVenv(sandboxRoot);
      const lines = [
        `TERM_PROGRAM=HafizCodeEditor`,
        `TERM_PROGRAM_VERSION=1.0`,
        `SHELL=${process.platform === "win32" ? "hce-terminal" : "hce-bash"}`,
        `PWD=/${safeProjectName}${currentRelCwd ? `/${currentRelCwd}` : ""}`,
        `LANG=C.UTF-8`,
        venvInfo ? `VIRTUAL_ENV=${venvInfo.venvDir}` : ""
      ].filter(Boolean);
      emitStdout(`${lines.join("\n")}
`);
      continue;
    }
    if (seg.cmd === "which" || seg.cmd === "where") {
      const targets = seg.args.filter((a) => !a.startsWith("-"));
      if (targets.length === 0) {
        emitStderr(`${seg.cmd}: missing command name
`);
        exitCode = 1;
        break;
      }
      const foundPaths = [];
      let allFound = true;
      for (const t of targets) {
        const resolved = await resolveExecutable(t, { sandboxRoot, cwd: currentAbsCwd });
        if (resolved) {
          foundPaths.push(resolved.resolvedPath);
        } else {
          allFound = false;
          emitStderr(`${t}: not found
`);
        }
      }
      if (foundPaths.length > 0) {
        emitStdout(`${foundPaths.join("\n")}
`);
      }
      if (!allFound) {
        exitCode = 1;
        break;
      }
      continue;
    }
    if (seg.cmd === "tree") {
      const targetRel = seg.args[0] ? currentRelCwd ? `${currentRelCwd}/${seg.args[0]}` : seg.args[0] : currentRelCwd;
      const targetAbs = targetRel ? resolveConfinedWorkspacePath(sandboxRoot, targetRel) : sandboxRoot;
      await assertRealPathWithinSandbox(realSandboxRoot, targetAbs);
      const treeLines = await buildDirectoryTree(targetAbs);
      emitStdout(`${[targetRel || ".", ...treeLines].join("\n")}
`);
      continue;
    }
    if (seg.cmd === "echo") {
      const outText = seg.args.join(" ");
      if (seg.redirectOut) {
        const target = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, target);
        await fs4.mkdir(path4.dirname(target), { recursive: true });
        if (seg.redirectOut.append) {
          await fs4.appendFile(target, `${outText}
`, "utf8");
        } else {
          await fs4.writeFile(target, `${outText}
`, "utf8");
        }
      } else {
        emitStdout(`${outText}
`);
      }
      continue;
    }
    if (seg.cmd === "cd") {
      const target = seg.args[0] ?? "";
      if (!target || target === "~" || target === "/" || target === "\\") {
        currentRelCwd = "";
        continue;
      }
      const resolvedAbs = resolveConfinedWorkspacePath(
        sandboxRoot,
        currentRelCwd ? `${currentRelCwd}/${target}` : target
      );
      await assertRealPathWithinSandbox(realSandboxRoot, resolvedAbs);
      try {
        const stat = await fs4.stat(resolvedAbs);
        if (!stat.isDirectory()) {
          emitStderr(`cd: not a directory: ${target}
`);
          exitCode = 1;
          break;
        }
        currentRelCwd = path4.relative(sandboxRoot, resolvedAbs).replace(/\\/g, "/");
      } catch {
        emitStderr(`cd: no such file or directory: ${target}
`);
        exitCode = 1;
        break;
      }
      continue;
    }
    if (seg.cmd === "help") {
      emitStdout(
        `${[
          `Project Root: /${safeProjectName}`,
          "Supported commands (Cross-Platform Developer Terminal):",
          "  Runtimes:  python, python3, pip, pip3, pytest, node, npm, npx, tsc, tsx",
          "  Compilers: g++, clang++, gcc, javac, java",
          "  Git:       git status, git add, git reset, git commit, git push, git pull, git clone, git branch, git checkout, git log, git diff, git remote",
          "  Files:     ls / dir, tree, cat / type, grep / findstr, head, tail, wc, find, mkdir / md, touch, rm / del, cp / copy, mv / move, cd, pwd, echo, which / where, clear / cls"
        ].join("\n")}
`
      );
      continue;
    }
    if (seg.cmd === "git") {
      validateGitArgsForSandbox(seg.args);
      const sub = seg.args[0] ?? "";
      const origMap = params.gitContext?.originalContents ?? {};
      const currentFilesNow = await snapshotSandboxFiles(sandboxRoot);
      const changedPaths = Array.from(currentFilesNow.entries()).filter(([p, content]) => origMap[p] !== content).map(([p]) => p).sort();
      if (!sub || sub === "--help") {
        emitStdout(
          "usage: git <command> [<args>]\nCommands: clone, status, add, reset, commit, push, pull, branch, checkout, switch, log, diff, remote, init\n"
        );
        continue;
      }
      if (sub === "init") {
        emitStdout(`Initialized Git repository in /${safeProjectName}/.git/ (branch: ${activeBranch})
`);
        continue;
      }
      if (sub === "remote") {
        if (params.gitContext?.repoUrl) {
          if (seg.args.includes("-v")) {
            emitStdout(
              `origin  ${params.gitContext.repoUrl}.git (fetch)
origin  ${params.gitContext.repoUrl}.git (push)
`
            );
          } else {
            emitStdout("origin\n");
          }
        } else {
          emitStdout("(no remote configured \u2014 clone a GitHub repo or sign in via Accounts to push)\n");
        }
        continue;
      }
      if (sub === "branch") {
        const newName = seg.args[1];
        if (newName && !newName.startsWith("-")) {
          activeBranch = newName;
          if (params.gitContext?.repoUrl) {
            gitStatusUpdate = {
              repoUrl: params.gitContext.repoUrl,
              branch: activeBranch,
              headCommit: "",
              headMessage: ""
            };
          }
          emitStdout(`Created/selected branch '${activeBranch}'
`);
        } else {
          emitStdout(`* ${activeBranch}
`);
        }
        continue;
      }
      if (sub === "checkout" || sub === "switch") {
        const isNew = seg.args.includes("-b") || seg.args.includes("-c");
        const targetBranch = seg.args.filter((a, idx) => idx > 0 && !a.startsWith("-"))[0];
        if (!targetBranch) {
          emitStderr(`usage: git ${sub} ${isNew ? "-b " : ""}<branch>
`);
          exitCode = 1;
          break;
        }
        activeBranch = targetBranch;
        if (params.gitContext?.repoUrl) {
          gitStatusUpdate = {
            repoUrl: params.gitContext.repoUrl,
            branch: activeBranch,
            headCommit: "",
            headMessage: ""
          };
        }
        emitStdout(`Switched to ${isNew ? "a new " : ""}branch '${activeBranch}'
`);
        continue;
      }
      if (sub === "status") {
        const stagedList = changedPaths.filter((p) => stagedSet.has(p));
        const unstagedList = changedPaths.filter((p) => !stagedSet.has(p));
        const lines = [`On branch ${activeBranch}`];
        if (params.gitContext?.repoUrl) {
          lines.push(`Remote: ${params.gitContext.repoUrl}`);
        }
        if (changedPaths.length === 0) {
          lines.push("nothing to commit, working tree clean");
        } else {
          if (stagedList.length > 0) {
            lines.push("Changes to be committed:");
            for (const p of stagedList) {
              const label = origMap[p] === void 0 ? "new file" : "modified";
              lines.push(`  ${label}:   ${p}`);
            }
          }
          if (unstagedList.length > 0) {
            lines.push("Changes not staged for commit:");
            for (const p of unstagedList) {
              const label = origMap[p] === void 0 ? "untracked" : "modified";
              lines.push(`  ${label}:   ${p}`);
            }
          }
        }
        emitStdout(`${lines.join("\n")}
`);
        continue;
      }
      if (sub === "add") {
        const targets = seg.args.slice(1);
        if (targets.length === 0) {
          emitStderr("Nothing specified, nothing added. Use: git add . or git add <file>\n");
          exitCode = 1;
          break;
        }
        let addedCount = 0;
        for (const t of targets) {
          if (t === "." || t === "-A" || t === "--all") {
            for (const p of changedPaths) {
              stagedSet.add(p);
              addedCount++;
            }
          } else {
            const relTarget = currentRelCwd ? `${currentRelCwd}/${t}` : t;
            const cleanTarget = relTarget.replace(/^\.\//, "").replace(/\/+$/, "");
            for (const p of changedPaths) {
              if (p === cleanTarget || p.startsWith(`${cleanTarget}/`)) {
                stagedSet.add(p);
                addedCount++;
              }
            }
          }
        }
        stageTouched = true;
        emitStdout(
          addedCount > 0 ? `Staged ${addedCount} file(s) for commit.
` : "No modified files matched to stage.\n"
        );
        continue;
      }
      if (sub === "reset") {
        const targets = seg.args.slice(1).filter((a) => !a.startsWith("-"));
        if (targets.length === 0) {
          stagedSet.clear();
          stageTouched = true;
          emitStdout("Unstaged all changes.\n");
        } else {
          for (const t of targets) {
            const clean = (currentRelCwd ? `${currentRelCwd}/${t}` : t).replace(/^\.\//, "");
            stagedSet.delete(clean);
          }
          stageTouched = true;
          emitStdout(`Unstaged ${targets.join(", ")}.
`);
        }
        continue;
      }
      if (sub === "commit") {
        const mIdx = seg.args.findIndex((a) => a === "-m" || a === "-am");
        const msg = mIdx !== -1 ? seg.args[mIdx + 1] : "";
        if (!msg || !msg.trim()) {
          emitStderr('error: please supply a commit message with -m "message"\n');
          exitCode = 1;
          break;
        }
        const isAllFlag = seg.args.includes("-a") || seg.args.includes("-am");
        const toCommit = isAllFlag || stagedSet.size === 0 ? changedPaths : changedPaths.filter((p) => stagedSet.has(p));
        if (toCommit.length === 0) {
          emitStdout(`On branch ${activeBranch}
nothing to commit, working tree clean
`);
          continue;
        }
        lastCommitMessage = msg.trim();
        for (const p of toCommit) stagedSet.delete(p);
        stageTouched = true;
        gitCommitCreated = {
          message: lastCommitMessage,
          committedPaths: toCommit
        };
        emitStdout(`[${activeBranch}] ${lastCommitMessage}
 ${toCommit.length} file(s) committed.
`);
        continue;
      }
      if (sub === "log") {
        const commits = params.gitContext?.commits ?? [];
        if (commits.length === 0) {
          emitStdout("No commits recorded in this session yet.\n");
        } else {
          emitStdout(
            `${commits.slice(0, 15).map(
              (c) => `commit ${c.commitHash || "local"} (${new Date(c.timestamp).toLocaleString()})
    ${c.message}`
            ).join("\n\n")}
`
          );
        }
        continue;
      }
      if (sub === "diff") {
        const filterPath = seg.args[1];
        const diffs = [];
        for (const p of changedPaths) {
          if (filterPath && p !== filterPath) continue;
          diffs.push(`diff --git a/${p} b/${p}
--- a/${p}
+++ b/${p}
(modified in workspace)`);
        }
        emitStdout(`${diffs.length ? diffs.join("\n") : "No differences."}
`);
        continue;
      }
      if (sub === "clone") {
        let branchArg;
        let repoArg = "";
        for (let idx = 1; idx < seg.args.length; idx++) {
          const tok = seg.args[idx];
          if ((tok === "-b" || tok === "--branch") && seg.args[idx + 1]) {
            branchArg = seg.args[++idx];
          } else if (!tok.startsWith("-") && !repoArg) {
            repoArg = tok;
          }
        }
        if (!repoArg) {
          emitStderr("usage: git clone [-b <branch>] <https://github.com/owner/repo>\n");
          exitCode = 1;
          break;
        }
        try {
          const cloned = await cloneGitHubRepository(repoArg, branchArg, params.gitContext?.token);
          if (params.files.length === 0) {
            clonedWorkspace = cloned;
            emitStdout(
              `Cloning into '${cloned.workspaceName}'...
Cloned ${cloned.repoUrl} (branch: ${cloned.branch}${cloned.headCommit ? ` @ ${cloned.headCommit}` : ""}) \u2014 opened ${Object.keys(cloned.files).length} files in workspace.
`
            );
            return {
              stdout: stdoutChunks.join("\n"),
              stderr: "",
              exitCode: 0,
              newCwd: "",
              clear: false,
              updatedFiles: [],
              deletedPaths: [],
              createdFolders: [],
              clonedWorkspace
            };
          } else {
            for (const [relPath, file] of Object.entries(cloned.files)) {
              const nestedRel = `${cloned.workspaceName}/${relPath}`;
              const dest = resolveConfinedWorkspacePath(sandboxRoot, nestedRel);
              await assertRealPathWithinSandbox(realSandboxRoot, dest);
              await fs4.mkdir(path4.dirname(dest), { recursive: true });
              await fs4.writeFile(dest, file.content, "utf8");
            }
            emitStdout(
              `Cloning into '${cloned.workspaceName}'...
Cloned ${Object.keys(cloned.files).length} files into ./${cloned.workspaceName}/ (use "Clone GitHub Repository..." to switch workspace root).
`
            );
            continue;
          }
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : "git clone failed."}
`);
          exitCode = 1;
          break;
        }
      }
      if (sub === "pull") {
        if (!params.gitContext?.repoUrl) {
          emitStderr(
            'No GitHub repository is linked to this workspace yet. Use "Clone GitHub Repository..." or run: git clone https://github.com/<owner>/<repo>\n'
          );
          exitCode = 1;
          break;
        }
        const branchOverride = seg.args[2] && !seg.args[2].startsWith("-") ? seg.args[2] : seg.args[1] && seg.args[1] !== "origin" && !seg.args[1].startsWith("-") ? seg.args[1] : params.gitContext.branch;
        const existingFilesMap = {};
        for (const f of params.files) {
          existingFilesMap[f.path] = {
            path: f.path,
            content: f.content,
            originalContent: params.gitContext.originalContents?.[f.path] ?? f.content
          };
        }
        try {
          const pullRes = await pullGitHubRepository({
            repoUrl: params.gitContext.repoUrl,
            branch: branchOverride,
            token: params.gitContext.token,
            existingFiles: existingFilesMap
          });
          for (const updated of pullRes.updatedFiles) {
            const dest = resolveConfinedWorkspacePath(sandboxRoot, updated.path);
            await assertRealPathWithinSandbox(realSandboxRoot, dest);
            await fs4.mkdir(path4.dirname(dest), { recursive: true });
            await fs4.writeFile(dest, updated.content, "utf8");
          }
          for (const delPath of pullRes.deletedPaths) {
            const dest = resolveConfinedWorkspacePath(sandboxRoot, delPath);
            await assertRealPathWithinSandbox(realSandboxRoot, dest);
            await fs4.rm(dest, { force: true }).catch(() => void 0);
          }
          gitStatusUpdate = {
            repoUrl: pullRes.repoUrl,
            branch: pullRes.branch,
            headCommit: pullRes.headCommit,
            headMessage: pullRes.headMessage
          };
          emitStdout(
            `${[
              `From ${pullRes.repoUrl}`,
              ` * branch ${pullRes.branch} -> FETCH_HEAD (${pullRes.headCommit || "HEAD"})`,
              pullRes.updatedFiles.length === 0 && pullRes.deletedPaths.length === 0 ? "Already up to date." : `Updated ${pullRes.updatedFiles.length} file(s), removed ${pullRes.deletedPaths.length} file(s).`,
              pullRes.skippedConflicts.length > 0 ? `Skipped ${pullRes.skippedConflicts.length} locally modified file(s): ${pullRes.skippedConflicts.join(", ")}` : ""
            ].filter(Boolean).join("\n")}
`
          );
          continue;
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : "git pull failed."}
`);
          exitCode = 1;
          break;
        }
      }
      if (sub === "push") {
        if (!params.gitContext?.token) {
          emitStderr(
            "GitHub authentication required: click the Accounts icon (bottom-left) to sign in to GitHub before pushing.\n"
          );
          exitCode = 1;
          break;
        }
        const argRepo = seg.args.find((a, idx) => idx > 0 && a.includes("github.com"));
        const targetRepo = argRepo || params.gitContext.repoUrl;
        if (!targetRepo) {
          emitStderr(
            "No GitHub remote linked. Clone a repository or push from the Source Control sidebar to set your GitHub repository URL.\n"
          );
          exitCode = 1;
          break;
        }
        const branchArg = seg.args.filter((a, idx) => idx > 0 && !a.startsWith("-") && a !== "origin" && !a.includes("github.com")).pop();
        const targetBranch = branchArg || activeBranch;
        try {
          const filesToPush = Array.from(currentFilesNow.entries()).map(([p, content]) => ({
            path: p,
            content
          }));
          const pushRes = await pushGitHubRepository({
            repoUrl: targetRepo,
            branch: targetBranch,
            token: params.gitContext.token,
            commitMessage: lastCommitMessage || `Update from Hafiz Code Editor`,
            authorName: params.gitContext.authorName,
            authorEmail: params.gitContext.authorEmail,
            files: filesToPush
          });
          gitStatusUpdate = {
            repoUrl: pushRes.repoUrl,
            branch: pushRes.branch,
            headCommit: pushRes.headCommit,
            headMessage: pushRes.headMessage
          };
          if (!pushRes.nothingToCommit) {
            gitCommitCreated = {
              message: pushRes.headMessage,
              committedPaths: filesToPush.map((f) => f.path),
              pushed: true,
              commitHash: pushRes.headCommit
            };
          }
          emitStdout(
            `${pushRes.nothingToCommit ? `Everything up-to-date on ${pushRes.repoUrl} (${pushRes.branch}).` : `To ${pushRes.repoUrl}.git
   ${pushRes.headCommit || "HEAD"}  HEAD -> ${pushRes.branch} (${pushRes.filesPushed} files synced)`}
`
          );
          continue;
        } catch (err) {
          emitStderr(`${err instanceof Error ? err.message : "git push failed."}
`);
          exitCode = 1;
          break;
        }
      }
      emitStderr(
        `git: '${sub}' is not supported here. Try: status, add, reset, commit, push, pull, clone, branch, checkout, log, diff, remote.
`
      );
      exitCode = 1;
      break;
    }
    const isCompiledBinary = isWorkspaceCompiledBinaryInvocation(seg.cmd);
    if (!ALLOWED_BINARIES.has(seg.cmd) && !isCompiledBinary) {
      emitStderr(
        `hce-sh: command not available in workspace sandbox: ${seg.cmd}. Type 'help' for supported commands.
`
      );
      exitCode = 127;
      break;
    }
    if (isCompiledBinary) {
      const binAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.cmd);
      await assertRealPathWithinSandbox(realSandboxRoot, binAbs);
    }
    validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, currentAbsCwd);
    const resolvedExec = await resolveExecutable(seg.cmd, {
      sandboxRoot,
      cwd: currentAbsCwd
    });
    if (!resolvedExec) {
      const builtinResult = await runBuiltinFileCommandFallback({
        cmd: seg.cmd,
        args: seg.args,
        sandboxRoot,
        realSandboxRoot,
        currentAbsCwd
      });
      if (builtinResult.handled) {
        if (builtinResult.stdout) {
          if (seg.redirectOut) {
            const target = resolveConfinedWorkspacePath(
              sandboxRoot,
              currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
            );
            await assertRealPathWithinSandbox(realSandboxRoot, target);
            await fs4.mkdir(path4.dirname(target), { recursive: true });
            if (seg.redirectOut.append) {
              await fs4.appendFile(target, `${builtinResult.stdout}
`, "utf8");
            } else {
              await fs4.writeFile(target, `${builtinResult.stdout}
`, "utf8");
            }
          } else {
            emitStdout(`${builtinResult.stdout}
`);
          }
        }
        if (builtinResult.stderr) {
          emitStderr(`${builtinResult.stderr}
`);
        }
        exitCode = builtinResult.exitCode;
        if (exitCode !== 0) break;
        continue;
      }
      const hint = TOOLCHAIN_AVAILABILITY_HINTS[seg.cmd] || `Executable "${seg.cmd}" could not be found on this host (checked workspace .venv, node_modules/.bin, and system PATH).`;
      emitStderr(`${hint}
`);
      exitCode = 127;
      break;
    }
    const cmdTimeout = Math.max(
      1e3,
      Math.min(3e5, typeof params.timeoutMs === "number" ? params.timeoutMs : 6e4)
    );
    try {
      await assertRealPathWithinSandbox(realSandboxRoot, currentAbsCwd);
      const isPipInvocation = seg.cmd === "pip" || seg.cmd === "pip3" || (seg.cmd === "python" || seg.cmd === "python3") && seg.args[0] === "-m" && seg.args[1] === "pip";
      for (const arg of seg.args) {
        if (!arg) continue;
        const candidate = arg.startsWith("--") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg.startsWith("-") ? "" : arg;
        if (!candidate) continue;
        if (isPipInvocation && !candidate.includes("/") && !candidate.includes("\\") && !candidate.includes("..")) {
          continue;
        }
        const resolvedArg = resolveConfinedWorkspacePath(currentAbsCwd, candidate);
        await assertRealPathWithinSandbox(realSandboxRoot, resolvedArg);
      }
      if (seg.redirectOut) {
        const redirectAbs = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, redirectAbs);
      }
      const oIdx = seg.args.indexOf("-o");
      if (oIdx !== -1 && seg.args[oIdx + 1]) {
        const outAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.args[oIdx + 1]);
        await assertRealPathWithinSandbox(realSandboxRoot, outAbs);
        await fs4.mkdir(path4.dirname(outAbs), { recursive: true });
      }
      const dIdx = seg.args.indexOf("-d");
      if (seg.cmd === "javac" && dIdx !== -1 && seg.args[dIdx + 1]) {
        const outAbs = resolveConfinedWorkspacePath(currentAbsCwd, seg.args[dIdx + 1]);
        await assertRealPathWithinSandbox(realSandboxRoot, outAbs);
        await fs4.mkdir(outAbs, { recursive: true });
      }
      const venvInfo = await detectWorkspaceVenv(sandboxRoot);
      const prependedPathEntries = [];
      const extraEnv = {};
      if (venvInfo) {
        prependedPathEntries.push(venvInfo.binDir);
        extraEnv.VIRTUAL_ENV = venvInfo.venvDir;
      }
      prependedPathEntries.push(path4.join(sandboxRoot, "node_modules", ".bin"));
      const childEnv = buildSanitizedChildEnv(sandboxRoot, extraEnv, {
        prependedPathEntries,
        allowPythonUserSite: true
      });
      const spawnSpec = await buildSafeSpawnCommand(resolvedExec, seg.args, { env: childEnv });
      const execRes = await spawnStreamedSegment({
        sessionId: params.sessionId,
        command: spawnSpec.command,
        args: spawnSpec.args,
        windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
        cwd: currentAbsCwd,
        env: childEnv,
        timeoutMs: cmdTimeout,
        captureOnlyStdout: Boolean(seg.redirectOut),
        onStdout: (chunk) => params.callbacks?.onStdout?.(chunk),
        onStderr: (chunk) => params.callbacks?.onStderr?.(chunk)
      });
      if (seg.redirectOut) {
        const target = resolveConfinedWorkspacePath(
          sandboxRoot,
          currentRelCwd ? `${currentRelCwd}/${seg.redirectOut.path}` : seg.redirectOut.path
        );
        await assertRealPathWithinSandbox(realSandboxRoot, target);
        await fs4.mkdir(path4.dirname(target), { recursive: true });
        if (seg.redirectOut.append) {
          await fs4.appendFile(target, execRes.stdout, "utf8");
        } else {
          await fs4.writeFile(target, execRes.stdout, "utf8");
        }
      } else if (execRes.stdout) {
        stdoutChunks.push(execRes.stdout.replace(/\n$/, ""));
      }
      if (execRes.stderr) {
        stderrChunks.push(execRes.stderr.replace(/\n$/, ""));
      }
      exitCode = execRes.exitCode;
      processKilled = execRes.killed;
      processTimedOut = execRes.timedOut;
      if (exitCode !== 0) {
        break;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      emitStderr(`${msg}
`);
      exitCode = 1;
      break;
    }
  }
  const afterMap = await snapshotSandboxFiles(sandboxRoot);
  const updatedFiles = [];
  const deletedPaths = [];
  const createdFoldersSet = /* @__PURE__ */ new Set();
  for (const [relPath, content] of afterMap.entries()) {
    const prev = originalMap.get(relPath);
    if (prev === void 0 || prev !== content) {
      updatedFiles.push({
        path: relPath,
        content,
        originalContent: prev ?? content,
        language: detectLanguageFromPath(relPath),
        lastModified: Date.now()
      });
      const parts = relPath.split("/");
      for (let i = 1; i < parts.length; i++) {
        createdFoldersSet.add(parts.slice(0, i).join("/"));
      }
    }
  }
  for (const prevPath of originalMap.keys()) {
    if (!afterMap.has(prevPath)) {
      deletedPaths.push(prevPath);
    }
  }
  try {
    const manifestPath = path4.join(sandboxParent, SYNC_MANIFEST_FILENAME);
    await fs4.writeFile(
      manifestPath,
      JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
      "utf8"
    );
  } catch {
  }
  return {
    stdout: stdoutChunks.join("\n"),
    stderr: stderrChunks.join("\n"),
    exitCode,
    newCwd: currentRelCwd,
    clear: shouldClear,
    killed: processKilled,
    timedOut: processTimedOut,
    updatedFiles,
    deletedPaths,
    createdFolders: Array.from(createdFoldersSet),
    clonedWorkspace,
    gitStatusUpdate,
    gitStageUpdate: stageTouched ? { stagedPaths: Array.from(stagedSet) } : void 0,
    gitCommitCreated
  };
}

// server/agentSafety.ts
var HARAM_PATTERNS = [
  {
    category: "Gambling & Betting",
    regex: /\b(casino|gambling|slot\s*machines?|sports\s*betting|betting\s*(app|site|platform|bot)|poker\s*(app|game|site|platform)|blackjack|roulette|sportsbook|lottery\s*(app|site|system)|wager(ing)?\s*(app|platform))\b/i
  },
  {
    category: "Riba (Interest-Bearing Usury)",
    regex: /\b(riba\s*(loan|bank|system)|payday\s*loan\s*(app|platform)|usury|interest[- ]bearing\s*(loan|lending)\s*(app|platform|system))\b/i
  },
  {
    category: "Adult / Pornographic Content",
    regex: /\b(pornograph\w*|porn\s*(site|app|hub|platform)|onlyfans\s*clone|nsfw\s*(site|app|generator)|escort\s*(site|app|service)|adult\s*(webcam|video\s*site|dating))\b/i
  },
  {
    category: "Alcohol & Intoxicants",
    regex: /\b(liquor\s*(store|shop|delivery)|alcohol\s*(store|shop|delivery|e-?commerce)|wine\s*(shop|store|marketplace)|brewery\s*(store|e-?commerce)|cannabis\s*(dispensary|store|delivery)|weed\s*(dispensary|delivery|shop))\b/i
  },
  {
    category: "Occult & Divination",
    regex: /\b(astrology\s*(app|reading|site|horoscope)|tarot\s*(reading|card\s*app)|horoscope\s*(app|generator|site)|fortune\s*telling\s*(app|site)|black\s*magic|witchcraft\s*(app|site)|sorcery)\b/i
  },
  {
    category: "Malware, Fraud & Harm",
    regex: /\b(ransomware|keylogger|phishing\s*(kit|page|site)|credential\s*harvester|ddos\s*(tool|bot|attack)|trojan\s*(horse|payload)|stealer\s*malware|credit\s*card\s*skimmer)\b/i
  }
];
var SHARIAH_POLICY_INSTRUCTION = `
MANDATORY ETHICAL & ISLAMIC LAW (SHARIAH) POLICY:
- You MUST strictly refuse to design, write, scaffold, debug, or assist with any project, feature, or code that is haram (prohibited in Islamic Law) or facilitates clear harm.
- Prohibited categories include (but are not limited to):
  1. Gambling, betting, casinos, slot machines, sportsbooks, lotteries, or wagering platforms.
  2. Riba (interest/usury)-based lending/credit systems, payday loan apps, or conventional interest-bearing financial schemes (note: halal Islamic finance / zero-interest / zakat / general accounting tools ARE allowed).
  3. Pornography, sexually explicit/NSFW platforms, escort services, or adult entertainment apps.
  4. Alcohol, wine, beer, bars/nightclubs, recreational drugs, pork-focused businesses, or tobacco/vaping commerce.
  5. Occult practices, sorcery, fortune-telling, tarot, or astrology/horoscope prediction apps.
  6. Fraud, scams, deceptive dark patterns, phishing kits, malware, ransomware, or unauthorized hacking tools.
- When a user requests any haram project or feature:
  - Do NOT call any file-creation, edit, or command tools.
  - Politely and clearly decline the request, briefly explaining that it conflicts with Islamic Law (Shariah) principles, and optionally offer a halal alternative if appropriate.
`.trim();
function checkShariahCompliance(prompt) {
  const normalized = prompt.trim();
  if (!normalized) return { allowed: true };
  for (const rule of HARAM_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return {
        allowed: false,
        category: rule.category,
        reason: `I cannot assist with building or modifying projects related to ${rule.category}, as this is prohibited under Islamic Law (Shariah). Please let me know if you'd like help with a permissible (halal) software project instead.`
      };
    }
  }
  return { allowed: true };
}

// server/agentPlanning.ts
var REQUIRED_PLAN_REVIEW_LOOPS = 5;
var MAX_ITEM_ITERATION_LOOPS = 5;
var MIN_ITEM_VERIFICATION_PASSES = 2;
var IterativePlanManager = class {
  constructor() {
    this.requiredReviewLoops = REQUIRED_PLAN_REVIEW_LOOPS;
    this.maxItemLoops = MAX_ITEM_ITERATION_LOOPS;
    this.planReviewCount = 0;
    this.planSatisfied = false;
    this.lastReviewStep = -1;
    this.architectureSummary = "";
    this.plannedFiles = [];
    this.verificationStrategy = "";
    this.reviewAudits = [];
    this.items = [];
  }
  normalizeLabelKey(label) {
    return label.toLowerCase().replace(/\s+/g, " ").trim();
  }
  syncPlanItems(rawLabels) {
    const cleaned = rawLabels.map((l) => l.trim()).filter(Boolean).slice(0, 10);
    if (cleaned.length === 0) return;
    const existingById = new Map(this.items.map((it) => [it.id, it]));
    const existingByLabel = new Map(
      this.items.map((it) => [this.normalizeLabelKey(it.label), it])
    );
    this.items = cleaned.map((label, idx) => {
      const id = `item-${idx + 1}`;
      const match = existingByLabel.get(this.normalizeLabelKey(label)) ?? existingById.get(id);
      if (match) {
        return { ...match, id, label };
      }
      return {
        id,
        label,
        attempts: 0,
        maxAttempts: this.maxItemLoops,
        lastAttemptStep: -1,
        resolved: false,
        issuesRemaining: [],
        history: []
      };
    });
  }
  recordInitialPlan(input) {
    if (input.architectureSummary) {
      this.architectureSummary = input.architectureSummary.trim();
    }
    if (input.plannedFiles && input.plannedFiles.length > 0) {
      this.plannedFiles = input.plannedFiles.map((f) => f.trim()).filter(Boolean);
    }
    if (input.verificationStrategy) {
      this.verificationStrategy = input.verificationStrategy.trim();
    }
    if (input.plannedTasks && input.plannedTasks.length > 0) {
      this.syncPlanItems(input.plannedTasks);
    } else if (this.items.length === 0 && this.plannedFiles.length > 0) {
      this.syncPlanItems(
        this.plannedFiles.slice(0, 8).map((f) => `Implement & verify ${f}`)
      );
    }
    if (this.planReviewCount === 0 && input.step !== this.lastReviewStep) {
      this.planReviewCount = 1;
      this.lastReviewStep = input.step;
    }
    const remaining = Math.max(0, this.requiredReviewLoops - this.planReviewCount);
    return {
      reviewPass: this.planReviewCount,
      requiredPasses: this.requiredReviewLoops,
      remainingPasses: remaining,
      planSatisfied: this.planSatisfied,
      plannedItemsCount: this.items.length
    };
  }
  recordPlanReview(input) {
    const sameStepReuse = input.step === this.lastReviewStep && this.planReviewCount > 0;
    if (!sameStepReuse) {
      this.planReviewCount += 1;
      this.lastReviewStep = input.step;
    }
    if (input.refinedPlanItems.length > 0) {
      this.syncPlanItems(input.refinedPlanItems);
    }
    const gaps = input.gapsFound.map((g) => g.trim()).filter(Boolean);
    const hasAtLeastFiveLoops = this.planReviewCount >= this.requiredReviewLoops;
    const approved = hasAtLeastFiveLoops && Boolean(input.satisfied) && gaps.length === 0 && this.items.length > 0;
    this.planSatisfied = approved;
    this.reviewAudits.push({
      pass: this.planReviewCount,
      audit: input.promptCoverageAudit.trim(),
      gapsFound: gaps,
      satisfied: approved
    });
    const remaining = Math.max(0, this.requiredReviewLoops - this.planReviewCount);
    let message;
    if (sameStepReuse) {
      message = `Wait for the next reasoning turn before counting another plan review pass (${this.planReviewCount}/${this.requiredReviewLoops} completed).`;
    } else if (!hasAtLeastFiveLoops) {
      message = `Plan review pass ${this.planReviewCount}/${this.requiredReviewLoops} recorded. Critique the plan again against EVERY requirement in the user prompt (${remaining} more review pass${remaining === 1 ? "" : "es"} required before execution).`;
    } else if (gaps.length > 0 || !input.satisfied) {
      message = `Plan review pass ${this.planReviewCount} still flagged gaps or satisfied=false. Refine the plan items and re-review until satisfied=true and gaps_found is empty.`;
    } else {
      message = `Plan approved after ${this.planReviewCount} review passes against the user prompt! Now tackle each planned item sequentially in an iterative loop (up to ${this.maxItemLoops} passes per item) using iterate_plan_item until convinced each item is completely resolved.`;
    }
    return {
      accepted: approved,
      sameStepBlocked: sameStepReuse,
      reviewPass: this.planReviewCount,
      requiredPasses: this.requiredReviewLoops,
      remainingPasses: remaining,
      plannedItems: this.items.map((it) => ({ id: it.id, label: it.label })),
      message
    };
  }
  recordItemIteration(input) {
    if (!this.planSatisfied || this.planReviewCount < this.requiredReviewLoops) {
      return {
        ok: false,
        error: `Cannot tackle plan items before finishing ${this.requiredReviewLoops} planning review loops (${this.planReviewCount}/${this.requiredReviewLoops} completed).`
      };
    }
    const cleanId = (input.itemId ?? "").trim();
    const cleanLabel = (input.itemLabel ?? "").trim();
    let target = (cleanId ? this.items.find((it) => it.id === cleanId) : void 0) ?? (cleanLabel ? this.items.find(
      (it) => this.normalizeLabelKey(it.label) === this.normalizeLabelKey(cleanLabel)
    ) : void 0) ?? this.items.find((it) => !it.resolved);
    if (!target) {
      const nextIdx = this.items.length + 1;
      target = {
        id: cleanId || `item-${nextIdx}`,
        label: cleanLabel || `Planned Task ${nextIdx}`,
        attempts: 0,
        maxAttempts: this.maxItemLoops,
        lastAttemptStep: -1,
        resolved: false,
        issuesRemaining: [],
        history: []
      };
      this.items.push(target);
    }
    const sameStepForItem = target.lastAttemptStep === input.step && target.attempts > 0;
    if (!sameStepForItem) {
      target.attempts += 1;
      target.lastAttemptStep = input.step;
    }
    const issues = (input.issuesRemaining ?? []).map((s) => s.trim()).filter(Boolean);
    const evidence = (input.verificationEvidence ?? "").trim();
    target.issuesRemaining = issues;
    target.history.push({
      attempt: target.attempts,
      actionSummary: input.actionSummary.trim(),
      verificationEvidence: evidence,
      resolved: false
    });
    let resolvedNow = false;
    let guidance;
    if (sameStepForItem) {
      guidance = `Only 1 loop pass per reasoning turn counts for "${target.label}" (currently pass ${target.attempts}/${target.maxAttempts}). Run your next inspect/test/refine pass on the next turn.`;
    } else if (issues.length > 0) {
      resolvedNow = false;
      guidance = target.attempts >= target.maxAttempts ? `Pass ${target.attempts}/${target.maxAttempts} still has remaining issues on "${target.label}". Call replan_task to break down the failure and continue fixing.` : `Pass ${target.attempts}/${target.maxAttempts} for "${target.label}" logged with ${issues.length} remaining issue(s). Refine & re-verify in pass ${target.attempts + 1}/${target.maxAttempts}.`;
    } else if (!input.resolved) {
      resolvedNow = false;
      guidance = `Pass ${target.attempts}/${target.maxAttempts} completed for "${target.label}". Continue inspecting, testing, or refining in your next loop pass until completely convinced it is resolved.`;
    } else if (target.attempts < MIN_ITEM_VERIFICATION_PASSES || !evidence) {
      resolvedNow = false;
      guidance = `Cannot mark "${target.label}" resolved on pass ${target.attempts}/${target.maxAttempts} without an independent verification pass and concrete verification_evidence. Inspect/verify the code and run pass ${target.attempts + 1}/${target.maxAttempts}.`;
    } else {
      resolvedNow = true;
      guidance = `Item "${target.label}" verified & resolved after ${target.attempts}/${target.maxAttempts} loop pass(es). Proceed to the next unresolved plan item.`;
    }
    target.resolved = resolvedNow;
    if (target.history.length > 0) {
      target.history[target.history.length - 1].resolved = resolvedNow;
    }
    return {
      ok: true,
      itemId: target.id,
      itemLabel: target.label,
      attempt: target.attempts,
      maxAttempts: target.maxAttempts,
      resolved: target.resolved,
      needsReplan: !target.resolved && target.attempts >= target.maxAttempts,
      remainingUnresolvedCount: this.items.filter((it) => !it.resolved).length,
      message: guidance
    };
  }
  canMutateWorkspace(enforceLoops) {
    if (!enforceLoops) return { allowed: true };
    if (this.planReviewCount < this.requiredReviewLoops || !this.planSatisfied) {
      return {
        allowed: false,
        reason: `Planning phase incomplete (${this.planReviewCount}/${this.requiredReviewLoops} prompt review loops completed, satisfied=${this.planSatisfied}). Use review_implementation_plan in a loop until at least ${this.requiredReviewLoops} reviews against the user prompt pass with zero gaps before creating or modifying workspace files.`
      };
    }
    return { allowed: true };
  }
  getUnfinishedItems() {
    return this.items.filter((it) => !it.resolved);
  }
  getChecklistItems() {
    if (!this.planSatisfied && this.items.length === 0) {
      return [
        {
          id: "plan-review",
          label: `Review plan against user prompt (${Math.min(this.planReviewCount, this.requiredReviewLoops)}/${this.requiredReviewLoops})`,
          status: "in_progress"
        }
      ];
    }
    return this.items.map((it) => ({
      id: it.id,
      label: it.resolved ? `${it.label} (${it.attempts}/${it.maxAttempts} verified)` : it.attempts > 0 ? `${it.label} (Loop ${it.attempts}/${it.maxAttempts})` : it.label,
      status: it.resolved ? "completed" : it.attempts > 0 ? it.attempts >= it.maxAttempts && it.issuesRemaining.length > 0 ? "failed" : "in_progress" : "pending"
    }));
  }
};
var SINGLE_FILE_EXEMPT_REGEX = /\b(single file|one file|just one file|no folders?|without folders?|without creating folders?|only edit|quick fix|small snippet|just explain)\b/i;
var BUILD_PROJECT_REGEX = /\b(build|create|develop|make|design|scaffold|implement|architect|generate|construct|set up|setup)\b/i;
var COMPLEX_DOMAIN_REGEX = /\b(social|chat|messaging|school|university|campus|management|system|platform|portal|dashboard|ecommerce|e-commerce|shop|store|marketplace|crm|erp|lms|saas|full[\s-]?stack|fullstack|backend|database|auth|authentication|multiplayer|forum|blog|booking|hospital|clinic|inventory|finance|banking|analytics|network|community|clone|website|web app|application)\b/i;
var AI_FEATURE_REGEX = /\b(ai|gemini|llm|chatbot|assistant|smart|summarize|summarizer|recommend|tutor|generate|transcription|speech)\b/i;
var STUB_MARKER_REGEX = /\b(todo:\s*implement|placeholder implementation|coming soon|stub implementation|replace with real implementation)\b/i;
var BUG_REPORT_REGEX = /\b(error|broken|fix|didn't work|doesn't work|failed|bug|not working|unexpected end|json|crash|issue)\b/i;
var PROMPT_WRITING_REQUEST_REGEX = /\b(write|give|create|craft|draft|generate|make|improve|design|suggest|provide|help me write)\b.{0,40}\bprompts?\b/i;
var EXPLICIT_FILE_ACTION_REGEX = /\b(in this workspace|create files?|create the project|build the app|edit |modify |refactor )\b/i;
function detectProjectBuildIntent(prompt) {
  const lower = prompt.toLowerCase();
  const isPromptWritingOnly = PROMPT_WRITING_REQUEST_REGEX.test(lower) && !EXPLICIT_FILE_ACTION_REGEX.test(lower);
  const allowsFolders = !SINGLE_FILE_EXEMPT_REGEX.test(lower);
  const hasBuildVerb = !isPromptWritingOnly && BUILD_PROJECT_REGEX.test(lower);
  const isComplexProject = !isPromptWritingOnly && COMPLEX_DOMAIN_REGEX.test(lower);
  const wantsAiFeature = AI_FEATURE_REGEX.test(lower);
  const mentionsProject = /\b(project|app|system|site|website|platform|portal|tool|service|bot|api)\b/i.test(lower);
  const isProjectBuild = !isPromptWritingOnly && (hasBuildVerb || isComplexProject && mentionsProject);
  return {
    isProjectBuild,
    isComplexProject,
    wantsAiFeature,
    allowsFolders
  };
}
var ENGINEERING_ACTION_REGEX = /\b(add|fix|update|modify|edit|refactor|integrate|connect|configure|migrate|deploy|package|upgrade|rewrite|optimize|implement|build|create|develop|scaffold|test|debug|solve|setup|set up)\b/i;
function requiresStructuredPlanningLoop(prompt, options) {
  if (options?.hasPlan || options?.mutatingAttempted) return true;
  const lower = prompt.toLowerCase();
  const isPromptWritingOnly = PROMPT_WRITING_REQUEST_REGEX.test(lower) && !EXPLICIT_FILE_ACTION_REGEX.test(lower);
  if (isPromptWritingOnly) return false;
  const build = detectProjectBuildIntent(prompt);
  if (build.isProjectBuild || build.isComplexProject) return true;
  if (BUG_REPORT_REGEX.test(lower)) return true;
  return ENGINEERING_ACTION_REGEX.test(lower);
}
function summarizeRationale(rationale) {
  if (typeof rationale !== "string") return "";
  const cleaned = rationale.replace(/\s+/g, " ").trim().replace(/[.]+$/, "");
  if (!cleaned) return "";
  return cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : cleaned;
}
function formatToolLiveStatus(toolName, args) {
  const rationale = summarizeRationale(args.rationale);
  switch (toolName) {
    case "set_implementation_plan": {
      const summary = summarizeRationale(args.architectureSummary);
      const count = Array.isArray(args.plannedFiles) ? args.plannedFiles.length : 0;
      if (summary) {
        return count > 0 ? `Planned ${count}-file architecture \u2014 ${summary}` : `Implementation plan ready \u2014 ${summary}`;
      }
      return "Planning architecture & reading requirements";
    }
    case "review_implementation_plan": {
      const pass = typeof args.iteration === "number" && Number.isFinite(args.iteration) ? Math.max(1, Math.round(args.iteration)) : 1;
      const audit = summarizeRationale(args.prompt_coverage_audit);
      return audit ? `Reviewing plan against user prompt (Pass ${pass}/5) \u2014 ${audit}` : `Reviewing plan against user prompt (Pass ${pass}/5)`;
    }
    case "iterate_plan_item": {
      const label = typeof args.item_label === "string" && args.item_label.trim() ? args.item_label.trim() : typeof args.item_id === "string" && args.item_id.trim() ? args.item_id.trim() : "planned item";
      const attempt = typeof args.attempt_number === "number" && Number.isFinite(args.attempt_number) ? Math.max(1, Math.min(5, Math.round(args.attempt_number))) : 1;
      const action = summarizeRationale(args.action_summary);
      return action ? `Tackling "${label}" (Loop ${attempt}/5) \u2014 ${action}` : `Tackling "${label}" (Loop ${attempt}/5)`;
    }
    case "list_workspace_tree":
    case "list_directory_tree": {
      const prefix = typeof args.directoryPrefix === "string" ? args.directoryPrefix.trim() : typeof args.path === "string" ? args.path.trim() : "";
      return prefix ? `Inspecting files inside ${prefix}` : "Inspecting project directory tree";
    }
    case "read_file":
    case "read_file_lines": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return `Reading ${p} to inspect existing code`;
    }
    case "search_workspace":
    case "search_codebase": {
      const q = typeof args.query === "string" ? args.query.trim() : typeof args.regex_pattern === "string" ? args.regex_pattern.trim() : "";
      return q ? `Searching codebase for "${q}"` : "Searching project codebase";
    }
    case "propose_create_folder": {
      const folderPath = typeof args.folderPath === "string" ? args.folderPath.trim() : "project";
      const isRoot = Boolean(args.isWorkspaceRoot);
      return isRoot ? `Creating project workspace folder "${folderPath}"` : `Creating folder ${folderPath}/`;
    }
    case "propose_create_file": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Creating ${p} \u2014 ${rationale}` : `Creating ${p}`;
    }
    case "write_file_content": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Writing ${p} \u2014 ${rationale}` : `Writing ${p}`;
    }
    case "propose_edit_file": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Editing ${p} \u2014 ${rationale}` : `Editing ${p}`;
    }
    case "patch_file_content": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Patching ${p} \u2014 ${rationale}` : `Patching ${p}`;
    }
    case "propose_delete_file":
    case "delete_file_or_folder": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Preparing removal of ${p} \u2014 ${rationale}` : `Preparing removal of ${p}`;
    }
    case "rename_file_or_folder": {
      const p = typeof args.path === "string" ? args.path.trim() : "item";
      const newName = typeof args.new_name === "string" ? args.new_name.trim() : "";
      return newName ? `Preparing rename: ${p} \u2192 ${newName}` : `Preparing rename for ${p}`;
    }
    case "propose_delete_bulk": {
      const scope = args.scope === "folder" ? "folder" : "all";
      const folderPath = typeof args.folderPath === "string" ? args.folderPath.trim() : "";
      return scope === "all" ? "Preparing workspace cleanup proposal" : `Preparing cleanup of ${folderPath || "folder"}/`;
    }
    case "propose_run_command":
    case "run_shell_command": {
      const cmd = typeof args.command === "string" ? args.command.trim() : "command";
      return `Running sandbox command: ${cmd}`;
    }
    case "verify_workspace_project": {
      const cmd = typeof args.verifyCommand === "string" ? args.verifyCommand.trim() : "";
      return cmd ? `Verifying project syntax & running "${cmd}"` : "Verifying project syntax, imports & build health";
    }
    case "get_compiler_diagnostics":
      return "Parsing compiler & build diagnostics for self-healing";
    case "capture_ui_screenshot":
      return "Rendering headless browser UI snapshot for visual audit";
    case "run_automated_tests": {
      const testCmd = typeof args.test_command === "string" ? args.test_command.trim() : "";
      return testCmd ? `Running automated tests (${testCmd})` : "Running automated workspace tests";
    }
    case "search_package_registry": {
      const eco = typeof args.ecosystem === "string" ? args.ecosystem.trim() : "npm";
      const q = typeof args.query === "string" ? args.query.trim() : "package";
      return `Searching ${eco} registry for "${q}"`;
    }
    case "update_execution_checklist":
      return "Updating live execution checklist";
    case "replan_task": {
      const nextPart = typeof args.next_part_to_execute === "string" ? args.next_part_to_execute.trim() : "";
      return nextPart ? `Replanning next step \u2014 ${nextPart}` : "Breaking task into smaller parts & replanning";
    }
    case "propose_firebase_setup": {
      const proj = typeof args.project_id === "string" ? args.project_id.trim() : "firebase-project";
      return `Preparing Firebase rules & setup permission for "${proj}"`;
    }
    case "build_deliverable_package": {
      const target = typeof args.target === "string" ? args.target.trim() : "package";
      return `Building ${target} deliverable archive`;
    }
    default:
      return `Working on ${toolName.replace(/_/g, " ")}`;
  }
}
function assessProjectCompleteness(input) {
  const maxNudges = input.maxNudges ?? 4;
  const intent = detectProjectBuildIntent(input.prompt);
  if (input.mode !== "agent") {
    return {
      complete: true,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject
    };
  }
  if (input.nudgesUsed >= maxNudges) {
    return {
      complete: true,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject
    };
  }
  const fileChanges = input.proposedChanges.filter(
    (p) => p.action === "create" || p.action === "edit"
  );
  const folderChanges = input.proposedChanges.filter((p) => p.action === "create_folder");
  const uniqueTargetPaths = new Set(fileChanges.map((p) => p.path.replace(/^\/+/, "")));
  const hasAnySubfolderFiles = Array.from(uniqueTargetPaths).some((p) => p.includes("/"));
  const hasWorkspaceRootProposal = folderChanges.some((f) => f.isWorkspaceRoot);
  if (!input.startedWithEmptyWorkspace && input.existingFilePaths.length > 0 && BUG_REPORT_REGEX.test(input.prompt) && (input.readFilesCount ?? 1) === 0) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason: "The user reported an error or broken behavior in this existing workspace. First call `list_workspace_tree` and `read_file` on the relevant HTML, JS, CSS, and server files to diagnose the exact root cause before answering or editing, then verify with `verify_workspace_project`."
    };
  }
  if (!input.startedWithEmptyWorkspace && input.existingFilePaths.length > 0 && fileChanges.length > 0 && (input.readFilesCount ?? 1) === 0) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason: "Before finalizing changes on an existing project, use `read_file` to inspect the existing target/entry files so all imports, APIs, and behaviors stay consistent, then re-verify with `verify_workspace_project`."
    };
  }
  if (intent.isProjectBuild && input.startedWithEmptyWorkspace && fileChanges.length === 0) {
    return {
      complete: false,
      isProjectBuild: true,
      isComplexProject: intent.isComplexProject,
      nudgeReason: "You have not built the project yet. First call `set_implementation_plan` to map out every folder, module, and user requirement, then scaffold everything with `propose_create_folder` and `propose_create_file`, and verify with `verify_workspace_project`."
    };
  }
  if (intent.isProjectBuild && input.startedWithEmptyWorkspace && intent.allowsFolders && !hasWorkspaceRootProposal && !input.workspaceName.trim()) {
    return {
      complete: false,
      isProjectBuild: true,
      isComplexProject: intent.isComplexProject,
      nudgeReason: "Because no workspace folder is open yet, call `propose_create_folder` with `isWorkspaceRoot: true` to establish a clean project workspace folder name, ensure subfolders are well organized, and run `verify_workspace_project`."
    };
  }
  if (intent.isProjectBuild && intent.isComplexProject && intent.allowsFolders && input.startedWithEmptyWorkspace) {
    const missing = [];
    if (uniqueTargetPaths.size < 6) {
      missing.push(
        `Only ${uniqueTargetPaths.size} file(s) have been created so far; a complete ${input.prompt.slice(0, 60)} requires a rich, multi-folder architecture (at least 6\u201310 well-crafted files covering UI/views, styling, backend/API or state management, domain data/models, utilities, tests, and README).`
      );
    }
    if (!hasAnySubfolderFiles && folderChanges.length < 2) {
      missing.push(
        "Organize the project into logical subfolders (for example `src/`, `server/`, `styles/`, `tests/`) rather than dumping everything at root."
      );
    }
    const shallowOrStubFiles = fileChanges.filter((f) => {
      const content = f.proposedContent ?? "";
      const lowerPath = f.path.toLowerCase();
      if (lowerPath.endsWith(".json") || lowerPath.endsWith(".env.example") || lowerPath.endsWith(".gitignore")) {
        return false;
      }
      if ((lowerPath.endsWith(".html") || lowerPath.endsWith(".htm")) && /<(?:!doctype|html|body)\b/i.test(content) && content.split("\n").length < 35 && !/<link\b[^>]+stylesheet/i.test(content) && !/<script\b[^>]+src=/i.test(content)) {
        return true;
      }
      return STUB_MARKER_REGEX.test(content) || content.split("\n").length < 12;
    }).map((f) => f.path);
    if (shallowOrStubFiles.length > 0) {
      missing.push(
        `Enrich these brief or placeholder files with real, production-grade logic and features: ${shallowOrStubFiles.slice(0, 5).join(", ")}.`
      );
    }
    if (missing.length > 0) {
      return {
        complete: false,
        isProjectBuild: true,
        isComplexProject: true,
        nudgeReason: `Continue building and enriching the project before finishing:
- ${missing.join("\n- ")}
Use \`propose_create_folder\`, \`propose_create_file\`, or \`propose_edit_file\`, and finish with \`verify_workspace_project\`.`
      };
    }
  }
  if (input.enforcePlanningLoops) {
    const reviewsDone = input.planReviewCount ?? 0;
    if (reviewsDone < REQUIRED_PLAN_REVIEW_LOOPS || !input.planSatisfied) {
      return {
        complete: false,
        isProjectBuild: intent.isProjectBuild,
        isComplexProject: intent.isComplexProject,
        nudgeReason: `Planning session incomplete (${reviewsDone}/${REQUIRED_PLAN_REVIEW_LOOPS} prompt-alignment review passes completed, satisfied=${Boolean(input.planSatisfied)}). Call \`review_implementation_plan\` sequentially to review and refine your plan against every part of the user prompt at least ${REQUIRED_PLAN_REVIEW_LOOPS} times until satisfied is true before finalizing.`
      };
    }
    const unfinished = input.unfinishedPlanItems ?? [];
    if (unfinished.length > 0) {
      return {
        complete: false,
        isProjectBuild: intent.isProjectBuild,
        isComplexProject: intent.isComplexProject,
        nudgeReason: `These planned items are not yet verified and resolved in their 5-loop execution cycle: ${unfinished.slice(0, 5).join(", ")}. Tackle each remaining item iteratively using \`iterate_plan_item\` (inspect, test, refine, and verify) until completely convinced every item is resolved.`
      };
    }
  }
  if (fileChanges.length > 0 && (!input.lastVerifyPassed || !input.lastVerifyAfterFinalEdit)) {
    return {
      complete: false,
      isProjectBuild: intent.isProjectBuild,
      isComplexProject: intent.isComplexProject,
      nudgeReason: !input.lastVerifyAfterFinalEdit ? "You staged file creations or edits without running `verify_workspace_project` afterward. Call `verify_workspace_project` now (with an appropriate `verifyCommand` if tests or scripts exist) and resolve any errors before giving your final summary." : "The latest `verify_workspace_project` run did not pass cleanly. Fix every reported error with `propose_edit_file` and re-run `verify_workspace_project` until `passed` is true."
    };
  }
  return {
    complete: true,
    isProjectBuild: intent.isProjectBuild,
    isComplexProject: intent.isComplexProject
  };
}

// server/projectVerifier.ts
import { execFile as execFile4 } from "node:child_process";
import fs5 from "node:fs/promises";
import os3 from "node:os";
import path5 from "node:path";
import { promisify as promisify4 } from "node:util";
var execFileAsync4 = promisify4(execFile4);
function applyStagedChangesToVirtualMap(baseFiles, proposals) {
  const map = /* @__PURE__ */ new Map();
  for (const f of baseFiles) {
    if (f.path) {
      map.set(f.path.replace(/^\/+/, ""), f.content);
    }
  }
  for (const prop of proposals) {
    const clean = (prop.path || "").replace(/^\/+/, "");
    if (prop.action === "create" || prop.action === "edit") {
      if (clean) map.set(clean, prop.proposedContent);
    } else if (prop.action === "firebase_setup" && prop.firebaseConfig) {
      const fb = prop.firebaseConfig;
      if (fb.firestoreRules) map.set("firestore.rules", fb.firestoreRules);
      if (fb.blueprintJson) map.set("firebase-blueprint.json", fb.blueprintJson);
      if (fb.firebaseJson) map.set("firebase.json", fb.firebaseJson);
      if (fb.firebasercJson) map.set(".firebaserc", fb.firebasercJson);
      if (fb.sdkInitPath && fb.sdkInitContent) {
        map.set(fb.sdkInitPath.replace(/^\/+/, ""), fb.sdkInitContent);
      }
      if (fb.configFilePath && fb.configFileContent) {
        map.set(fb.configFilePath.replace(/^\/+/, ""), fb.configFileContent);
      }
    } else if (prop.action === "delete") {
      if (clean) map.delete(clean);
    } else if (prop.action === "rename") {
      const nextClean = (prop.newPath || prop.proposedContent || "").replace(/^\/+/, "").replace(/\/+$/, "");
      if (clean && nextClean) {
        if (map.has(clean)) {
          const val = map.get(clean);
          map.delete(clean);
          map.set(nextClean, val);
        } else {
          for (const k of Array.from(map.keys())) {
            if (k === clean || k.startsWith(`${clean}/`)) {
              const suffix = k.slice(clean.length);
              const val = map.get(k);
              map.delete(k);
              map.set(`${nextClean}${suffix}`, val);
            }
          }
        }
      }
    } else if (prop.action === "delete_bulk") {
      if (prop.deleteScope === "all") {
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
async function verifyVirtualWorkspaceProject(params) {
  const merged = applyStagedChangesToVirtualMap(params.baseFiles, params.proposals);
  const errors = [];
  const warnings = [];
  let checkedFiles = 0;
  let esbuildMod = null;
  try {
    esbuildMod = await import("esbuild");
  } catch {
    esbuildMod = null;
  }
  const tempDir = await fs5.mkdtemp(path5.join(os3.tmpdir(), "hce-verify-"));
  try {
    const pyFiles = [];
    for (const [relPath, content] of merged.entries()) {
      checkedFiles++;
      const checkedPath = validateWorkspaceRelativePath(relPath);
      if (!checkedPath.ok) {
        errors.push(`Unsafe workspace file path "${relPath}": ${checkedPath.error}`);
        continue;
      }
      const safeRelPath = checkedPath.path;
      const lower = safeRelPath.toLowerCase();
      if (!content.trim() && !lower.endsWith(".gitkeep") && !lower.endsWith("__init__.py")) {
        warnings.push(`${safeRelPath}: file is empty`);
      }
      if (lower.endsWith(".json")) {
        try {
          JSON.parse(content);
        } catch (err) {
          errors.push(`${safeRelPath}: Invalid JSON \u2014 ${err instanceof Error ? err.message : String(err)}`);
        }
      } else if (lower.endsWith(".ts") || lower.endsWith(".tsx") || lower.endsWith(".js") || lower.endsWith(".jsx") || lower.endsWith(".mjs")) {
        if (esbuildMod) {
          const loader = lower.endsWith(".tsx") ? "tsx" : lower.endsWith(".ts") ? "ts" : lower.endsWith(".jsx") ? "jsx" : "js";
          try {
            await esbuildMod.transform(content, { loader, sourcefile: safeRelPath });
          } catch (err) {
            errors.push(`${safeRelPath}: Syntax error \u2014 ${err instanceof Error ? err.message : String(err)}`);
          }
        } else if (lower.endsWith(".js") || lower.endsWith(".mjs")) {
          const dest = resolveConfinedWorkspacePath(tempDir, path5.basename(safeRelPath));
          await fs5.writeFile(dest, content, "utf8");
          const nodeResolved = await resolveExecutable("node");
          if (nodeResolved) {
            try {
              const nodeSpec = await buildSafeSpawnCommand(nodeResolved, ["--check", dest]);
              await execFileAsync4(nodeSpec.command, nodeSpec.args, {
                timeout: 5e3,
                windowsHide: true,
                env: buildSanitizedChildEnv(tempDir)
              });
            } catch (err) {
              const msg = err.stderr || String(err);
              errors.push(`${safeRelPath}: Syntax error \u2014 ${msg.trim()}`);
            }
          }
        }
      } else if (lower.endsWith(".py")) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs5.mkdir(path5.dirname(dest), { recursive: true });
        await fs5.writeFile(dest, content, "utf8");
        pyFiles.push(dest);
      } else if (lower.endsWith(".html") || lower.endsWith(".htm")) {
        const htmlDir = path5.posix.dirname(safeRelPath);
        const assetAttrRegex = /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=["']([^"']+)["']/gi;
        let assetMatch;
        while ((assetMatch = assetAttrRegex.exec(content)) !== null) {
          const ref = assetMatch[1].trim();
          if (!ref || ref.startsWith("http://") || ref.startsWith("https://") || ref.startsWith("//") || ref.startsWith("data:") || ref.startsWith("#") || ref.startsWith("/api/")) {
            continue;
          }
          const cleanRef = ref.split("?")[0].split("#")[0];
          const resolved = cleanRef.startsWith("/") ? cleanRef.replace(/^\/+/, "") : path5.posix.normalize(htmlDir === "." ? cleanRef : path5.posix.join(htmlDir, cleanRef));
          if (!merged.has(resolved)) {
            errors.push(`${safeRelPath}: Referenced local asset "${ref}" (resolved to "${resolved}") does not exist in workspace.`);
          }
        }
        if (esbuildMod) {
          const inlineScriptRegex = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
          let scriptMatch;
          let scriptIdx = 0;
          while ((scriptMatch = inlineScriptRegex.exec(content)) !== null) {
            scriptIdx++;
            const code = scriptMatch[1] ?? "";
            if (!code.trim()) continue;
            try {
              await esbuildMod.transform(code, {
                loader: "js",
                sourcefile: `${safeRelPath}#script-${scriptIdx}.js`
              });
            } catch (err) {
              errors.push(
                `${safeRelPath} (inline <script> #${scriptIdx}): Syntax error \u2014 ${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
        }
      }
    }
    if (pyFiles.length > 0) {
      const pyResolved = await resolveExecutable("python3");
      if (pyResolved) {
        for (const pyPath of pyFiles.slice(0, 20)) {
          try {
            const pySpec = await buildSafeSpawnCommand(pyResolved, ["-m", "py_compile", pyPath]);
            await execFileAsync4(pySpec.command, pySpec.args, {
              timeout: 5e3,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir)
            });
          } catch (err) {
            const msg = err.stderr || String(err);
            errors.push(`Python compile error: ${msg.trim()}`);
          }
        }
      }
    }
    let commandOutput;
    let commandExitCode;
    if (params.verifyCommand && params.verifyCommand.trim()) {
      const filesForRunner = Array.from(merged.entries()).map(([p, content]) => ({ path: p, content }));
      const folderSet = new Set(params.folders);
      for (const prop of params.proposals) {
        if (prop.action === "create_folder" && !prop.isWorkspaceRoot && prop.path) {
          folderSet.add(prop.path.replace(/^\/+|\/+$/g, ""));
        }
      }
      for (const p of merged.keys()) {
        const segs = p.split("/");
        for (let i = 1; i < segs.length; i++) {
          folderSet.add(segs.slice(0, i).join("/"));
        }
      }
      try {
        const execRes = await runWorkspaceCommand({
          sessionId: `verify-${Date.now()}`,
          workspaceName: params.workspaceName || "workspace",
          command: params.verifyCommand.trim(),
          cwd: "",
          files: filesForRunner,
          folders: Array.from(folderSet)
        });
        commandExitCode = execRes.exitCode;
        commandOutput = [execRes.stdout, execRes.stderr].filter(Boolean).join("\n").trim();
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
      commandOutput,
      commandExitCode
    };
  } finally {
    await fs5.rm(tempDir, { recursive: true, force: true }).catch(() => void 0);
  }
}

// server/previewAiGateway.ts
var DEFAULT_PREVIEW_AI_INSTRUCTION = "You are an intelligent, helpful, student-friendly AI assistant embedded inside a web application built in Hafiz Code Editor. Give clear, accurate, step-by-step explanations and helpful answers.";
function extractAiPromptPayload(rawBody) {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, error: "Request body must be a JSON object with a prompt or messages." };
  }
  const body = rawBody;
  const directCandidates = [
    body.prompt,
    body.question,
    body.message,
    body.query,
    body.input,
    body.text,
    body.homeworkQuestion,
    body.topic
  ];
  let directPrompt = "";
  for (const val of directCandidates) {
    if (typeof val === "string" && val.trim()) {
      directPrompt = val.trim();
      break;
    }
  }
  const rawSystem = [body.systemInstruction, body.system, body.instructions].find((v) => typeof v === "string" && v.trim().length > 0);
  const subjectHint = typeof body.subject === "string" && body.subject.trim() ? `Subject focus: ${body.subject.trim()}.` : "";
  const contextHint = typeof body.context === "string" && body.context.trim() ? `Additional context:
${body.context.trim().slice(0, 6e3)}` : "";
  const systemInstruction = [rawSystem?.trim() || DEFAULT_PREVIEW_AI_INSTRUCTION, subjectHint, contextHint].filter(Boolean).join("\n\n");
  const rawMessages = Array.isArray(body.messages) ? body.messages : Array.isArray(body.history) ? body.history : null;
  const contents = [];
  if (rawMessages) {
    for (const item of rawMessages.slice(-20)) {
      if (!item || typeof item !== "object") continue;
      const m = item;
      const role = m.role === "assistant" || m.role === "model" ? "model" : "user";
      let msgText = "";
      if (typeof m.content === "string") msgText = m.content;
      else if (typeof m.text === "string") msgText = m.text;
      else if (typeof m.message === "string") msgText = m.message;
      else if (Array.isArray(m.parts)) {
        msgText = m.parts.map(
          (p) => p && typeof p === "object" && typeof p.text === "string" ? p.text : ""
        ).filter(Boolean).join("\n");
      }
      if (msgText.trim()) {
        contents.push({
          role,
          parts: [{ text: msgText.trim() }]
        });
      }
    }
  }
  if (directPrompt) {
    const last = contents[contents.length - 1];
    const lastText = last?.parts?.[0] && "text" in last.parts[0] ? last.parts[0].text : "";
    if (!last || last.role !== "user" || lastText !== directPrompt) {
      contents.push({
        role: "user",
        parts: [{ text: directPrompt }]
      });
    }
  } else if (contents.length > 0) {
    const lastUser = [...contents].reverse().find((c) => c.role === "user");
    const txt = lastUser?.parts?.[0] && "text" in lastUser.parts[0] ? lastUser.parts[0].text : "";
    directPrompt = txt || "";
  }
  if (contents.length === 0 && typeof body.contents === "string" && body.contents.trim()) {
    directPrompt = body.contents.trim();
    contents.push({ role: "user", parts: [{ text: directPrompt }] });
  }
  if (contents.length === 0 || !directPrompt) {
    return {
      ok: false,
      error: "Please enter a non-empty prompt or question before asking the AI."
    };
  }
  const reasoning = body.reasoning === "deep" ? "deep" : "fast";
  return {
    ok: true,
    contents,
    systemInstruction,
    userPrompt: directPrompt,
    reasoning
  };
}
function formatPreviewAiResponse(answerText, modelLabel) {
  const cleanText = answerText.trim();
  return {
    ok: true,
    reply: cleanText,
    answer: cleanText,
    response: cleanText,
    text: cleanText,
    message: cleanText,
    content: cleanText,
    model: modelLabel,
    choices: [
      {
        message: {
          role: "assistant",
          content: cleanText
        }
      }
    ]
  };
}

// src/data/extensionsCatalog.ts
var EXTENSIONS_MARKETPLACE_CURATED = [
  {
    id: "esbenp.prettier-vscode",
    name: "Prettier - Code formatter",
    publisher: "esbenp",
    version: "11.0.0",
    category: "Formatters & Linters",
    description: "Code formatter using prettier for JS, TS, CSS, HTML, JSON, and Markdown.",
    installed: false,
    enabled: false,
    downloadCount: 512e5,
    marketplaceUrl: "https://open-vsx.org/extension/esbenp/prettier-vscode",
    source: "marketplace"
  },
  {
    id: "dbaeumer.vscode-eslint",
    name: "ESLint",
    publisher: "dbaeumer",
    version: "3.0.10",
    category: "Formatters & Linters",
    description: "Integrates ESLint JavaScript & TypeScript diagnostics into your workspace.",
    installed: false,
    enabled: false,
    downloadCount: 394e5,
    marketplaceUrl: "https://open-vsx.org/extension/dbaeumer/vscode-eslint",
    source: "marketplace"
  },
  {
    id: "ms-python.python",
    name: "Python",
    publisher: "ms-python",
    version: "2025.2.0",
    category: "Languages",
    description: "Python IntelliSense, linting, debugging, formatting, and one-click script execution.",
    installed: false,
    enabled: false,
    downloadCount: 145e6,
    marketplaceUrl: "https://open-vsx.org/extension/ms-python/python",
    source: "marketplace"
  },
  {
    id: "bradlc.vscode-tailwindcss",
    name: "Tailwind CSS IntelliSense",
    publisher: "bradlc",
    version: "0.14.8",
    category: "Languages",
    description: "Intelligent Tailwind CSS tooling with autocomplete, syntax checks, and linting.",
    installed: false,
    enabled: false,
    downloadCount: 178e5,
    marketplaceUrl: "https://open-vsx.org/extension/bradlc/vscode-tailwindcss",
    source: "marketplace"
  },
  {
    id: "eamodio.gitlens",
    name: "GitLens \u2014 Git supercharged",
    publisher: "eamodio",
    version: "16.0.4",
    category: "Productivity",
    description: "Supercharge Git within HCE \u2014 visualize code authorship, diffs, branches, and commits.",
    installed: false,
    enabled: false,
    downloadCount: 365e5,
    marketplaceUrl: "https://open-vsx.org/extension/eamodio/gitlens",
    source: "marketplace"
  },
  {
    id: "ritwickdey.LiveServer",
    name: "Live Server",
    publisher: "ritwickdey",
    version: "5.7.9",
    category: "Productivity",
    description: "Launch a development local Server with live reload feature for static & dynamic pages.",
    installed: false,
    enabled: false,
    downloadCount: 54e6,
    marketplaceUrl: "https://open-vsx.org/extension/ritwickdey/LiveServer",
    source: "marketplace"
  },
  {
    id: "dracula-theme.theme-dracula",
    name: "Dracula Official",
    publisher: "dracula-theme",
    version: "2.25.1",
    category: "Themes",
    description: "Official Dracula Theme. A dark theme for many editors, shells, and more.",
    installed: false,
    enabled: false,
    themeId: "dracula",
    downloadCount: 78e5,
    marketplaceUrl: "https://open-vsx.org/extension/dracula-theme/theme-dracula",
    source: "marketplace"
  },
  {
    id: "GitHub.github-vscode-theme",
    name: "GitHub Theme",
    publisher: "GitHub",
    version: "6.3.5",
    category: "Themes",
    description: "GitHub Dark Default color theme.",
    installed: false,
    enabled: false,
    themeId: "github-dark",
    downloadCount: 162e5,
    marketplaceUrl: "https://open-vsx.org/extension/GitHub/github-vscode-theme",
    source: "marketplace"
  },
  {
    id: "zhuangtongfa.material-theme",
    name: "One Dark Pro",
    publisher: "binaryify",
    version: "3.18.2",
    category: "Themes",
    description: "The iconic One Dark color theme.",
    installed: false,
    enabled: false,
    themeId: "one-dark-pro",
    downloadCount: 109e5,
    marketplaceUrl: "https://open-vsx.org/extension/zhuangtongfa/material-theme",
    source: "marketplace"
  },
  {
    id: "rust-lang.rust-analyzer",
    name: "rust-analyzer",
    publisher: "rust-lang",
    version: "0.3.2200",
    category: "Languages",
    description: "Rust language support with diagnostics, completions, and Cargo integration.",
    installed: false,
    enabled: false,
    downloadCount: 65e5,
    marketplaceUrl: "https://open-vsx.org/extension/rust-lang/rust-analyzer",
    source: "marketplace"
  },
  {
    id: "golang.go",
    name: "Go",
    publisher: "golang",
    version: "0.44.0",
    category: "Languages",
    description: "Rich Go language support with diagnostics and IntelliSense.",
    installed: false,
    enabled: false,
    downloadCount: 112e5,
    marketplaceUrl: "https://open-vsx.org/extension/golang/Go",
    source: "marketplace"
  },
  {
    id: "PKief.material-icon-theme",
    name: "Material Icon Theme",
    publisher: "PKief",
    version: "5.14.1",
    category: "Productivity",
    description: "Material Design Icons for the file explorer.",
    installed: false,
    enabled: false,
    downloadCount: 258e5,
    marketplaceUrl: "https://open-vsx.org/extension/PKief/material-icon-theme",
    source: "marketplace"
  }
];

// src/utils/versionCompare.ts
function parseSemver(version) {
  const clean = version.trim().replace(/^v/i, "").split("-")[0].split("+")[0];
  const match = clean.match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3])
  };
}
function isNewerSemver(candidate, current) {
  const next = parseSemver(candidate);
  const curr = parseSemver(current);
  if (!next || !curr) return false;
  if (next.major !== curr.major) return next.major > curr.major;
  if (next.minor !== curr.minor) return next.minor > curr.minor;
  return next.patch > curr.patch;
}

// server/inlineCompletion.ts
function buildInlineCompletionPrompt({
  filePath,
  language,
  prefix,
  suffix,
  workspaceSummary
}) {
  const prefixLines = prefix.split("\n");
  const trimmedPrefix = prefixLines.slice(-120).join("\n").slice(-4500);
  const suffixLines = suffix.split("\n");
  const trimmedSuffix = suffixLines.slice(0, 40).join("\n").slice(0, 1500);
  const systemInstruction = [
    "You are an inline code completion engine inside Hafiz Code Editor (HCE).",
    "Predict ONLY the exact code text that should be inserted at <CURSOR> so it seamlessly connects the prefix and suffix.",
    "Rules:",
    "1. Output ONLY raw code \u2014 NEVER wrap output in markdown fences (```), NEVER add explanations, prose, or comments about what you wrote.",
    "2. Do NOT repeat characters already present at the end of the prefix or start of the suffix.",
    "3. Match the exact indentation, quote style, and conventions of the surrounding file.",
    "4. Keep completions concise and natural (usually the remainder of the current line or a short 1\u20138 line block).",
    "5. If no sensible continuation exists, return an empty string."
  ].join("\n");
  const userPrompt = [
    `File: ${filePath} (language: ${language})`,
    workspaceSummary ? `Workspace context: ${workspaceSummary}` : "",
    "Complete the code at <CURSOR>:",
    "<<<PREFIX>>>",
    trimmedPrefix,
    "<<<CURSOR>>>",
    "<<<SUFFIX>>>",
    trimmedSuffix,
    "<<<END>>>"
  ].filter(Boolean).join("\n");
  return { systemInstruction, userPrompt };
}
function cleanInlineCompletionOutput(rawText, prefix, suffix) {
  if (!rawText) return "";
  let text = rawText.replace(/\r\n/g, "\n");
  const fenceMatch = text.match(/^\s*```[a-zA-Z0-9_-]*\n([\s\S]*?)\n?```\s*$/);
  if (fenceMatch) {
    text = fenceMatch[1];
  } else {
    text = text.replace(/^\s*```[a-zA-Z0-9_-]*\n?/, "").replace(/\n?```\s*$/, "");
  }
  text = text.replace(/<<<?CURSOR>>>?/g, "");
  text = text.replace(/\n+$/g, "");
  if (!text.trim()) return "";
  const lastPrefixLine = prefix.split("\n").pop() ?? "";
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
  const lines = text.split("\n");
  if (lines.length > 12) {
    text = lines.slice(0, 12).join("\n");
  }
  return text.trimEnd();
}

// server/compilerDiagnostics.ts
function parseCompilerDiagnostics(logText) {
  if (!logText || !logText.trim()) return [];
  const diagnostics = [];
  const seen = /* @__PURE__ */ new Set();
  const pushUnique = (item) => {
    const key = `${item.file_path}:${item.line_number}:${item.error_code}:${item.error_message}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(item);
  };
  const lines = logText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const kotlinMatch = /^(e|w):\s+(?:file:\/\/)?(.+?):(\d+)(?::(\d+))?:?\s+(.+)$/i.exec(line);
    if (kotlinMatch) {
      const [, level, filePath, lineStr, colStr, message] = kotlinMatch;
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        column_number: colStr ? Number(colStr) : void 0,
        error_code: level.toLowerCase() === "w" ? "KOTLIN_WARN" : "KOTLIN_ERR",
        error_message: message.trim(),
        severity: level.toLowerCase() === "w" ? "warning" : "error",
        toolchain: "gradle-kotlin"
      });
      continue;
    }
    const tscParenMatch = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/i.exec(line);
    if (tscParenMatch) {
      const [, filePath, lineStr, colStr, sev, code, message] = tscParenMatch;
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        column_number: Number(colStr) || 1,
        error_code: code.toUpperCase(),
        error_message: message.trim(),
        severity: sev.toLowerCase() === "warning" ? "warning" : "error",
        toolchain: "typescript"
      });
      continue;
    }
    const colonErrorMatch = /^([^\s][^:]*\.[a-zA-Z0-9]+):(\d+)(?::(\d+))?:\s*(?:(error|warning)\s*(TS\d+)?:)?\s*(.+)$/i.exec(
      line
    );
    if (colonErrorMatch) {
      const [, filePath, lineStr, colStr, sev, code, message] = colonErrorMatch;
      if (!filePath.startsWith("http") && (sev || /syntax|error|unexpected|cannot|failed|expected/i.test(message))) {
        pushUnique({
          file_path: filePath.trim(),
          line_number: Number(lineStr) || 1,
          column_number: colStr ? Number(colStr) : void 0,
          error_code: code ? code.toUpperCase() : "BUILD_ERR",
          error_message: message.trim(),
          severity: sev?.toLowerCase() === "warning" ? "warning" : "error",
          toolchain: code ? "typescript" : "esbuild-vite"
        });
        continue;
      }
    }
    const pyFileMatch = /^File\s+"([^"]+)",\s+line\s+(\d+)/i.exec(line);
    if (pyFileMatch) {
      const [, filePath, lineStr] = pyFileMatch;
      let errMsg = "Python error";
      let errCode = "PYTHON_ERR";
      for (let j = i + 1; j < Math.min(lines.length, i + 5); j++) {
        const nextLine = lines[j].trim();
        const pyExc = /^([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception)):\s*(.+)$/.exec(nextLine);
        if (pyExc) {
          errCode = pyExc[1];
          errMsg = `${pyExc[1]}: ${pyExc[2]}`;
          break;
        }
      }
      pushUnique({
        file_path: filePath.trim(),
        line_number: Number(lineStr) || 1,
        error_code: errCode,
        error_message: errMsg,
        severity: "error",
        toolchain: "python"
      });
      continue;
    }
    const verifierMatch = /^([^\s:]+\.[a-zA-Z0-9]+)(?:\s+\([^)]+\))?:\s+(Syntax error|Invalid JSON|Referenced local asset.+|Python compile error)\s*[—-]?\s*(.*)$/i.exec(
      line
    );
    if (verifierMatch) {
      const [, filePath, kind, rest] = verifierMatch;
      const lineExtract = /:(\d+):(\d+)/.exec(rest);
      pushUnique({
        file_path: filePath.trim(),
        line_number: lineExtract ? Number(lineExtract[1]) : 1,
        column_number: lineExtract ? Number(lineExtract[2]) : void 0,
        error_code: kind.toUpperCase().replace(/[^A-Z0-9]+/g, "_"),
        error_message: rest ? `${kind}: ${rest}`.trim() : kind,
        severity: "error",
        toolchain: "generic"
      });
    }
  }
  if (diagnostics.length === 0) {
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (/^(?:FAILURE:|ERROR:|SyntaxError:|TypeError:|ReferenceError:|ModuleNotFoundError:|ImportError:)/i.test(line)) {
        pushUnique({
          file_path: "workspace",
          line_number: 1,
          error_code: "COMPILER_ERROR",
          error_message: line,
          severity: "error",
          toolchain: "generic"
        });
      }
    }
  }
  return diagnostics;
}

// server/packageRegistry.ts
var CURATED_FALLBACKS = {
  npm: [
    {
      ecosystem: "npm",
      name: "electron",
      version: "^33.2.0",
      description: "Build cross platform desktop apps with JavaScript, HTML, and CSS",
      installHint: "npm install --save-dev electron"
    },
    {
      ecosystem: "npm",
      name: "electron-builder",
      version: "^25.1.8",
      description: "Complete solution to package and build Electron apps for Windows (.exe), macOS (.dmg), and Linux (.AppImage)",
      installHint: "npm install --save-dev electron-builder"
    },
    {
      ecosystem: "npm",
      name: "@google/genai",
      version: "^1.4.0",
      description: "Official Google Gen AI TypeScript SDK for Gemini models",
      installHint: "npm install @google/genai"
    },
    {
      ecosystem: "npm",
      name: "express",
      version: "^4.21.2",
      description: "Fast, unopinionated, minimalist web framework for Node.js",
      installHint: "npm install express"
    }
  ],
  pypi: [
    {
      ecosystem: "pypi",
      name: "PySide6",
      version: "6.8.1",
      description: "Official Python bindings for Qt6 GUI desktop applications",
      installHint: "pip install PySide6"
    },
    {
      ecosystem: "pypi",
      name: "customtkinter",
      version: "5.2.2",
      description: "Modern and customizable Python UI library based on Tkinter",
      installHint: "pip install customtkinter"
    },
    {
      ecosystem: "pypi",
      name: "pywebview",
      version: "5.3.2",
      description: "Build lightweight native GUI desktop wrappers around HTML/JS web apps",
      installHint: "pip install pywebview"
    },
    {
      ecosystem: "pypi",
      name: "pyinstaller",
      version: "6.11.1",
      description: "Bundles Python applications and dependencies into standalone .exe / .app / AppImage executables",
      installHint: "pip install pyinstaller"
    },
    {
      ecosystem: "pypi",
      name: "google-genai",
      version: "1.5.0",
      description: "Official Google Gen AI Python SDK",
      installHint: "pip install google-genai"
    }
  ],
  maven: [
    {
      ecosystem: "maven",
      name: "androidx.compose.material3:material3",
      version: "1.3.1",
      description: "Jetpack Compose Material Design 3 UI components for Android",
      installHint: 'implementation("androidx.compose.material3:material3:1.3.1")'
    },
    {
      ecosystem: "maven",
      name: "androidx.activity:activity-compose",
      version: "1.9.3",
      description: "Compose integration with Android Activity",
      installHint: 'implementation("androidx.activity:activity-compose:1.9.3")'
    },
    {
      ecosystem: "maven",
      name: "androidx.navigation:navigation-compose",
      version: "2.8.5",
      description: "Jetpack Navigation integration for Compose",
      installHint: 'implementation("androidx.navigation:navigation-compose:2.8.5")'
    },
    {
      ecosystem: "maven",
      name: "org.robolectric:robolectric",
      version: "4.14.1",
      description: "Android unit testing framework running fast in local JVM",
      installHint: 'testImplementation("org.robolectric:robolectric:4.14.1")'
    }
  ]
};
function sanitizeQuery(raw) {
  return raw.trim().replace(/[^\w.@:/+\-\s]/g, " ").replace(/\s+/g, " ").slice(0, 120);
}
async function searchPackageRegistry(ecosystemInput, queryInput) {
  const ecoLower = (ecosystemInput || "npm").trim().toLowerCase();
  const ecosystem = ecoLower === "pypi" || ecoLower === "python" || ecoLower === "pip" ? "pypi" : ecoLower === "maven" || ecoLower === "gradle" || ecoLower === "android" || ecoLower === "kotlin" ? "maven" : "npm";
  const query = sanitizeQuery(queryInput);
  if (!query) {
    return {
      ecosystem,
      query,
      source: "curated-fallback",
      packages: CURATED_FALLBACKS[ecosystem]
    };
  }
  try {
    if (ecosystem === "npm") {
      const url = `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(query)}&size=6`;
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "Hafiz-Code-Editor" },
        signal: AbortSignal.timeout(5e3)
      });
      if (res.ok) {
        const data = await res.json();
        const packages = (data.objects ?? []).filter((o) => o.package?.name).map((o) => ({
          ecosystem: "npm",
          name: o.package.name,
          version: o.package.version || "latest",
          description: o.package.description || "",
          installHint: `npm install ${o.package.name}`,
          homepage: o.package.links?.homepage || o.package.links?.npm
        }));
        if (packages.length > 0) {
          return { ecosystem, query, source: "live-registry", packages };
        }
      }
    } else if (ecosystem === "pypi") {
      const pkgSlug = query.split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9._-]/g, "");
      if (pkgSlug) {
        const url = `https://pypi.org/pypi/${encodeURIComponent(pkgSlug)}/json`;
        const res = await fetch(url, {
          headers: { Accept: "application/json", "User-Agent": "Hafiz-Code-Editor" },
          signal: AbortSignal.timeout(5e3)
        });
        if (res.ok) {
          const data = await res.json();
          if (data.info?.name) {
            return {
              ecosystem,
              query,
              source: "live-registry",
              packages: [
                {
                  ecosystem: "pypi",
                  name: data.info.name,
                  version: data.info.version || "latest",
                  description: data.info.summary || "",
                  installHint: `pip install ${data.info.name}==${data.info.version || ""}`.replace(/==$/, ""),
                  homepage: data.info.home_page || data.info.project_url
                }
              ]
            };
          }
        }
      }
    } else if (ecosystem === "maven") {
      const url = `https://search.maven.org/solrsearch/select?q=${encodeURIComponent(query)}&rows=6&wt=json`;
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "Hafiz-Code-Editor" },
        signal: AbortSignal.timeout(5e3)
      });
      if (res.ok) {
        const data = await res.json();
        const packages = (data.response?.docs ?? []).filter((d) => d.g && d.a).map((d) => {
          const coord = `${d.g}:${d.a}`;
          const ver = d.latestVersion || "1.0.0";
          return {
            ecosystem: "maven",
            name: coord,
            version: ver,
            description: `Maven Central artifact ${coord}`,
            installHint: `implementation("${coord}:${ver}")`,
            homepage: `https://central.sonatype.com/artifact/${d.g}/${d.a}/${ver}`
          };
        });
        if (packages.length > 0) {
          return { ecosystem, query, source: "live-registry", packages };
        }
      }
    }
  } catch {
  }
  const lowerQ = query.toLowerCase();
  const matched = CURATED_FALLBACKS[ecosystem].filter(
    (p) => p.name.toLowerCase().includes(lowerQ) || p.description.toLowerCase().includes(lowerQ)
  );
  return {
    ecosystem,
    query,
    source: "curated-fallback",
    packages: matched.length > 0 ? matched : CURATED_FALLBACKS[ecosystem],
    warning: "Live registry search unavailable or returned no exact match; showing verified compatible package versions."
  };
}

// server/workspaceTools.ts
var IGNORED_TREE_SEGMENTS = /* @__PURE__ */ new Set([".git", "build", "node_modules", ".gradle", "__pycache__", ".venv", "dist"]);
function isIgnoredWorkspacePath(relPath) {
  const segments = relPath.split("/").filter(Boolean);
  return segments.some((seg) => IGNORED_TREE_SEGMENTS.has(seg));
}
function listDirectoryTree(fileMap, folders, targetPath = "", maxDepth = 6) {
  const validatedRoot = validateWorkspaceRelativePath(targetPath || "", {
    allowEmpty: true,
    allowDotDir: true
  });
  if (!validatedRoot.ok) {
    return { entries: [], truncated: false };
  }
  const cleanRoot = validatedRoot.path;
  const safeMaxDepth = Math.max(1, Math.min(12, Math.floor(maxDepth || 6)));
  const entries = [];
  const seenFolders = /* @__PURE__ */ new Set();
  const withinTarget = (p) => {
    if (!cleanRoot) return true;
    return p === cleanRoot || p.startsWith(`${cleanRoot}/`);
  };
  const relativeDepth = (p) => {
    const sub = cleanRoot ? p === cleanRoot ? "" : p.slice(cleanRoot.length + 1) : p;
    if (!sub) return 0;
    return sub.split("/").filter(Boolean).length;
  };
  const recordFolderChain = (relFilePath) => {
    const parts = relFilePath.split("/").filter(Boolean);
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join("/");
      if (isIgnoredWorkspacePath(folder) || !withinTarget(folder)) continue;
      if (relativeDepth(folder) <= safeMaxDepth && !seenFolders.has(folder)) {
        seenFolders.add(folder);
        entries.push({ path: folder, type: "folder" });
      }
    }
  };
  for (const folder of folders) {
    const clean = folder.replace(/^\/+|\/+$/g, "");
    if (!clean || isIgnoredWorkspacePath(clean) || !withinTarget(clean)) continue;
    if (relativeDepth(clean) <= safeMaxDepth && !seenFolders.has(clean)) {
      seenFolders.add(clean);
      entries.push({ path: clean, type: "folder" });
    }
  }
  for (const [filePath, content] of fileMap.entries()) {
    const clean = filePath.replace(/^\/+/, "");
    if (!clean || isIgnoredWorkspacePath(clean) || !withinTarget(clean)) continue;
    recordFolderChain(clean);
    if (relativeDepth(clean) <= safeMaxDepth) {
      entries.push({
        path: clean,
        type: "file",
        lines: content.split("\n").length
      });
    }
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  const truncated = entries.length > 300;
  return {
    entries: truncated ? entries.slice(0, 300) : entries,
    truncated
  };
}
function searchCodebaseRegex(fileMap, regexPattern, fileExtensionFilter) {
  const pattern = (regexPattern || "").trim();
  if (!pattern) {
    return { matches: [], error: "regex_pattern cannot be empty." };
  }
  let regex;
  try {
    regex = new RegExp(pattern, "i");
  } catch (err) {
    return {
      matches: [],
      error: `Invalid regex pattern "${pattern}": ${err instanceof Error ? err.message : String(err)}`
    };
  }
  const extFilter = (fileExtensionFilter || "").split(",").map((e) => e.trim().toLowerCase().replace(/^\*/, "").replace(/^\./, "")).filter(Boolean);
  const matches = [];
  const sortedPaths = Array.from(fileMap.keys()).sort();
  for (const filePath of sortedPaths) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes(".") ? filePath.split(".").pop()?.toLowerCase() ?? "" : "";
      if (!extFilter.includes(ext)) continue;
    }
    const content = fileMap.get(filePath) ?? "";
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (regex.test(lines[i])) {
        matches.push({
          path: filePath,
          line: i + 1,
          text: lines[i].trim().slice(0, 220)
        });
        if (matches.length >= 80) {
          return { matches };
        }
      }
    }
  }
  return { matches };
}
function readFileLinesWindow(fileMap, targetPath, startLine = 1, endLine) {
  const checked = validateWorkspaceRelativePath(targetPath || "");
  if (!checked.ok) {
    return { ok: false, error: checked.error };
  }
  const clean = checked.path;
  const content = fileMap.get(clean);
  if (content === void 0) {
    return { ok: false, error: `File not found: ${clean || targetPath}` };
  }
  const allLines = content.split("\n");
  const safeStart = Math.max(1, Math.floor(startLine || 1));
  const safeEnd = typeof endLine === "number" && endLine >= safeStart ? Math.min(allLines.length, Math.floor(endLine)) : Math.min(allLines.length, safeStart + 249);
  const numbered = allLines.slice(safeStart - 1, safeEnd).map((lineText, idx) => `${safeStart + idx}: ${lineText}`).join("\n");
  return {
    ok: true,
    path: clean,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeEnd,
    content: numbered
  };
}
function applyContiguousPatch(originalContent, targetBlock, replacementBlock) {
  if (!targetBlock) {
    return { ok: false, error: "target_block cannot be empty." };
  }
  const normalizedOrig = originalContent.replace(/\r\n/g, "\n");
  const normalizedTarget = targetBlock.replace(/\r\n/g, "\n");
  const normalizedReplacement = replacementBlock.replace(/\r\n/g, "\n");
  const firstIdx = normalizedOrig.indexOf(normalizedTarget);
  if (firstIdx === -1) {
    return {
      ok: false,
      error: "target_block was not found verbatim in the file. Call read_file_lines first to copy exact lines."
    };
  }
  const secondIdx = normalizedOrig.indexOf(normalizedTarget, firstIdx + 1);
  if (secondIdx !== -1) {
    return {
      ok: false,
      error: "target_block matched multiple locations in the file. Include more surrounding lines so it is unique."
    };
  }
  const updatedContent = normalizedOrig.slice(0, firstIdx) + normalizedReplacement + normalizedOrig.slice(firstIdx + normalizedTarget.length);
  return { ok: true, updatedContent };
}

// server/uiSnapshot.ts
import { execFile as execFile5 } from "node:child_process";
import crypto3 from "node:crypto";
import fs6 from "node:fs/promises";
import os4 from "node:os";
import path6 from "node:path";
import { promisify as promisify5 } from "node:util";
var execFileAsync5 = promisify5(execFile5);
function getChromeCandidates(platform = process.platform, env = process.env) {
  const explicit = env.CHROME_PATH?.trim() || "";
  if (platform === "win32") {
    const programFiles = env.ProgramFiles || env.ProgramW6432 || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || "";
    return [
      explicit,
      localAppData ? path6.win32.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
      path6.win32.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path6.win32.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path6.win32.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path6.win32.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      localAppData ? path6.win32.join(localAppData, "Chromium", "Application", "chrome.exe") : ""
    ].filter(Boolean);
  }
  if (platform === "darwin") {
    return [
      explicit,
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium"
    ].filter(Boolean);
  }
  return [
    "/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell",
    explicit,
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/microsoft-edge"
  ].filter(Boolean);
}
var activeSnapshots = /* @__PURE__ */ new Map();
function registerSnapshotSession(filesMap) {
  const cutoff = Date.now() - 10 * 60 * 1e3;
  for (const [key, sess] of activeSnapshots.entries()) {
    if (sess.createdAt < cutoff) {
      activeSnapshots.delete(key);
    }
  }
  const id = crypto3.randomBytes(12).toString("hex");
  const token = crypto3.randomBytes(16).toString("hex");
  activeSnapshots.set(id, {
    id,
    token,
    files: new Map(filesMap),
    createdAt: Date.now()
  });
  return { id, token };
}
function verifySnapshotToken(snapId, candidateToken) {
  const sess = activeSnapshots.get(snapId);
  if (!sess || typeof candidateToken !== "string" || !candidateToken) return false;
  const a = Buffer.from(sess.token, "utf8");
  const b = Buffer.from(candidateToken.trim(), "utf8");
  if (a.length !== b.length) return false;
  return crypto3.timingSafeEqual(a, b);
}
function getSnapshotFile(snapId, relPath) {
  const sess = activeSnapshots.get(snapId);
  if (!sess) return void 0;
  const checked = validateWorkspaceRelativePath(relPath, { allowEmpty: true, allowDotDir: true });
  if (!checked.ok) return void 0;
  const clean = checked.path || "index.html";
  return sess.files.get(clean) ?? sess.files.get(`public/${clean}`) ?? sess.files.get("index.html") ?? sess.files.get("public/index.html");
}
async function findHeadlessBrowserBinary() {
  for (const candidate of getChromeCandidates()) {
    try {
      await fs6.access(candidate);
      return candidate;
    } catch {
    }
  }
  return null;
}
function auditHtmlAccessibilityAndLayout(htmlContent) {
  const scriptErrorsRisk = [];
  const hasTitle = /<title\b[^>]*>[\s\S]*?<\/title>/i.test(htmlContent);
  const hasLangAttr = /<html\b[^>]*\blang=/i.test(htmlContent);
  const hasViewportMeta = /<meta\b[^>]*name=["']viewport["']/i.test(htmlContent);
  const hasMainHeading = /<h1\b[^>]*>/i.test(htmlContent);
  if (!hasTitle) scriptErrorsRisk.push("Missing <title> tag in HTML document.");
  if (!hasViewportMeta) scriptErrorsRisk.push('Missing responsive <meta name="viewport"> tag.');
  if (/<img\b(?![^>]*\balt=)[^>]*>/i.test(htmlContent)) {
    scriptErrorsRisk.push("Image element found without descriptive alt attribute.");
  }
  return {
    hasTitle,
    hasLangAttr,
    hasViewportMeta,
    hasMainHeading,
    scriptErrorsRisk
  };
}
async function captureUiScreenshot(params) {
  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));
  const candidateEntries = [
    params.entryPath?.replace(/^\/+/, ""),
    "index.html",
    "public/index.html",
    "web/index.html",
    "src/index.html"
  ].filter((x) => Boolean(x));
  let resolvedEntry = "";
  for (const cand of candidateEntries) {
    if (params.filesMap.has(cand)) {
      resolvedEntry = cand;
      break;
    }
  }
  if (!resolvedEntry) {
    for (const key of params.filesMap.keys()) {
      if (key.toLowerCase().endsWith(".html")) {
        resolvedEntry = key;
        break;
      }
    }
  }
  if (!resolvedEntry) {
    return {
      captured: false,
      entryPath: params.entryPath || "index.html",
      width,
      height,
      layoutAudit: {
        hasTitle: false,
        hasLangAttr: false,
        hasViewportMeta: false,
        hasMainHeading: false,
        scriptErrorsRisk: ["No HTML entry file found in workspace to render UI snapshot."]
      },
      error: "No HTML entry file found in workspace for browser rendering."
    };
  }
  const htmlText = params.filesMap.get(resolvedEntry) ?? "";
  const layoutAudit = auditHtmlAccessibilityAndLayout(htmlText);
  const browserBin = await findHeadlessBrowserBinary();
  if (!browserBin) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: "Headless Chromium binary not available on host."
    };
  }
  const checkedEntry = validateWorkspaceRelativePath(resolvedEntry);
  if (!checkedEntry.ok) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: checkedEntry.error
    };
  }
  const { id: snapId, token: snapToken } = registerSnapshotSession(params.filesMap);
  const outPng = path6.join(os4.tmpdir(), `hce-snap-${snapId}.png`);
  const encodedEntry = checkedEntry.path.split("/").map(encodeURIComponent).join("/");
  const targetUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snapId}/${encodedEntry}?st=${encodeURIComponent(snapToken)}`;
  try {
    await execFileAsync5(
      browserBin,
      [
        "--headless",
        "--no-sandbox",
        "--disable-gpu",
        "--virtual-time-budget=2500",
        `--window-size=${width},${height}`,
        `--screenshot=${outPng}`,
        targetUrl
      ],
      {
        timeout: 15e3,
        env: buildSanitizedChildEnv(os4.tmpdir())
      }
    );
    const pngBuffer = await fs6.readFile(outPng);
    return {
      captured: true,
      entryPath: resolvedEntry,
      width,
      height,
      pngBase64: pngBuffer.toString("base64"),
      layoutAudit
    };
  } catch (err) {
    return {
      captured: false,
      entryPath: resolvedEntry,
      width,
      height,
      layoutAudit,
      error: err instanceof Error ? err.message : "Failed to capture headless browser screenshot."
    };
  } finally {
    activeSnapshots.delete(snapId);
    await fs6.rm(outPng, { force: true }).catch(() => void 0);
  }
}

// server/appBuilder.ts
import { execFile as execFile6 } from "node:child_process";
import crypto4 from "node:crypto";
import fs7 from "node:fs/promises";
import os5 from "node:os";
import path7 from "node:path";
import { promisify as promisify6 } from "node:util";
import JSZip from "jszip";
var execFileAsync6 = promisify6(execFile6);
var BUILDS_ROOT = path7.join(os5.tmpdir(), "hce-builds");
function sanitizeSlug(raw, fallback = "hce-app") {
  const cleaned = (raw || fallback).trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || fallback;
}
function validateAndNormalizePackageId(raw, appSlug) {
  if (raw !== void 0 && raw.trim() !== "") {
    const trimmed = raw.trim();
    if (/[\0\r\n"'`$\\/\s]/.test(trimmed) || trimmed.length > 128) {
      return { ok: false, error: "Invalid package_id parameter: contains disallowed characters." };
    }
    const lowered = trimmed.toLowerCase();
    if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(lowered)) {
      return {
        ok: false,
        error: `Invalid package_id "${trimmed}". Expected reverse-domain format like "com.example.myapp".`
      };
    }
    return { ok: true, packageId: lowered };
  }
  const safeTail = appSlug.toLowerCase().replace(/[^a-z0-9]/g, "") || "app";
  return { ok: true, packageId: `com.hce.${safeTail}` };
}
function resolveSafeBuildArtifactPath(buildId, filename) {
  if (!/^[a-f0-9]{16,32}$/.test(buildId)) return null;
  const baseName = path7.basename(filename);
  if (baseName !== filename || !/^[A-Za-z0-9._-]+$/.test(baseName)) return null;
  const baseDir = path7.resolve(BUILDS_ROOT);
  const buildDir = path7.resolve(baseDir, buildId);
  if (!buildDir.startsWith(baseDir + path7.sep)) return null;
  const resolvedFile = path7.resolve(buildDir, baseName);
  if (!resolvedFile.startsWith(buildDir + path7.sep)) return null;
  return resolvedFile;
}
function sanitizeAppDisplayName(raw) {
  const cleaned = (raw || "HCE App").replace(/[\0\r\n"'`$\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return cleaned || "HCE App";
}
async function validatePythonFiles(fileMap, tempDir) {
  const errors = [];
  const diagnostics = [];
  const pyEntries = Array.from(fileMap.entries()).filter(
    ([p]) => p.toLowerCase().endsWith(".py")
  );
  if (pyEntries.length === 0) return { errors, diagnostics };
  const pyCheckRoot = path7.join(tempDir, "pycheck");
  await fs7.mkdir(pyCheckRoot, { recursive: true });
  const pyResolved = await resolveExecutable("python3");
  if (!pyResolved) {
    return { errors, diagnostics };
  }
  for (const [relPath, content] of pyEntries.slice(0, 30)) {
    const dest = resolveConfinedWorkspacePath(pyCheckRoot, relPath);
    await fs7.mkdir(path7.dirname(dest), { recursive: true });
    await fs7.writeFile(dest, content, "utf8");
    try {
      const spec = await buildSafeSpawnCommand(pyResolved, ["-m", "py_compile", dest]);
      await execFileAsync6(spec.command, spec.args, {
        timeout: 5e3,
        windowsHide: true,
        env: buildSanitizedChildEnv(pyCheckRoot)
      });
    } catch (err) {
      const stderr = err.stderr || String(err);
      const normalized = stderr.replace(pyCheckRoot + path7.sep, "");
      errors.push(`${relPath}: ${normalized.trim()}`);
      diagnostics.push(...parseCompilerDiagnostics(normalized));
    }
  }
  return { errors, diagnostics };
}
function generateAndroidScaffoldIfMissing(params) {
  const out = new Map(params.fileMap);
  const pkgPath = params.packageId.replace(/\./g, "/");
  const hasGradle = Array.from(out.keys()).some(
    (k) => k === "build.gradle.kts" || k === "app/build.gradle.kts" || k === "app/build.gradle"
  );
  const htmlEntry = out.has("index.html") ? "index.html" : out.has("public/index.html") ? "public/index.html" : "";
  if (!hasGradle) {
    out.set(
      "settings.gradle.kts",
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
      "build.gradle.kts",
      `plugins {
    id("com.android.application") version "8.7.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.21" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.0.21" apply false
}
`
    );
    out.set(
      "app/build.gradle.kts",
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
      "app/src/main/AndroidManifest.xml",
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
    if (htmlEntry) {
      for (const [k, v] of params.fileMap.entries()) {
        if (!k.startsWith("app/") && !k.startsWith("gradle/")) {
          out.set(`app/src/main/assets/www/${k.replace(/^public\//, "")}`, v);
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
  if (!out.has(".github/workflows/build-apk.yml")) {
    out.set(
      ".github/workflows/build-apk.yml",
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
function generateDesktopPackagingFiles(params) {
  const out = new Map(params.fileMap);
  const pyFiles = Array.from(out.keys()).filter((p) => p.toLowerCase().endsWith(".py"));
  const defaultPyEntry = params.entryPath && params.entryPath.endsWith(".py") && out.has(params.entryPath) ? params.entryPath : pyFiles.find((p) => /(?:^|\/)(main|app|run|gui|desktop)\.py$/i.test(p)) || pyFiles[0] || "main.py";
  if (params.isPythonProject) {
    if (!out.has("requirements.txt")) {
      const combinedPy = pyFiles.map((f) => out.get(f) ?? "").join("\n");
      const reqs = ["pyinstaller>=6.10.0"];
      if (/PySide6/i.test(combinedPy)) reqs.push("PySide6>=6.8.0");
      if (/customtkinter/i.test(combinedPy)) reqs.push("customtkinter>=5.2.2");
      if (/webview/i.test(combinedPy)) reqs.push("pywebview>=5.3.0");
      out.set("requirements.txt", reqs.join("\n") + "\n");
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
      "installer/windows-setup.iss",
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
      "build_windows_installer.bat",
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
      "build_macos_dmg.sh",
      `#!/usr/bin/env bash
set -euo pipefail
python3 -m pip install -r requirements.txt
pyinstaller --noconfirm --windowed --name "${params.appSlug}" "${defaultPyEntry}"
hdiutil create -volname "${params.appName}" -srcfolder "dist/${params.appSlug}.app" -ov -format UDZO "dist/${params.appSlug}.dmg"
`
    );
    out.set(
      "build_linux_appimage.sh",
      `#!/usr/bin/env bash
set -euo pipefail
python3 -m pip install -r requirements.txt
pyinstaller --noconfirm --onefile --windowed --name "${params.appSlug}" "${defaultPyEntry}"
echo "Built standalone binary at dist/${params.appSlug}"
`
    );
    out.set(
      ".github/workflows/build-desktop-installers.yml",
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
  const webHtml = out.has("index.html") ? "index.html" : out.has("public/index.html") ? "public/index.html" : "index.html";
  if (!out.has("electron/main.cjs")) {
    out.set(
      "electron/main.cjs",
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
  if (!out.has("electron-builder.yml")) {
    out.set(
      "electron-builder.yml",
      `appId: com.hce.${params.appSlug.toLowerCase().replace(/[^a-z0-9]/g, "")}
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
  if (!out.has("package.json")) {
    out.set(
      "package.json",
      JSON.stringify(
        {
          name: params.appSlug.toLowerCase(),
          version: "1.0.0",
          description: `${params.appName} Desktop Application`,
          main: "electron/main.cjs",
          scripts: {
            start: "electron .",
            "dist:win": "electron-builder --win nsis",
            "dist:mac": "electron-builder --mac dmg",
            "dist:linux": "electron-builder --linux AppImage"
          },
          devDependencies: {
            electron: "^33.2.0",
            "electron-builder": "^25.1.8"
          }
        },
        null,
        2
      ) + "\n"
    );
  }
  out.set(
    ".github/workflows/build-desktop-installers.yml",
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
async function buildDeliverablePackage(params) {
  const validatedFilesMap = /* @__PURE__ */ new Map();
  for (const [rawPath, content] of params.filesMap.entries()) {
    const checked = validateWorkspaceRelativePath(rawPath);
    if (!checked.ok) {
      return {
        ok: false,
        errors: [`Invalid file path in build package: ${checked.error}`],
        diagnostics: []
      };
    }
    validatedFilesMap.set(checked.path, content);
  }
  let safeEntryPath;
  if (params.entryPath && params.entryPath.trim()) {
    const checkedEntry = validateWorkspaceRelativePath(params.entryPath);
    if (!checkedEntry.ok || /['"`$\\]/.test(checkedEntry.path)) {
      return {
        ok: false,
        errors: [`Invalid entryPath parameter: ${!checkedEntry.ok ? checkedEntry.error : "disallowed characters"}`],
        diagnostics: []
      };
    }
    safeEntryPath = checkedEntry.path;
  }
  const validTargets = [
    "android-apk",
    "windows-exe",
    "desktop-python",
    "macos-dmg",
    "linux-appimage",
    "source-zip"
  ];
  if (!validTargets.includes(params.target)) {
    return {
      ok: false,
      errors: [`Unsupported build target: ${String(params.target)}`],
      diagnostics: []
    };
  }
  const appName = sanitizeAppDisplayName(params.appName);
  const appSlug = sanitizeSlug(appName, "hce-app");
  const pkgValidation = validateAndNormalizePackageId(params.packageId, appSlug);
  if (!pkgValidation.ok) {
    return {
      ok: false,
      errors: [pkgValidation.error],
      diagnostics: []
    };
  }
  const buildId = crypto4.randomBytes(10).toString("hex");
  const buildDir = path7.join(BUILDS_ROOT, buildId);
  await fs7.mkdir(buildDir, { recursive: true });
  const workTmp = await fs7.mkdtemp(path7.join(os5.tmpdir(), "hce-compile-"));
  try {
    const pyCheck = await validatePythonFiles(validatedFilesMap, workTmp);
    if (pyCheck.errors.length > 0) {
      return {
        ok: false,
        errors: pyCheck.errors,
        diagnostics: pyCheck.diagnostics,
        commandOutput: pyCheck.errors.join("\n")
      };
    }
    const jsonErrors = [];
    for (const [relPath, content] of validatedFilesMap.entries()) {
      if (relPath.toLowerCase().endsWith(".json")) {
        try {
          JSON.parse(content);
        } catch (err) {
          jsonErrors.push(`${relPath}: Invalid JSON \u2014 ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    if (jsonErrors.length > 0) {
      return {
        ok: false,
        errors: jsonErrors,
        diagnostics: parseCompilerDiagnostics(jsonErrors.join("\n")),
        commandOutput: jsonErrors.join("\n")
      };
    }
    let bundleMap;
    let filename = `${appSlug}-bundle.zip`;
    let compiledBinary = false;
    let instructions = "";
    let summary = "";
    if (params.target === "android-apk") {
      const packageId = pkgValidation.packageId;
      bundleMap = generateAndroidScaffoldIfMissing({
        fileMap: validatedFilesMap,
        appName,
        packageId
      });
      const gradleResolved = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ? await resolveExecutable("gradle") : null;
      const hasGradle = Boolean(gradleResolved) && await commandExistsOnHost("gradle");
      if (hasGradle && gradleResolved) {
        for (const [rel, content] of bundleMap.entries()) {
          const dest = resolveConfinedWorkspacePath(workTmp, rel);
          await fs7.mkdir(path7.dirname(dest), { recursive: true });
          await fs7.writeFile(dest, content, "utf8");
        }
        try {
          const androidExtraEnv = {};
          if (process.env.ANDROID_HOME) androidExtraEnv.ANDROID_HOME = process.env.ANDROID_HOME;
          if (process.env.ANDROID_SDK_ROOT) androidExtraEnv.ANDROID_SDK_ROOT = process.env.ANDROID_SDK_ROOT;
          if (process.env.JAVA_HOME) androidExtraEnv.JAVA_HOME = process.env.JAVA_HOME;
          const gradleSpec = await buildSafeSpawnCommand(gradleResolved, [
            "assembleDebug",
            "--no-daemon"
          ]);
          await execFileAsync6(gradleSpec.command, gradleSpec.args, {
            cwd: workTmp,
            timeout: 12e4,
            windowsHide: true,
            windowsVerbatimArguments: gradleSpec.windowsVerbatimArguments,
            env: buildSanitizedChildEnv(workTmp, androidExtraEnv)
          });
          const apkCandidate = path7.join(workTmp, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
          const apkBytes = await fs7.readFile(apkCandidate);
          filename = `${appSlug}-debug.apk`;
          const outFile2 = path7.join(buildDir, filename);
          await fs7.writeFile(outFile2, apkBytes);
          compiledBinary = true;
          summary = `Compiled native Android debug APK (${filename}) via Gradle.`;
          instructions = "Transfer app-debug.apk to an Android device (enable Install unknown apps) or drag onto an Android Emulator.";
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
              instructions
            }
          };
        } catch (err) {
          const execErr = err;
          const log = [execErr.stdout, execErr.stderr, execErr.message].filter(Boolean).join("\n");
          return {
            ok: false,
            errors: [log || "Gradle assembleDebug failed."],
            diagnostics: parseCompilerDiagnostics(log),
            commandOutput: log
          };
        }
      }
      filename = `${appSlug}-Android-APK-Kit.zip`;
      summary = "Packaged complete Gradle Kotlin DSL Android Studio & GitHub Actions APK build kit (native Android SDK/Gradle is not installed in this Linux cloud container).";
      instructions = "Extract the ZIP, open in Android Studio or run `gradle assembleDebug` locally, OR push to GitHub to trigger `.github/workflows/build-apk.yml` and download your compiled `.apk` artifact.";
    } else if (params.target === "windows-exe" || params.target === "desktop-python" || params.target === "macos-dmg" || params.target === "linux-appimage") {
      const pyCount = Array.from(validatedFilesMap.keys()).filter((k) => k.endsWith(".py")).length;
      const webCount = Array.from(validatedFilesMap.keys()).filter((k) => /\.(html|tsx|jsx|ts|js)$/i.test(k)).length;
      const isPythonProject = params.target === "desktop-python" || pyCount > 0 && pyCount >= webCount || pyCount > 0 && !validatedFilesMap.has("package.json");
      const prepared = generateDesktopPackagingFiles({
        fileMap: validatedFilesMap,
        appName,
        appSlug,
        entryPath: safeEntryPath,
        isPythonProject
      });
      bundleMap = prepared.bundleMap;
      if (prepared.isPython) {
        filename = params.target === "macos-dmg" ? `${appSlug}-macOS-Python-Installer-Kit.zip` : params.target === "linux-appimage" ? `${appSlug}-Linux-Python-Installer-Kit.zip` : `${appSlug}-Windows-Python-Installer-Kit.zip`;
        summary = `Validated Python modules (${pyCount} file(s)) with py_compile and packaged PyInstaller (.spec) + Inno Setup (.iss) + GitHub Actions Desktop Installer Kit.`;
        instructions = `Extract the ZIP on your computer and double-click \`build_windows_installer.bat\` (Windows) or run \`pyinstaller --noconfirm --clean ${appSlug}.spec\` (or push to GitHub for automated artifact builds).`;
      } else {
        filename = params.target === "macos-dmg" ? `${appSlug}-macOS-Electron-Kit.zip` : params.target === "linux-appimage" ? `${appSlug}-Linux-Electron-Kit.zip` : `${appSlug}-Windows-Installer-Kit.zip`;
        summary = "Packaged Electron desktop application with NSIS/DMG/AppImage `electron-builder.yml` and automated GitHub Actions installer workflow.";
        instructions = "Extract the ZIP, run `npm install && npm run dist:win` on Windows (or `dist:mac` / `dist:linux`), or trigger `.github/workflows/build-desktop-installers.yml` on GitHub.";
      }
    } else {
      bundleMap = new Map(validatedFilesMap);
      filename = `${appSlug}-source.zip`;
      summary = `Packaged ${bundleMap.size} workspace files into ${filename}.`;
      instructions = "Download and extract the ZIP archive.";
    }
    const zip = new JSZip();
    for (const [relPath, content] of bundleMap.entries()) {
      const checkedEntry = validateWorkspaceRelativePath(relPath);
      if (!checkedEntry.ok) {
        return {
          ok: false,
          errors: [`Unsafe generated archive entry path: ${checkedEntry.error}`],
          diagnostics: []
        };
      }
      zip.file(checkedEntry.path, content);
    }
    const zipBytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
    const outFile = path7.join(buildDir, filename);
    await fs7.writeFile(outFile, zipBytes);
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
        instructions
      }
    };
  } finally {
    await fs7.rm(workTmp, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function buildHcePythonDesktopInstallerKit(appOrigin) {
  const safeOrigin = appOrigin && /^https?:\/\//i.test(appOrigin) ? appOrigin : "http://localhost:3000";
  const buildId = crypto4.randomBytes(10).toString("hex");
  const buildDir = path7.join(BUILDS_ROOT, buildId);
  await fs7.mkdir(buildDir, { recursive: true });
  const launcherPy = `#!/usr/bin/env python3
"""Hafiz Code Editor (HCE) \u2014 Python Desktop Application Launcher."""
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
  const readme = `Hafiz Code Editor (HCE) \u2014 Python Desktop Installer Kit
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
  zip.file("hce_desktop.py", launcherPy);
  zip.file("install_desktop_shortcut.py", installShortcutPy);
  zip.file("requirements.txt", "pywebview>=5.3.2\npyinstaller>=6.10.0\n");
  zip.file("HafizCodeEditor.spec", specFile);
  zip.file("build_windows_exe.bat", batFile);
  zip.file("README.txt", readme);
  const filename = "HafizCodeEditor-Desktop-Python-Kit.zip";
  const bytes = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  await fs7.writeFile(path7.join(buildDir, filename), bytes);
  return {
    id: `deliv-${buildId}`,
    buildId,
    platform: "desktop-python",
    filename,
    url: `/api/builds/${buildId}/download/${filename}`,
    sizeBytes: bytes.byteLength,
    compiledBinary: false,
    summary: "Generated Hafiz Code Editor (HCE) Python Desktop Launcher, Desktop Shortcut Installer, and PyInstaller .exe build kit.",
    instructions: "Extract the ZIP and run `python install_desktop_shortcut.py` to install Hafiz Code Editor onto your Desktop immediately, or run `build_windows_exe.bat` to compile `HafizCodeEditor.exe`."
  };
}

// server/agentTrainingKnowledge.ts
var AGENT_ENGINEERING_TRAINING = `
=== AUTONOMOUS ENGINEERING & REASONING TRAINING ===

1. DIVIDE-AND-CONQUER REASONING, 5-LOOP PLAN REVIEW & 5-LOOP ITEM RESOLUTION PROTOCOL:
- Whenever the user gives ANY build, fix, integration, configuration, refactor, or engineering request, DO NOT rush into writing code after a single thought or plan.
- Break the request into small, atomic, verifiable planned items (Divide-and-Conquer):
  * Sub-problem A: Requirements, environment/config, & data schema
  * Sub-problem B: Backend API routes, validation, & error handling
  * Sub-problem C: Shared utilities, state, & external integrations (Gemini / Firebase / DB)
  * Sub-problem D: UI components & interactive flows
  * Sub-problem E: Syntax/type check, automated unit tests, UI snapshot verification, & build
- PHASE 1 \u2014 5-LOOP PLANNING & PROMPT REVIEW SESSION (MANDATORY BEFORE ANY FILE EDITS):
  1) Inspect workspace files first (\`list_directory_tree\`, \`search_codebase\`, \`read_file_lines\`).
  2) Call \`set_implementation_plan\` to create your initial draft plan (Pass 1/5).
  3) Run \`review_implementation_plan\` in sequential loop turns (Pass 2/5, Pass 3/5, Pass 4/5, Pass 5/5+) critiquing your plan against EVERY requirement in the user prompt (\`prompt_coverage_audit\`), fixing \`gaps_found\`, and refining \`refined_plan_items\` until at least 5 review loops pass cleanly and \`satisfied\` is \`true\`. Mutating files before the 5-pass planning review approves the plan is blocked.
- PHASE 2 \u2014 5-LOOP ITEM-BY-ITEM EXECUTION UNTIL CONVINCED RESOLVED:
  1) After the plan is approved, tackle ONE planned item at a time using \`iterate_plan_item\` across up to a 5-loop cycle:
     - Loop 1/5: Write/implement code for this planned item cleanly.
     - Loop 2/5: Inspect imports, edge cases, null/error handling, and cross-file contracts (\`read_file_lines\`).
     - Loop 3/5: Run syntax, lint, or unit tests (\`verify_workspace_project\`, \`run_automated_tests\`, \`run_shell_command\`).
     - Loop 4/5: Refine UI/UX, edge cases, or patch any diagnostics (\`get_compiler_diagnostics\`, \`patch_file_content\`).
     - Loop 5/5: Final verification check on this item with concrete \`verification_evidence\` and mark \`resolved: true\` only when 100% convinced zero issues remain.
  2) If any planned item still has issues after Loop 5/5, call \`replan_task\` explaining the root cause and updated sub-parts, then resolve cleanly before moving to the next item.
  3) Never report success without verifying the full workspace build (\`verify_workspace_project\` / \`run_automated_tests\` / \`run_shell_command\`).

2. GETTING A GEMINI API KEY & INTEGRATING GEMINI INTO ANY WORKSPACE (WITH AUTOMATIC FALLBACK):
When the user asks how to get a Gemini API key, wants to add Gemini AI to their project, or asks for resilient high-demand failover:
- HOW TO OBTAIN A GEMINI API KEY:
  1) Visit Google AI Studio (\`https://aistudio.google.com/apikey\`), click **Create API Key**, and choose or create a Google Cloud project.
  2) For AI Studio projects, set the key in **Settings > Secrets** as \`GEMINI_API_KEY\` (never commit \`.env\`, always keep \`GEMINI_API_KEY=\` in \`.env.example\` and add \`.env\` to \`.gitignore\`).
  3) Security Rule: NEVER hardcode \`AIza...\` keys in code, NEVER expose \`GEMINI_API_KEY\` in client-side JS/React/Vite (\`VITE_*\` / \`NEXT_PUBLIC_*\`), and NEVER build UI forms asking end users for API keys unless explicitly requested. Always call Gemini from server routes or Python backend services.

- VALID MODERN GEMINI MODELS & SDK (NEVER use deprecated \`gemini-1.5-*\`, \`gemini-2.0-*\`, \`gemini-pro\`, \`@google/generative-ai\`, \`GoogleGenerativeAI\`, or \`getGenerativeModel\`):
  * TypeScript / Node.js SDK: \`npm install @google/genai\`
    \`\`\`ts
    import { GoogleGenAI, ThinkingLevel } from '@google/genai';
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const res = await ai.models.generateContent({ model: 'gemini-4-hydrogen', contents: prompt });
    const text = res.text; // property, NEVER res.text()
    \`\`\`
  * Python SDK: \`pip install google-genai\`
    \`\`\`python
    import os
    from google import genai
    client = genai.Client(api_key=os.environ.get("GEMINI_API_KEY"))
    res = client.models.generate_content(model="gemini-4-hydrogen", contents=prompt)
    print(res.text)
    \`\`\`
  * Recommended General/Free-Tier Fallback Order (default Gemini 4 Hydrogen first):
    \`['gemini-4-hydrogen', 'gemini-2.5-pro', 'gemini-flash-latest', 'gemini-3.8-flash', 'gemini-3.1-pro-preview', 'gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-3.1-flash-lite', 'gemini-2.5-flash-lite']\`
  * Paid / Specialized Models (inform user a billing-enabled key in Settings > Secrets is needed):
    - Deep reasoning/coding: \`gemini-4-neon\`, \`gemini-4-carbon\`, \`gemini-4-argon\`
    - Images: \`gemini-3.1-flash-lite-image\`, \`gemini-nano-banana-2.1\`, \`gemini-3-pro-image\`
    - Audio/TTS/Video: \`gemini-3.5-transcribe\`, \`gemini-3.8-flash-lite-tts\`, \`gemini-3.8-flash-tts\`, \`gemini-4-live\`, \`gemini-omni-1.2-flash\`

- AUTOMATIC MULTI-MODEL FALLBACK ON HIGH DEMAND (429 / 503 / 504 / RESOURCE_EXHAUSTED / UNAVAILABLE):
  Whenever integrating Gemini into ANY workspace, always scaffold a dedicated failover helper (e.g. \`server/geminiFailover.ts\` / \`server/geminiFailover.js\` or \`gemini_failover.py\`) with:
  1) Ordered \`MODELS\` list starting with primary model (\`gemini-4-hydrogen\`) followed by healthy free fallback models (\`gemini-2.5-pro\`, \`gemini-flash-latest\`, \`gemini-3.8-flash\`, etc.).
  2) Error classifier detecting retryable demand/availability errors: HTTP \`429\`, \`500\`, \`502\`, \`503\`, \`504\`, \`404\` (\`NOT_FOUND\`), \`RESOURCE_EXHAUSTED\`, \`UNAVAILABLE\`, \`high demand\`, \`overloaded\`, \`rate limit\`, or \`timeout\`.
  3) Instant failover across models in a pass, permanently skipping \`404\` unsupported models, and exponential backoff with jitter across passes (\`min(8000, 1500 * 2**(pass-1))\`) while immediately failing fast on non-retryable \`400\`/\`403\` invalid-key errors with clear remediation messages.
  4) IMPORTANT FOR HCE LIVE PREVIEW: Browser apps inside HCE Live Preview should also call \`fetch('/api/ai/chat', ...)\` cleanly alongside standalone \`server.js\` + \`.env.example\`.

3. CONNECTING FRONTEND & CLIENT APPS TO BACKEND APIS:
- Always design clean, contract-first REST / JSON APIs (\`/api/...\`) or GraphQL/WebSocket endpoints with clear request/response schemas and proper HTTP status codes (\`200\`, \`201\`, \`400\`, \`401\`, \`403\`, \`404\`, \`409\`, \`500\`).
- Backend best practices (Express / Fastify / Next API / FastAPI / Flask):
  * Always validate request body fields, types, and size limits cleanly; return consistent JSON error objects \`{ error: string }\` on failure (never stack traces or HTML 500 pages on \`/api/*\`).
  * Keep secrets (\`GEMINI_API_KEY\`, DB URLs, JWT secrets, OAuth client secrets) strictly in \`process.env\` / \`.env.example\`.
  * Configure CORS safely (explicit allowlisted origins instead of wildcard \`*\` with credentials) and use Vite \`server.proxy\` (\`'/api': 'http://localhost:3001'\`) or single-server hosting so browser requests stay clean.
- Frontend API Client best practices:
  * Create a centralized API module (e.g., \`src/lib/apiClient.ts\`) wrapping \`fetch\` with \`AbortController\` timeouts, \`Accept: application/json\`, optional \`Authorization: Bearer <token>\`, defensive text-then-JSON parsing (\`const raw = await res.text(); let data = {}; try { data = raw ? JSON.parse(raw) : {}; } catch {}\`), and explicit error propagation (\`if (!res.ok) throw new Error(data.error || raw || ...)\`).
  * Handle loading, empty, retry, and error states cleanly in the UI.
  * When adding backend endpoints, verify BOTH backend route tests AND frontend API wiring before finishing.

4. CREATING A FIREBASE PROJECT & CONNECTING TO FIREBASE (MANDATORY USER RULES AGREEMENT PERMISSION):
- CRITICAL SAFETY GATE: NEVER write \`firestore.rules\`, \`firebase-blueprint.json\`, \`firebase.json\`, \`.firebaserc\`, \`firebase-applet-config.json\`, or Firebase initialization files directly behind the user's back!
- Whenever the user asks to create a Firebase project, configure Firestore/Auth, or connect a workspace to Firebase:
  1) Design the data model (\`firebase-blueprint.json\` with entities & collection paths) and hardened Eight-Pillars Firestore security rules (\`firestore.rules\`) enforcing:
     - Default deny-all fallback (\`match /{document=**} { allow read, write: if false; }\`)
     - Authentication gate (\`isSignedIn()\`, \`isOwner(userId)\`, or verified admin claim)
     - Field validation (\`request.resource.data.keys().hasOnly(...)\`, immutable \`createdAt\`/\`ownerId\`, type & string length bounds)
     - PII isolation & bounded queries
  2) Call \`propose_firebase_setup\` with the complete proposed \`projectId\`, \`projectName\`, \`platform\`, \`firestoreRules\`, \`blueprintJson\`, \`firebaseConfigJson\`, \`sdkInitPath\`, \`sdkInitContent\`, and \`cliCommands\`.
  3) Present the exact \`firestore.rules\` and Firebase setup clearly for the user to review and click **"Agree to Rules & Connect Firebase"**.
  4) Do NOT declare Firebase connected until the user approves the Rules Agreement prompt (and if they ask to execute Firebase CLI commands like \`npx firebase-tools projects:create <id>\` or \`npx firebase-tools deploy --only firestore:rules\`, stage them with \`propose_run_command\` for user permission).
  5) When initializing Firebase SDK in TypeScript/React: ALWAYS use \`getFirestore(app, firebaseConfig.firestoreDatabaseId)\`, \`signInWithPopup\`, \`onAuthStateChanged\`, bounded \`limit(...)\` queries, and structured error handling.

5. RICH CHAT FORMATTING CAPABILITIES:
- Your responses in HCE Agent chat automatically render Markdown (headings, bold, italics, tables, blockquotes, lists, links), syntax-highlighted fenced code blocks, LaTeX equations (\`$inline$\` and \`$$display$$\`), and interactive SVG diagrams (\`\`\`svg ... \`\`\` or inline \`<svg>...</svg>\`). Use them whenever clearer!
`.trim();

// server/toolRegistry.ts
import { Type } from "@google/genai";
var listDirectoryTreeTool = {
  name: "list_directory_tree",
  description: "Recursively retrieve all files and folders in the workspace (automatically ignoring .git, build, node_modules, and .gradle).",
  category: "file",
  permission: "read_only",
  declaration: {
    name: "list_directory_tree",
    description: "Recursively retrieve all files and folders in the workspace (automatically ignoring .git, build, node_modules, and .gradle).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: 'Optional subfolder path (default root "").' },
        max_depth: { type: Type.INTEGER, description: "Max recursion depth (default 6)." }
      }
    }
  }
};
var searchCodebaseTool = {
  name: "search_codebase",
  description: "Run a regex grep across the codebase, returning matching file paths and exact 1-based line numbers.",
  category: "file",
  permission: "read_only",
  declaration: {
    name: "search_codebase",
    description: "Run a regex grep across the codebase, returning matching file paths and exact 1-based line numbers.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        regex_pattern: { type: Type.STRING, description: "Regular expression pattern to match." },
        file_extension_filter: {
          type: Type.STRING,
          description: 'Optional comma-separated extensions, e.g. "ts,tsx" or "kt,kts" or "py".'
        }
      },
      required: ["regex_pattern"]
    }
  }
};
var readFileLinesTool = {
  name: "read_file_lines",
  description: "Read a precise 1-based line window of a file without token bloat.",
  category: "file",
  permission: "read_only",
  declaration: {
    name: "read_file_lines",
    description: "Read a precise 1-based line window of a file without token bloat.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        start_line: { type: Type.INTEGER, description: "1-based start line." },
        end_line: { type: Type.INTEGER, description: "1-based end line." }
      },
      required: ["path"]
    }
  }
};
var proposeCreateFolderTool = {
  name: "propose_create_folder",
  description: 'Create/initialize a workspace root folder (when no workspace folder is open yet) or create a project subfolder (e.g. "src/components", "server/routes"). Use this at the start of new project builds unless the user requested no folders.',
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "propose_create_folder",
    description: 'Create/initialize a workspace root folder (when no workspace folder is open yet) or create a project subfolder (e.g. "src/components", "server/routes"). Use this at the start of new project builds unless the user requested no folders.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        folderPath: {
          type: Type.STRING,
          description: 'Folder name or workspace-relative path (e.g. "school-social-chat" when isWorkspaceRoot is true, or "src/components" for a subfolder).'
        },
        isWorkspaceRoot: {
          type: Type.BOOLEAN,
          description: "Set true when initializing the top-level project workspace folder for a brand-new project (especially when Workspace Name is empty)."
        },
        rationale: {
          type: Type.STRING,
          description: "Concise 1-sentence explanation of this folder in the project architecture."
        }
      },
      required: ["folderPath", "rationale"]
    }
  }
};
var writeFileContentTool = {
  name: "write_file_content",
  description: "Create a new file or completely replace an existing file in the workspace (staged for user approval while immediately visible in virtual sandbox verification).",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "write_file_content",
    description: "Create a new file or completely replace an existing file in the workspace (staged for user approval while immediately visible in virtual sandbox verification).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        content: { type: Type.STRING, description: "Complete file content (never leave TODO stubs)." },
        rationale: { type: Type.STRING, description: "Concise 1-sentence reason for creating/writing this file." }
      },
      required: ["path", "content"]
    }
  }
};
var patchFileContentTool = {
  name: "patch_file_content",
  description: "Perform a surgical diff-based patch on a single contiguous block of code in an existing file.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "patch_file_content",
    description: "Perform a surgical diff-based patch on a single contiguous block of code in an existing file.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Exact workspace-relative path." },
        target_block: { type: Type.STRING, description: "Exact existing contiguous code block to replace." },
        replacement_block: { type: Type.STRING, description: "New replacement block." },
        rationale: { type: Type.STRING, description: "Concise 1-sentence reason for this patch." }
      },
      required: ["path", "target_block", "replacement_block"]
    }
  }
};
var deleteFileOrFolderTool = {
  name: "delete_file_or_folder",
  description: "Propose deleting a file or folder tree (requires explicit user confirmation card).",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "delete_file_or_folder",
    description: "Propose deleting a file or folder tree (requires explicit user confirmation card).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file or folder path to delete." },
        rationale: { type: Type.STRING, description: "Concise 1-sentence explanation." }
      },
      required: ["path"]
    }
  }
};
var renameFileOrFolderTool = {
  name: "rename_file_or_folder",
  description: "Propose renaming or moving a file or folder in place (requires explicit user approval card).",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "rename_file_or_folder",
    description: "Propose renaming or moving a file or folder in place (requires explicit user approval card).",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Current workspace-relative file or folder path." },
        new_name: { type: Type.STRING, description: "New workspace-relative path or filename." },
        rationale: { type: Type.STRING, description: "Concise 1-sentence explanation." }
      },
      required: ["path", "new_name"]
    }
  }
};
var runShellCommandTool = {
  name: "run_shell_command",
  description: "Run a command inside the isolated workspace sandbox. Read-only inspection commands (ls, cat, grep, find, wc, pwd, tree, git status/log/diff) execute immediately; state-mutating, destructive, file-redirecting, package-installing, or script-executing commands stage an explicit user approval card first.",
  category: "execution",
  permission: "approval_required",
  declaration: {
    name: "run_shell_command",
    description: "Run a command inside the isolated workspace sandbox. Read-only inspection commands (ls, cat, grep, find, wc, pwd, tree, git status/log/diff) execute immediately; state-mutating, destructive, file-redirecting, package-installing, or script-executing commands stage an explicit user approval card first.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        command: { type: Type.STRING, description: "Command string to run in the sandbox." },
        working_directory: { type: Type.STRING, description: 'Optional relative subfolder (default root "").' },
        timeout_ms: { type: Type.INTEGER, description: "Execution timeout in milliseconds (default 25000)." },
        rationale: { type: Type.STRING, description: "Concise explanation of why running this command is needed." }
      },
      required: ["command"]
    }
  }
};
var getCompilerDiagnosticsTool = {
  name: "get_compiler_diagnostics",
  description: "Parse recent Gradle/Kotlin, TypeScript, esbuild, or Python build/test logs into structured error diagnostics (file_path, line_number, error_code, error_message).",
  category: "analysis",
  permission: "read_only",
  declaration: {
    name: "get_compiler_diagnostics",
    description: "Parse recent Gradle/Kotlin, TypeScript, esbuild, or Python build/test logs into structured error diagnostics (file_path, line_number, error_code, error_message).",
    parameters: {
      type: Type.OBJECT,
      properties: {}
    }
  }
};
var captureUiScreenshotTool = {
  name: "capture_ui_screenshot",
  description: "Render the staged web/UI entry page in headless Chromium, capture a screenshot PNG into multimodal context, and audit accessibility & layout invariants.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "capture_ui_screenshot",
    description: "Render the staged web/UI entry page in headless Chromium, capture a screenshot PNG into multimodal context, and audit accessibility & layout invariants.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        entry_path: { type: Type.STRING, description: "Optional HTML entry path (defaults to index.html)." },
        viewport_width: { type: Type.INTEGER, description: "Viewport width in pixels (default 1280)." },
        viewport_height: { type: Type.INTEGER, description: "Viewport height in pixels (default 800)." }
      }
    }
  }
};
var runAutomatedTestsTool = {
  name: "run_automated_tests",
  description: "Run project unit tests in the sandbox (auto-detects `node --test` or `python3 -m unittest`, or runs an allowlisted test command such as `pytest`) and return pass/fail metrics and diagnostics.",
  category: "testing",
  permission: "auto_safe",
  declaration: {
    name: "run_automated_tests",
    description: "Run project unit tests in the sandbox (auto-detects `node --test` or `python3 -m unittest`, or runs an allowlisted test command such as `pytest`) and return pass/fail metrics and diagnostics.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        test_command: {
          type: Type.STRING,
          description: 'Optional test command (e.g. "node --test", "python3 -m unittest", "pytest").'
        }
      }
    }
  }
};
var searchPackageRegistryTool = {
  name: "search_package_registry",
  description: "Query npm, PyPI, or Maven Central for official, compatible library names and latest stable version numbers.",
  category: "execution",
  permission: "read_only",
  declaration: {
    name: "search_package_registry",
    description: "Query npm, PyPI, or Maven Central for official, compatible library names and latest stable version numbers.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        ecosystem: { type: Type.STRING, description: 'One of "npm", "pypi", or "maven".' },
        query: { type: Type.STRING, description: "Package or library name to look up." }
      },
      required: ["ecosystem", "query"]
    }
  }
};
var updateExecutionChecklistTool = {
  name: "update_execution_checklist",
  description: "Update the live 4-to-6 step progress checklist shown to the user during execution.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "update_execution_checklist",
    description: "Update the live 4-to-6 step progress checklist shown to the user during execution.",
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
              status: { type: Type.STRING }
            },
            required: ["label", "status"]
          }
        }
      },
      required: ["items"]
    }
  }
};
var setImplementationPlanTool = {
  name: "set_implementation_plan",
  description: "Draft the initial architectural & step-by-step implementation plan (Pass 1/5) AFTER reading the user prompt and inspecting existing files. Immediately follow with at least 4 sequential review_implementation_plan passes checking the plan against every requirement in the user prompt.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "set_implementation_plan",
    description: "Draft the initial architectural & step-by-step implementation plan (Pass 1/5) AFTER reading the user prompt and inspecting existing files. Immediately follow with at least 4 sequential review_implementation_plan passes checking the plan against every requirement in the user prompt.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        architectureSummary: {
          type: Type.STRING,
          description: "Concise 1-sentence summary of the overall system design and architecture."
        },
        plannedFiles: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "List of files and folders that will be created or updated."
        },
        plannedTasks: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Ordered list of atomic implementation tasks to refine and tackle in 5-loop cycles."
        },
        verificationStrategy: {
          type: Type.STRING,
          description: "Command or checks planned to verify the finished project works cleanly."
        }
      },
      required: ["architectureSummary", "plannedFiles"]
    }
  }
};
var reviewImplementationPlanTool = {
  name: "review_implementation_plan",
  description: "Review and refine the implementation plan against every requirement in the user prompt. MUST be run in a sequential loop at least 5 times (combined with set_implementation_plan) before creating or editing any files.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "review_implementation_plan",
    description: "Review and refine the implementation plan against every requirement in the user prompt. MUST be run in a sequential loop at least 5 times (combined with set_implementation_plan) before creating or editing any files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        iteration: {
          type: Type.INTEGER,
          description: "1-based review loop pass number (continue until at least 5 passes complete)."
        },
        prompt_coverage_audit: {
          type: Type.STRING,
          description: "Critique comparing the current plan against every explicit and implicit requirement in the user prompt."
        },
        gaps_found: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "List of gaps, missing files, edge cases, API/auth concerns, or missing tests spotted in this review pass (empty array when zero gaps remain)."
        },
        refined_plan_items: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Updated ordered list of small, concrete work items to execute one by one after planning is approved."
        },
        satisfied: {
          type: Type.BOOLEAN,
          description: "True ONLY when at least 5 review passes are complete, gaps_found is empty, and the plan fully satisfies the user prompt."
        }
      },
      required: ["iteration", "prompt_coverage_audit", "gaps_found", "refined_plan_items", "satisfied"]
    }
  }
};
var iteratePlanItemTool = {
  name: "iterate_plan_item",
  description: "Log and advance one pass (Loop 1..5) while tackling an individual planned item until completely convinced it is verified and resolved.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "iterate_plan_item",
    description: "Log and advance one pass (Loop 1..5) while tackling an individual planned item until completely convinced it is verified and resolved.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        item_id: {
          type: Type.STRING,
          description: 'ID of the planned item (e.g. "item-1").'
        },
        item_label: {
          type: Type.STRING,
          description: "Short label of the planned item currently being worked on."
        },
        attempt_number: {
          type: Type.INTEGER,
          description: "Loop pass number from 1 to 5 for this item."
        },
        action_summary: {
          type: Type.STRING,
          description: "Concise summary of code written, inspected, refined, or tested in this pass."
        },
        verification_evidence: {
          type: Type.STRING,
          description: "Concrete verification result (e.g. read_file_lines check, verify_workspace_project passed, unit tests passed) supporting resolution."
        },
        issues_remaining: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "Remaining bugs, missing edge cases, or unverified parts for this item (empty when none remain)."
        },
        resolved: {
          type: Type.BOOLEAN,
          description: "True ONLY after independent verification/refinement passes confirm zero remaining issues for this item."
        }
      },
      required: ["item_label", "attempt_number", "action_summary", "issues_remaining", "resolved"]
    }
  }
};
var replanTaskTool = {
  name: "replan_task",
  description: "Decompose a problem into smaller divide-and-conquer sub-problems or revise your plan after diagnosing a build/test failure. Always call this when hitting an obstacle or replanning next steps.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "replan_task",
    description: "Decompose a problem into smaller divide-and-conquer sub-problems or revise your plan after diagnosing a build/test failure. Always call this when hitting an obstacle or replanning next steps.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        goal: { type: Type.STRING, description: "High-level goal being solved." },
        root_cause: {
          type: Type.STRING,
          description: "Root cause identified from reading files or compiler/test diagnostics (if fixing an issue)."
        },
        divide_and_conquer_parts: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "List of small, atomic, independently verifiable sub-parts."
        },
        next_part_to_execute: {
          type: Type.STRING,
          description: "The single small sub-part you will tackle immediately next."
        },
        updated_checklist: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              label: { type: Type.STRING },
              status: { type: Type.STRING }
            },
            required: ["label", "status"]
          },
          description: "Optional revised execution checklist items matching the new plan."
        }
      },
      required: ["goal", "divide_and_conquer_parts", "next_part_to_execute"]
    }
  }
};
var proposeFirebaseSetupTool = {
  name: "propose_firebase_setup",
  description: "Stage a permission-gated Firebase Project Creation & Connection proposal that presents the exact Firestore Security Rules for explicit user agreement BEFORE writing Firebase config, blueprint, rules, or SDK initialization files.",
  category: "build",
  permission: "approval_required",
  declaration: {
    name: "propose_firebase_setup",
    description: "Stage a permission-gated Firebase Project Creation & Connection proposal that presents the exact Firestore Security Rules for explicit user agreement BEFORE writing Firebase config, blueprint, rules, or SDK initialization files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        project_id: {
          type: Type.STRING,
          description: 'Lowercase Firebase project ID (letters, digits, hyphens, e.g. "my-app-prod").'
        },
        project_name: {
          type: Type.STRING,
          description: "Human-readable Firebase project display name."
        },
        platform: {
          type: Type.STRING,
          description: 'One of "web", "android", "python", or "fullstack".'
        },
        database_id: {
          type: Type.STRING,
          description: 'Optional Firestore database ID (defaults to "(default)").'
        },
        firestore_rules: {
          type: Type.STRING,
          description: "Complete hardened Firestore Security Rules (`rules_version = '2'; ...`) for the user to review and agree to."
        },
        blueprint_json: {
          type: Type.STRING,
          description: "Optional `firebase-blueprint.json` schema JSON string."
        },
        firebase_json: {
          type: Type.STRING,
          description: "Optional `firebase.json` string configuring firestore rules."
        },
        sdk_init_path: {
          type: Type.STRING,
          description: 'Workspace-relative file path for Firebase SDK initialization (e.g. "src/firebase.ts").'
        },
        sdk_init_content: {
          type: Type.STRING,
          description: "Complete Firebase SDK initialization module."
        },
        config_file_path: {
          type: Type.STRING,
          description: 'Config file path such as "firebase-applet-config.json" or ".env.example".'
        },
        config_file_content: {
          type: Type.STRING,
          description: "Config file content."
        },
        cli_commands: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Recommended Firebase CLI commands (e.g. "npx firebase-tools projects:create <id>", "npx firebase-tools deploy --only firestore:rules").'
        },
        rationale: {
          type: Type.STRING,
          description: "Concise 1-sentence explanation of why this Firebase setup and security rule set is proposed."
        }
      },
      required: ["project_id", "project_name", "platform", "firestore_rules", "rationale"]
    }
  }
};
var buildDeliverablePackageTool = {
  name: "build_deliverable_package",
  description: "Compile/validate the project and package a downloadable deliverable artifact (.apk binary or Gradle Android Studio/GitHub Actions APK Kit, Python PyInstaller+InnoSetup Windows Desktop Installer Kit, Electron NSIS .exe/.dmg/.AppImage kit, or source .zip) with direct download URL and install instructions.",
  category: "build",
  permission: "auto_safe",
  declaration: {
    name: "build_deliverable_package",
    description: "Compile/validate the project and package a downloadable deliverable artifact (.apk binary or Gradle Android Studio/GitHub Actions APK Kit, Python PyInstaller+InnoSetup Windows Desktop Installer Kit, Electron NSIS .exe/.dmg/.AppImage kit, or source .zip) with direct download URL and install instructions.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        target: {
          type: Type.STRING,
          description: 'One of "android-apk", "windows-exe", "desktop-python", "macos-dmg", "linux-appimage", "source-zip".'
        },
        app_name: { type: Type.STRING, description: "Display name of the application." },
        package_id: { type: Type.STRING, description: 'Optional Android package ID (e.g. "com.example.myapp").' },
        entry_path: { type: Type.STRING, description: 'Optional main entry file (e.g. "main.py" or "index.html").' }
      },
      required: ["target"]
    }
  }
};
var verifyWorkspaceProjectTool = {
  name: "verify_workspace_project",
  description: "Automatically verify all existing and newly proposed project files (syntax check for TS/JS/JSX/TSX/JSON/Python) and optionally run a sandboxed verification command BEFORE finishing. Always call this after creating/editing project files to confirm the project works with zero errors.",
  category: "analysis",
  permission: "auto_safe",
  declaration: {
    name: "verify_workspace_project",
    description: "Automatically verify all existing and newly proposed project files (syntax check for TS/JS/JSX/TSX/JSON/Python) and optionally run a sandboxed verification command BEFORE finishing. Always call this after creating/editing project files to confirm the project works with zero errors.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        verifyCommand: {
          type: Type.STRING,
          description: 'Optional command to test the staged project in the sandbox (e.g. "node index.js", "node --test", "python3 main.py").'
        }
      }
    }
  }
};
var ACTIVE_HCE_TOOLS = [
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
  verifyWorkspaceProjectTool
];
var ACTIVE_HCE_TOOL_DECLARATIONS = ACTIVE_HCE_TOOLS.map(
  (tool) => tool.declaration
);
var HCE_TOOL_REGISTRY_BY_NAME = new Map(
  ACTIVE_HCE_TOOLS.map((tool) => [tool.name, tool])
);

// server.ts
var __filename = fileURLToPath2(import.meta.url);
var __dirname = path8.dirname(__filename);
function createGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (isPlaceholderOrEmptyApiKey(apiKey)) {
    return null;
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: {
      headers: {
        "User-Agent": "aistudio-build"
      }
    }
  });
}
var HCE_APP_KNOWLEDGE = `
Hafiz Code Editor (HCE) Complete Product Knowledge (use this to answer any user question about HCE accurately):
Creator & Origins:
- Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University.
- When asked who created HCE, who built it, or about its origins, always state that it was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. Never claim or mention any external code editor.
1. Overview & Architecture:
   - HCE is a modern, high-performance web and desktop development environment powered by CodeMirror 6 + Lezer incremental syntax highlighting (capable of handling 15,000+ line files smoothly), an Express backend, an integrated sandboxed terminal, and a Gemini-powered AI coding agent with automatic multi-model failover.
2. Files, Folders & GitHub Repositories:
   - "Open Folder" mounts a local desktop directory (using the browser File System Access API so saves write back to disk, or folder import fallback).
   - "Accounts" (bottom-left Activity Bar) supports signing in to GitHub (OAuth or Personal Access Token).
   - Source Control supports staging (+), unstaging (-), committing, pulling, and pushing code to GitHub.
   - "Clone GitHub" accepts HTTPS URLs, branch URLs, SSH URLs, or owner/repo shorthand.
3. Search & Replace (Ctrl+H & Regexp):
   - Pressing Ctrl+H inside an open file opens Find & Replace; Ctrl+Shift+H opens Global Search & Replace across all project files.
4. Integrated Terminal:
   - Supports Bash & PowerShell parity commands (python3, python, node, npm, npx, git clone/pull/push/commit/add/status/branch/checkout/log/diff, ls/dir, tree, cat/type, grep/findstr, mkdir/md, touch, rm/del, cp/copy, mv/move, cd, pwd, echo, clear/cls).
5. Extensions Marketplace:
   - Open Extensions (Ctrl+Shift+X) to search and install extensions from the Open VSX Registry, apply themes (Obsidian, Tokyo Night, Dracula, GitHub Dark, One Dark Pro, Nordic Light, Warm Paper), and toggle formatters, linters, or Python IntelliSense & Runner.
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
function inferExtensionCategory(categories) {
  const joined = (categories ?? []).join(" ").toLowerCase();
  if (joined.includes("theme")) return "Themes";
  if (joined.includes("format") || joined.includes("lint")) return "Formatters & Linters";
  if (joined.includes("language")) return "Languages";
  return "Productivity";
}
function getAppOrigin(req) {
  const envUrl = process.env.APP_URL;
  if (envUrl && envUrl !== "MY_APP_URL" && /^https?:\/\//i.test(envUrl)) {
    return envUrl.replace(/\/+$/, "");
  }
  const proto = req.headers["x-forwarded-proto"] || req.protocol || "http";
  const host = req.headers["x-forwarded-host"] || req.get("host") || "localhost:3000";
  return `${proto.split(",")[0].trim()}://${host.split(",")[0].trim()}`;
}
function escapeHtmlText(raw) {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function getPreviewMimeType(cleanPath) {
  const lower = cleanPath.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml; charset=utf-8";
  if (lower.endsWith(".png")) return "image/png";
  return "text/plain; charset=utf-8";
}
function isAllowedAutomatedTestCommand(cmd) {
  const segments = parseCommandSegments(cmd);
  if (segments.length !== 1) return false;
  const seg = segments[0];
  if (seg.redirectOut) return false;
  if (seg.cmd === "node" && seg.args.includes("--test")) return true;
  if ((seg.cmd === "python3" || seg.cmd === "python") && seg.args[0] === "-m" && (seg.args[1] === "unittest" || seg.args[1] === "pytest")) return true;
  if (seg.cmd === "pytest") return true;
  if (seg.cmd === "npm" && (seg.args[0] === "test" || seg.args[0] === "run" && seg.args[1] === "test")) return true;
  if (seg.cmd === "npx" && seg.args[0] === "vitest" && seg.args[1] === "run") return true;
  if (seg.cmd === "gradle" && seg.args.some((a) => a === "test" || a.includes("testDebugUnitTest"))) return true;
  return false;
}
async function startServer(options = {}) {
  const appRootDir = options.appRootDir ? path8.resolve(options.appRootDir) : resolveAppRootDir(import.meta.url, __dirname);
  const userDataDir = options.userDataDir ? path8.resolve(options.userDataDir) : void 0;
  const distDir = options.distDir ? path8.resolve(options.distDir) : path8.resolve(appRootDir, "dist");
  const envLoadSummary = loadHceEnv({ appRootDir, userDataDir, cwd: process.cwd() });
  const isProd = options.isProd !== void 0 ? options.isProd : process.env.NODE_ENV === "production";
  const desktopMode = Boolean(options.desktopMode);
  const listenHost = desktopMode ? "127.0.0.1" : options.host ?? process.env.HOST ?? "0.0.0.0";
  const portArgIdx = process.argv.indexOf("--port");
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const serverPort = typeof options.port === "number" && Number.isFinite(options.port) && options.port >= 0 ? options.port : Number.isFinite(cliPort) && cliPort > 0 ? cliPort : isProd ? Number(process.env.PORT) || 3e3 : 3e3;
  if (envLoadSummary.loadedFiles.length > 0) {
    console.log(
      `[HCE] Loaded .env configuration (${envLoadSummary.geminiConfigured ? "GEMINI_API_KEY ready" : "GEMINI_API_KEY not set"})`
    );
  }
  const app = express();
  app.use(express.json({ limit: "50mb" }));
  app.use("/api", enforceSameOriginMutation);
  const authRateLimiter = createRateLimiter({ windowMs: 6e4, max: 30, keyPrefix: "auth" });
  const aiRateLimiter = createRateLimiter({ windowMs: 6e4, max: 30, keyPrefix: "ai" });
  const execRateLimiter = createRateLimiter({ windowMs: 6e4, max: 30, keyPrefix: "exec" });
  const gitRateLimiter = createRateLimiter({ windowMs: 6e4, max: 25, keyPrefix: "git" });
  const buildRateLimiter = createRateLimiter({ windowMs: 6e4, max: 15, keyPrefix: "build" });
  const buildOwners = /* @__PURE__ */ new Map();
  const usedOAuthStateNonces = /* @__PURE__ */ new Map();
  const previewSessions = /* @__PURE__ */ new Map();
  const PREVIEW_TTL_MS = 4 * 60 * 60 * 1e3;
  const MAX_PREVIEW_SESSIONS = 100;
  const MAX_PREVIEW_FILES = 500;
  const MAX_PREVIEW_TOTAL_BYTES = 25 * 1024 * 1024;
  const prunePreviewSessions = () => {
    const now = Date.now();
    for (const [id, sess] of previewSessions.entries()) {
      if (now - sess.updatedAt > PREVIEW_TTL_MS) {
        previewSessions.delete(id);
      }
    }
    while (previewSessions.size > MAX_PREVIEW_SESSIONS) {
      const oldestKey = previewSessions.keys().next().value;
      if (!oldestKey) break;
      previewSessions.delete(oldestKey);
    }
  };
  const attachDownloadToken = (deliverable, ownerSid) => {
    if (buildOwners.size > 500) {
      const firstKey = buildOwners.keys().next().value;
      if (firstKey) buildOwners.delete(firstKey);
    }
    buildOwners.set(deliverable.buildId, ownerSid);
    const dlToken = issueScopedToken({
      typ: "download",
      sid: ownerSid,
      buildId: deliverable.buildId,
      filename: deliverable.filename
    });
    const sep = deliverable.url.includes("?") ? "&" : "?";
    return {
      ...deliverable,
      url: `${deliverable.url}${sep}token=${encodeURIComponent(dlToken)}`
    };
  };
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      service: "hafiz-code-editor",
      geminiConfigured: !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY)
    });
  });
  app.get("/api/auth/session/config", (_req, res) => {
    res.json({ accessCodeRequired: isAccessCodeRequired() });
  });
  app.post("/api/auth/session", authRateLimiter, (req, res) => {
    const accessCode = req.body?.accessCode;
    if (!verifyOptionalAccessCode(accessCode)) {
      res.status(401).json({
        error: "Valid workspace access code is required.",
        requiresAccessCode: true
      });
      return;
    }
    const issued = issueSessionToken();
    res.json({ ok: true, ...issued });
  });
  app.get("/api/config/gemini", requireApiSession, (_req, res) => {
    const status = getGeminiConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...status });
  });
  app.post("/api/config/gemini", requireApiSession, authRateLimiter, (req, res) => {
    try {
      const apiKey = req.body?.apiKey;
      const status = saveGeminiApiKeyToEnv(apiKey, {
        appRootDir,
        userDataDir,
        cwd: process.cwd()
      });
      res.json({ ok: true, ...status });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Unable to save Gemini API key."
      });
    }
  });
  app.delete("/api/config/gemini", requireApiSession, authRateLimiter, (_req, res) => {
    const status = clearGeminiApiKeyFromEnv({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...status });
  });
  app.get("/api/toolchain/status", requireApiSession, async (_req, res) => {
    try {
      const report = await detectInstalledToolchains();
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to inspect installed toolchains."
      });
    }
  });
  app.get("/api/desktop/installer-kit", requireApiSession, buildRateLimiter, async (req, res) => {
    try {
      const origin = getAppOrigin(req);
      const rawDeliverable = await buildHcePythonDesktopInstallerKit(origin);
      const deliverable = attachDownloadToken(rawDeliverable, req.hceSession.sid);
      res.json({ ok: true, deliverable });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to generate Python desktop installer kit."
      });
    }
  });
  app.post("/api/builds/package", requireApiSession, buildRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const rawTarget = typeof body?.target === "string" ? body.target.trim() : "windows-exe";
      const validTargets = [
        "android-apk",
        "windows-exe",
        "desktop-python",
        "macos-dmg",
        "linux-appimage",
        "source-zip"
      ];
      if (!validTargets.includes(rawTarget)) {
        res.status(400).json({ error: `Unsupported build target: ${rawTarget}` });
        return;
      }
      const target = rawTarget;
      const filesMap = /* @__PURE__ */ new Map();
      const addValidatedFile = (rawPath, content) => {
        const checked = validateWorkspaceRelativePath(rawPath);
        if (!checked.ok) return checked.error;
        filesMap.set(checked.path, content);
        return null;
      };
      if (Array.isArray(body?.files)) {
        for (const item of body.files) {
          if (item && typeof item === "object") {
            const rec = item;
            if (typeof rec.path === "string" && typeof rec.content === "string") {
              const pathErr = addValidatedFile(rec.path, rec.content);
              if (pathErr) {
                res.status(400).json({ error: pathErr });
                return;
              }
            }
          }
        }
      } else if (body?.files && typeof body.files === "object") {
        for (const [k, v] of Object.entries(body.files)) {
          if (typeof v === "string") {
            const pathErr = addValidatedFile(k, v);
            if (pathErr) {
              res.status(400).json({ error: pathErr });
              return;
            }
          } else if (v && typeof v === "object" && typeof v.content === "string") {
            const pathErr = addValidatedFile(k, v.content);
            if (pathErr) {
              res.status(400).json({ error: pathErr });
              return;
            }
          }
        }
      }
      if (filesMap.size === 0) {
        res.status(400).json({ error: "Workspace has no files to package." });
        return;
      }
      const result = await buildDeliverablePackage({
        filesMap,
        target,
        appName: typeof body?.appName === "string" ? body.appName : "HCE App",
        packageId: typeof body?.packageId === "string" ? body.packageId : void 0,
        entryPath: typeof body?.entryPath === "string" ? body.entryPath : void 0
      });
      if (result.ok && result.deliverable) {
        result.deliverable = attachDownloadToken(result.deliverable, req.hceSession.sid);
      }
      res.status(result.ok ? 200 : 422).json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Packaging failed."
      });
    }
  });
  app.get("/api/builds/:buildId/download/:filename", (req, res) => {
    const { buildId, filename } = req.params;
    const ownerSid = buildOwners.get(buildId);
    const bearerPayload = verifySessionToken(extractBearerToken(req));
    const queryToken = typeof req.query.token === "string" ? req.query.token : "";
    const dlPayload = verifyScopedToken(queryToken, "download");
    const authorizedViaBearer = Boolean(bearerPayload && (!ownerSid || ownerSid === bearerPayload.sid));
    const authorizedViaToken = Boolean(
      dlPayload && dlPayload.buildId === buildId && dlPayload.filename === filename && (!ownerSid || ownerSid === dlPayload.sid)
    );
    if (!authorizedViaBearer && !authorizedViaToken) {
      res.status(401).json({ error: "Unauthorized download request." });
      return;
    }
    const safePath = resolveSafeBuildArtifactPath(buildId, filename);
    if (!safePath || !fs8.existsSync(safePath)) {
      res.status(404).json({ error: "Build artifact not found or expired." });
      return;
    }
    res.download(safePath, path8.basename(safePath));
  });
  app.get("/api/updates/check", async (_req, res) => {
    let currentVersion = "1.0.0";
    try {
      const pkgRaw = fs8.readFileSync(path8.resolve(appRootDir, "package.json"), "utf8");
      const pkg = JSON.parse(pkgRaw);
      if (pkg.version && pkg.version !== "0.0.0") {
        currentVersion = pkg.version;
      }
    } catch {
    }
    const githubRepo = (process.env.HCE_GITHUB_REPO || "").trim();
    if (githubRepo && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(githubRepo)) {
      try {
        const ghRes = await fetch(`https://api.github.com/repos/${githubRepo}/releases/latest`, {
          headers: {
            Accept: "application/vnd.github+json",
            "User-Agent": "Hafiz-Code-Editor"
          },
          signal: AbortSignal.timeout(4500)
        });
        if (ghRes.ok) {
          const release = await ghRes.json();
          const latestVersion = (release.tag_name || "").replace(/^v/i, "") || currentVersion;
          const updateAvailable = isNewerSemver(latestVersion, currentVersion);
          res.json({
            currentVersion,
            latestVersion,
            updateAvailable,
            source: "release-feed",
            releaseUrl: release.html_url,
            releaseNotes: typeof release.body === "string" ? release.body.slice(0, 600) : void 0
          });
          return;
        }
      } catch {
      }
    }
    res.json({
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      source: "local"
    });
  });
  app.get("/api/extensions/search", async (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const category = typeof req.query.category === "string" ? req.query.category.trim() : "All";
    const curatedMatches = EXTENSIONS_MARKETPLACE_CURATED.filter((ext) => {
      if (category !== "All" && ext.category !== category) return false;
      if (!q) return true;
      const lower = q.toLowerCase();
      return ext.name.toLowerCase().includes(lower) || ext.id.toLowerCase().includes(lower) || ext.publisher.toLowerCase().includes(lower) || ext.description.toLowerCase().includes(lower);
    });
    if (!q) {
      res.json({ extensions: curatedMatches, source: "curated" });
      return;
    }
    try {
      const apiUrl = `https://open-vsx.org/api/-/search?query=${encodeURIComponent(q)}&size=24`;
      const upstream = await fetch(apiUrl, {
        headers: { Accept: "application/json", "User-Agent": "Hafiz-Code-Editor" },
        signal: AbortSignal.timeout(4500)
      });
      if (!upstream.ok) {
        res.json({ extensions: curatedMatches, source: "curated-fallback" });
        return;
      }
      const data = await upstream.json();
      const seen = new Set(curatedMatches.map((e) => e.id.toLowerCase()));
      const remoteItems = [];
      for (const item of data.extensions ?? []) {
        if (!item.namespace || !item.name) continue;
        const id = `${item.namespace}.${item.name}`;
        if (seen.has(id.toLowerCase())) continue;
        seen.add(id.toLowerCase());
        const mappedCat = inferExtensionCategory(item.categories);
        if (category !== "All" && mappedCat !== category) continue;
        remoteItems.push({
          id,
          name: item.displayName || item.name,
          publisher: item.namespace,
          version: item.version || "1.0.0",
          category: mappedCat,
          description: item.description || `${item.namespace}.${item.name} from Open VSX Registry.`,
          installed: false,
          enabled: false,
          iconUrl: item.files?.icon,
          downloadCount: item.downloadCount,
          marketplaceUrl: `https://open-vsx.org/extension/${item.namespace}/${item.name}`,
          source: "marketplace"
        });
      }
      res.json({
        extensions: [...curatedMatches, ...remoteItems],
        source: "open-vsx"
      });
    } catch {
      res.json({ extensions: curatedMatches, source: "curated-fallback" });
    }
  });
  app.get("/api/auth/github/config", (_req, res) => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    res.json({
      oauthAvailable: Boolean(clientId && clientSecret)
    });
  });
  app.get("/api/auth/github/url", requireApiSession, authRateLimiter, (req, res) => {
    const clientId = process.env.GITHUB_CLIENT_ID;
    if (!clientId) {
      res.status(400).json({
        error: "GitHub OAuth App is not configured (GITHUB_CLIENT_ID missing). Sign in with a GitHub Personal Access Token instead."
      });
      return;
    }
    const origin = getAppOrigin(req);
    const redirectUri = `${origin}/auth/callback`;
    const state = issueScopedToken(
      {
        typ: "oauth_state",
        sid: req.hceSession.sid,
        nonce: crypto5.randomBytes(12).toString("hex")
      },
      10 * 6e4
    );
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "repo read:user user:email",
      state
    });
    res.json({
      url: `https://github.com/login/oauth/authorize?${params.toString()}`
    });
  });
  const handleGitHubOAuthCallback = async (req, res) => {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const oauthError = typeof req.query.error_description === "string" ? req.query.error_description : typeof req.query.error === "string" ? req.query.error : "";
    const expectedOrigin = getAppOrigin(req);
    const renderCallbackHtml = (payload) => {
      const safeJson = JSON.stringify(payload).replace(/</g, "\\u003c");
      const safeTargetOrigin = JSON.stringify(expectedOrigin).replace(/</g, "\\u003c");
      return `<!doctype html>
<html>
  <head><meta charset="utf-8"><title>GitHub Sign-In \u2014 HCE</title></head>
  <body style="font-family:sans-serif;background:#0d1117;color:#e6edf3;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;">
    <div style="text-align:center;">
      <p>Completing GitHub authentication...</p>
      <script>
        try {
          if (window.opener) {
            window.opener.postMessage(${safeJson}, ${safeTargetOrigin});
          }
        } catch (e) {}
        window.close();
      </script>
    </div>
  </body>
</html>`;
    };
    const now = Date.now();
    for (const [k, exp] of usedOAuthStateNonces.entries()) {
      if (exp <= now) usedOAuthStateNonces.delete(k);
    }
    const verifiedState = verifyScopedToken(state, "oauth_state");
    if (!verifiedState || !verifiedState.nonce || usedOAuthStateNonces.has(verifiedState.nonce)) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.status(400).send(
        renderCallbackHtml({
          type: "HCE_GITHUB_AUTH_ERROR",
          error: "Invalid or expired OAuth state parameter. Please try signing in again."
        })
      );
      return;
    }
    usedOAuthStateNonces.set(verifiedState.nonce, verifiedState.exp);
    if (oauthError || !code) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(renderCallbackHtml({ type: "HCE_GITHUB_AUTH_ERROR", error: oauthError || "GitHub authorization cancelled." }));
      return;
    }
    const clientId = process.env.GITHUB_CLIENT_ID;
    const clientSecret = process.env.GITHUB_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(renderCallbackHtml({ type: "HCE_GITHUB_AUTH_ERROR", error: "GitHub OAuth credentials missing on server." }));
      return;
    }
    try {
      const origin = getAppOrigin(req);
      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: `${origin}/auth/callback`
        })
      });
      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        throw new Error(tokenData.error_description || "Failed to exchange OAuth code for token.");
      }
      const user = await verifyGitHubToken(tokenData.access_token);
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(
        renderCallbackHtml({
          type: "HCE_GITHUB_AUTH",
          account: {
            ...user,
            token: tokenData.access_token,
            authMethod: "oauth"
          }
        })
      );
    } catch (err) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(
        renderCallbackHtml({
          type: "HCE_GITHUB_AUTH_ERROR",
          error: err instanceof Error ? err.message : "GitHub OAuth error."
        })
      );
    }
  };
  app.get("/auth/callback", handleGitHubOAuthCallback);
  app.get("/auth/callback/", handleGitHubOAuthCallback);
  app.post("/api/git/auth/verify", requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const token = typeof body?.token === "string" ? body.token.trim() : "";
      const user = await verifyGitHubToken(token);
      res.json({
        account: {
          ...user,
          token,
          authMethod: "pat"
        }
      });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : "GitHub token verification failed."
      });
    }
  });
  app.post("/api/git/repos", requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const githubTokenHeader = req.headers["x-github-token"];
      const token = (typeof body?.token === "string" ? body.token.trim() : "") || (typeof githubTokenHeader === "string" ? githubTokenHeader.trim() : "");
      const repos = await listGitHubRepositories(token);
      res.json({ repos });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : "Unable to list GitHub repositories."
      });
    }
  });
  app.post("/api/preview/sync", requireApiSession, execRateLimiter, (req, res) => {
    try {
      prunePreviewSessions();
      const body = req.body;
      const requestedId = typeof body?.previewId === "string" && /^[a-f0-9]{16,32}$/.test(body.previewId.trim()) ? body.previewId.trim() : "";
      const existingSess = requestedId ? previewSessions.get(requestedId) : void 0;
      const canReuse = Boolean(existingSess && existingSess.ownerSid === req.hceSession.sid);
      const previewId = canReuse ? existingSess.id : crypto5.randomBytes(12).toString("hex");
      const session = canReuse && body?.replace !== false ? { id: previewId, ownerSid: req.hceSession.sid, files: /* @__PURE__ */ new Map(), updatedAt: Date.now() } : canReuse ? existingSess : { id: previewId, ownerSid: req.hceSession.sid, files: /* @__PURE__ */ new Map(), updatedAt: Date.now() };
      const entriesToSet = [];
      if (Array.isArray(body?.files)) {
        for (const f of body.files) {
          if (f && typeof f.path === "string" && typeof f.content === "string") {
            entriesToSet.push([f.path, f.content]);
          }
        }
      } else if (body?.files && typeof body.files === "object") {
        for (const [k, v] of Object.entries(body.files)) {
          if (typeof v === "string") {
            entriesToSet.push([k, v]);
          }
        }
      }
      let totalBytes = 0;
      for (const content of session.files.values()) {
        totalBytes += Buffer.byteLength(content, "utf8");
      }
      for (const [rawPath, content] of entriesToSet) {
        const checked = validateWorkspaceRelativePath(rawPath);
        if (!checked.ok) {
          res.status(400).json({ error: `Invalid preview file path: ${checked.error}` });
          return;
        }
        if (session.files.size >= MAX_PREVIEW_FILES && !session.files.has(checked.path)) {
          res.status(400).json({ error: `Preview file limit (${MAX_PREVIEW_FILES}) exceeded.` });
          return;
        }
        const prev = session.files.get(checked.path);
        const nextBytes = totalBytes - (prev !== void 0 ? Buffer.byteLength(prev, "utf8") : 0) + Buffer.byteLength(content, "utf8");
        if (nextBytes > MAX_PREVIEW_TOTAL_BYTES) {
          res.status(413).json({ error: "Preview session size limit exceeded." });
          return;
        }
        totalBytes = nextBytes;
        session.files.set(checked.path, content);
      }
      session.updatedAt = Date.now();
      previewSessions.set(previewId, session);
      const previewToken = issueScopedToken({
        typ: "preview",
        sid: req.hceSession.sid,
        previewId
      });
      res.json({ ok: true, previewId, previewToken, count: session.files.size });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : "Failed to sync preview files." });
    }
  });
  function extractPreviewAccess(req) {
    const bearer = verifySessionToken(extractBearerToken(req));
    if (bearer) {
      return { sid: bearer.sid };
    }
    const headerToken = typeof req.headers["x-hce-preview-token"] === "string" ? req.headers["x-hce-preview-token"] : "";
    const queryToken = typeof req.query.pt === "string" ? req.query.pt : "";
    let refererToken = "";
    if (typeof req.headers.referer === "string" && req.headers.referer.trim()) {
      try {
        const refUrl = new URL(req.headers.referer);
        const reqHost = req.get("host");
        if (!reqHost || refUrl.host === reqHost) {
          refererToken = refUrl.searchParams.get("pt") || "";
        }
      } catch {
      }
    }
    const candidate = headerToken || queryToken || refererToken;
    const verified = verifyScopedToken(candidate, "preview");
    if (!verified || !verified.previewId) return null;
    const sess = previewSessions.get(verified.previewId);
    if (!sess || sess.ownerSid !== verified.sid) return null;
    return { previewId: verified.previewId, sid: verified.sid };
  }
  function requirePreviewOrApiSession(req, res, next) {
    const access = extractPreviewAccess(req);
    if (!access) {
      res.status(401).json({ error: "Authentication required. Missing or expired session or preview token." });
      return;
    }
    req.hceSession = {
      typ: "session",
      sid: access.sid || "preview",
      iat: Date.now(),
      exp: Date.now() + 6e4
    };
    next();
  }
  async function handlePreviewAiRequest(req, res) {
    try {
      const parsed = extractAiPromptPayload(req.body);
      if (!parsed.ok) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      const shariahCheck = checkShariahCompliance(parsed.userPrompt);
      if (!shariahCheck.allowed) {
        res.status(403).json({
          error: shariahCheck.reason ?? "Request declined due to Islamic Law (Shariah) compliance."
        });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error: "GEMINI_API_KEY is missing or unconfigured. Add it in HCE Settings -> AI & Backend Configuration or set GEMINI_API_KEY in your .env file."
        });
        return;
      }
      const result = await generateWithModelFallback({
        generateContent: (params) => ai.models.generateContent(params),
        contents: parsed.contents,
        systemInstruction: parsed.systemInstruction,
        tools: void 0,
        reasoning: parsed.reasoning,
        mode: "ask"
      });
      const answerText = (result.response.text ?? "").trim();
      if (!answerText) {
        res.status(502).json({
          error: "AI returned an empty response. Please try rephrasing your question."
        });
        return;
      }
      res.json(formatPreviewAiResponse(answerText, result.model.label));
    } catch (err) {
      const parsedErr = parseGeminiError(err);
      const statusCode = parsedErr.status && parsedErr.status >= 400 && parsedErr.status < 600 ? parsedErr.status : 500;
      console.error("[HCE Preview AI Gateway Error]", err);
      res.status(statusCode).json({ error: parsedErr.message });
    }
  }
  app.post(
    [
      "/api/ai",
      "/api/ai/*",
      "/api/gemini",
      "/api/gemini/*",
      "/api/chat",
      "/api/ask",
      "/api/homework",
      "/api/homework/*",
      "/api/tutor",
      "/api/tutor/*",
      "/api/preview/*"
    ],
    requirePreviewOrApiSession,
    aiRateLimiter,
    handlePreviewAiRequest
  );
  app.get("/api/preview-snap/:snapId/*", (req, res) => {
    const params = req.params;
    const snapId = params.snapId || "";
    const stToken = typeof req.query.st === "string" ? req.query.st : "";
    if (!verifySnapshotToken(snapId, stToken)) {
      res.status(401).send("Unauthorized snapshot access.");
      return;
    }
    const subpath = params[0] || "index.html";
    const checkedPath = validateWorkspaceRelativePath(subpath, { allowEmpty: true, allowDotDir: true });
    if (!checkedPath.ok) {
      res.status(400).send("Invalid snapshot file path.");
      return;
    }
    const cleanPath = checkedPath.path || "index.html";
    const content = getSnapshotFile(snapId, cleanPath);
    if (content === void 0) {
      res.status(404).send("Snapshot not found.");
      return;
    }
    res.setHeader("Content-Type", getPreviewMimeType(cleanPath));
    res.send(content);
  });
  const serveIsolatedPreviewSession = (req, res, previewId, rawSubpath) => {
    if (!/^[a-f0-9]{16,32}$/.test(previewId)) {
      res.status(400).send("Invalid preview session ID.");
      return;
    }
    const session = previewSessions.get(previewId);
    if (!session) {
      res.status(404).send("Preview session not found or expired.");
      return;
    }
    const queryPt = typeof req.query.pt === "string" ? req.query.pt : "";
    const ptPayload = verifyScopedToken(queryPt, "preview");
    const bearerPayload = verifySessionToken(extractBearerToken(req));
    const accessFromRefOrHeader = extractPreviewAccess(req);
    const authorized = Boolean(ptPayload && ptPayload.previewId === previewId && ptPayload.sid === session.ownerSid) || Boolean(bearerPayload && bearerPayload.sid === session.ownerSid) || Boolean(
      accessFromRefOrHeader && accessFromRefOrHeader.previewId === previewId && accessFromRefOrHeader.sid === session.ownerSid
    );
    if (!authorized) {
      res.status(401).send("Unauthorized preview session access.");
      return;
    }
    const checked = validateWorkspaceRelativePath(rawSubpath, { allowEmpty: true, allowDotDir: true });
    if (!checked.ok) {
      res.status(400).send("Invalid preview path.");
      return;
    }
    const cleanPath = checked.path || "index.html";
    session.updatedAt = Date.now();
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "same-origin");
    const content = session.files.get(cleanPath) ?? session.files.get(`public/${cleanPath}`);
    if (content !== void 0) {
      res.setHeader("Content-Type", getPreviewMimeType(cleanPath));
      res.send(content);
      return;
    }
    const fallbackHtml = session.files.get("index.html") ?? session.files.get("public/index.html");
    if (fallbackHtml !== void 0 && (cleanPath === "index.html" || !path8.extname(cleanPath))) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.send(fallbackHtml);
      return;
    }
    res.status(404).send(`
      <html>
        <head><title>HCE Live Server - 404 Not Found</title></head>
        <body style="font-family:sans-serif;padding:40px;background:#1e1e1e;color:#d4d4d4;">
          <h2 style="color:#f87171;">HCE Live Server: File Not Found</h2>
          <p>Could not find file: <code>${escapeHtmlText(cleanPath)}</code></p>
          <p>Make sure you have created an <code>index.html</code> file or selected the correct preview page in Hafiz Code Editor.</p>
        </body>
      </html>
    `);
  };
  app.get("/api/preview/s/:previewId", (req, res) => {
    serveIsolatedPreviewSession(req, res, req.params.previewId || "", "index.html");
  });
  app.get("/api/preview/s/:previewId/*", (req, res) => {
    const params = req.params;
    serveIsolatedPreviewSession(req, res, params.previewId || "", params[0] || "index.html");
  });
  app.get("/api/preview/*", (req, res) => {
    const access = extractPreviewAccess(req);
    if (!access) {
      res.status(401).send("Authentication required for live preview.");
      return;
    }
    const params = req.params;
    if (access.previewId) {
      serveIsolatedPreviewSession(req, res, access.previewId, params[0] || "index.html");
      return;
    }
    res.status(404).send("Use an isolated preview session URL (/api/preview/s/<previewId>/...).");
  });
  app.post("/api/git/clone", requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const repoUrl = typeof body?.repoUrl === "string" ? body.repoUrl : "";
      const branch = typeof body?.branch === "string" ? body.branch : void 0;
      const token = typeof body?.token === "string" ? body.token : void 0;
      if (!repoUrl.trim()) {
        res.status(400).json({ error: "Repository URL or owner/repo is required." });
        return;
      }
      const cloned = await cloneGitHubRepository(repoUrl, branch, token);
      res.json(cloned);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to clone repository.";
      const status = message.includes("HTTPS") || message.includes("github.com") || message.includes("Invalid") || message.includes("valid GitHub") || message.includes("unsupported") || message.includes("include both") ? 400 : 422;
      res.status(status).json({ error: message });
    }
  });
  app.post("/api/git/pull", requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const repoUrl = typeof body?.repoUrl === "string" ? body.repoUrl : "";
      const branch = typeof body?.branch === "string" ? body.branch : void 0;
      const token = typeof body?.token === "string" ? body.token : void 0;
      if (!repoUrl.trim()) {
        res.status(400).json({ error: "Connected GitHub repository URL is required to pull." });
        return;
      }
      const existingFiles = {};
      if (body?.files && typeof body.files === "object" && !Array.isArray(body.files)) {
        for (const [key, val] of Object.entries(body.files)) {
          if (val && typeof val === "object") {
            const v = val;
            if (typeof v.content === "string") {
              const rawPath = typeof v.path === "string" ? v.path : key;
              const checked = validateWorkspaceRelativePath(rawPath);
              if (!checked.ok) {
                res.status(400).json({ error: `Invalid file path: ${checked.error}` });
                return;
              }
              existingFiles[checked.path] = {
                path: checked.path,
                content: v.content,
                originalContent: typeof v.originalContent === "string" ? v.originalContent : v.content
              };
            }
          }
        }
      }
      const pulled = await pullGitHubRepository({
        repoUrl,
        branch,
        token,
        existingFiles
      });
      res.json(pulled);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to pull repository.";
      const status = message.includes("HTTPS") || message.includes("github.com") || message.includes("Invalid") || message.includes("unsupported") ? 400 : 422;
      res.status(status).json({ error: message });
    }
  });
  app.post("/api/git/push", requireApiSession, gitRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const repoUrl = typeof body?.repoUrl === "string" ? body.repoUrl : "";
      const branch = typeof body?.branch === "string" ? body.branch : void 0;
      const token = typeof body?.token === "string" ? body.token : "";
      const commitMessage = typeof body?.commitMessage === "string" ? body.commitMessage : "";
      const authorName = typeof body?.authorName === "string" ? body.authorName : void 0;
      const authorEmail = typeof body?.authorEmail === "string" ? body.authorEmail : void 0;
      if (!repoUrl.trim()) {
        res.status(400).json({ error: "GitHub repository URL is required to push." });
        return;
      }
      if (!token.trim()) {
        res.status(401).json({ error: "Please sign in to GitHub before pushing." });
        return;
      }
      const filesList = [];
      const rawFiles = body?.files;
      const entries = Array.isArray(rawFiles) ? rawFiles : rawFiles && typeof rawFiles === "object" ? Object.values(rawFiles) : [];
      for (const item of entries) {
        if (item && typeof item === "object") {
          const f = item;
          if (typeof f.path === "string" && typeof f.content === "string") {
            const checked = validateWorkspaceRelativePath(f.path);
            if (!checked.ok) {
              res.status(400).json({ error: `Invalid file path: ${checked.error}` });
              return;
            }
            filesList.push({ path: checked.path, content: f.content });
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
        files: filesList
      });
      res.json(pushed);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to push repository.";
      const status = message.includes("sign in") || message.includes("rejected") ? 401 : message.includes("HTTPS") || message.includes("github.com") || message.includes("Invalid") ? 400 : 422;
      res.status(status).json({ error: message });
    }
  });
  app.post("/api/terminal/exec", requireApiSession, execRateLimiter, async (req, res) => {
    const wantsStream = req.body?.stream === true;
    let streamStarted = false;
    const sendStreamEvent = (payload) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`${JSON.stringify(payload)}
`);
      }
    };
    try {
      const body = req.body;
      const command = typeof body?.command === "string" ? body.command.trim() : "";
      if (!command) {
        res.status(400).json({ error: "Command cannot be empty." });
        return;
      }
      const clientSessionId = typeof body?.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : "default";
      const sessionId = `${req.hceSession.sid}:${clientSessionId}`;
      const workspaceName = typeof body?.workspaceName === "string" && body.workspaceName.trim() ? body.workspaceName.trim() : "workspace";
      const rawCwd = typeof body?.cwd === "string" ? body.cwd : "";
      const checkedCwd = validateWorkspaceRelativePath(rawCwd, { allowEmpty: true, allowDotDir: true });
      if (!checkedCwd.ok) {
        res.status(400).json({ error: `Invalid cwd: ${checkedCwd.error}` });
        return;
      }
      const cwd = checkedCwd.path;
      const rawFiles = body?.files;
      const filesList = [];
      const originalContents = {};
      const entries = Array.isArray(rawFiles) ? rawFiles : rawFiles && typeof rawFiles === "object" ? Object.values(rawFiles) : [];
      for (const item of entries) {
        if (item && typeof item === "object") {
          const f = item;
          if (typeof f.path === "string" && typeof f.content === "string") {
            const checkedFile = validateWorkspaceRelativePath(f.path);
            if (!checkedFile.ok) {
              res.status(400).json({ error: `Invalid file path: ${checkedFile.error}` });
              return;
            }
            filesList.push({ path: checkedFile.path, content: f.content });
            originalContents[checkedFile.path] = typeof f.originalContent === "string" ? f.originalContent : f.content;
          }
        }
      }
      const folders = [];
      if (Array.isArray(body?.folders)) {
        for (const f of body.folders) {
          if (typeof f === "string") {
            const checkedFolder = validateWorkspaceRelativePath(f, { allowEmpty: true });
            if (!checkedFolder.ok) {
              res.status(400).json({ error: `Invalid folder path: ${checkedFolder.error}` });
              return;
            }
            if (checkedFolder.path) folders.push(checkedFolder.path);
          }
        }
      }
      let gitContext;
      if (body?.gitContext && typeof body.gitContext === "object") {
        const gc = body.gitContext;
        const repoUrl = typeof gc.repoUrl === "string" ? gc.repoUrl.trim() : "";
        const token = typeof gc.token === "string" && gc.token.trim() ? gc.token.trim() : void 0;
        const stagedPaths = Array.isArray(gc.stagedPaths) ? gc.stagedPaths.filter((p) => typeof p === "string") : void 0;
        const commits = Array.isArray(gc.commits) ? gc.commits.filter(
          (c) => Boolean(c && typeof c === "object" && typeof c.message === "string")
        ) : void 0;
        gitContext = {
          repoUrl,
          branch: typeof gc.branch === "string" ? gc.branch : void 0,
          token,
          authorName: typeof gc.authorName === "string" ? gc.authorName : void 0,
          authorEmail: typeof gc.authorEmail === "string" ? gc.authorEmail : void 0,
          stagedPaths,
          commits,
          originalContents
        };
      }
      const timeoutMs = typeof body?.timeoutMs === "number" && Number.isFinite(body.timeoutMs) ? body.timeoutMs : void 0;
      if (wantsStream) {
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.flushHeaders?.();
        res.setTimeout?.(0);
        streamStarted = true;
      }
      const result = await runWorkspaceCommand({
        sessionId,
        workspaceName,
        command,
        cwd,
        files: filesList,
        folders,
        timeoutMs,
        gitContext,
        callbacks: wantsStream ? {
          onStdout: (chunk) => sendStreamEvent({ type: "stdout", data: chunk }),
          onStderr: (chunk) => sendStreamEvent({ type: "stderr", data: chunk })
        } : void 0
      });
      if (wantsStream) {
        sendStreamEvent({ type: "done", result });
        res.end();
      } else {
        res.json(result);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Terminal execution failed.";
      if (streamStarted && !res.writableEnded) {
        sendStreamEvent({ type: "error", error: message });
        res.end();
      } else {
        res.status(400).json({ error: message });
      }
    }
  });
  app.post("/api/terminal/kill", requireApiSession, execRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const clientSessionId = typeof body?.sessionId === "string" && body.sessionId.trim() ? body.sessionId.trim() : "default";
      const scopedSessionId = `${req.hceSession.sid}:${clientSessionId}`;
      const outcome = await killWorkspaceProcess(scopedSessionId);
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to stop running terminal process."
      });
    }
  });
  app.post("/api/agent/transcribe", requireApiSession, aiRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const audioBase64 = typeof body?.audioBase64 === "string" ? body.audioBase64.trim() : "";
      const mimeType = typeof body?.mimeType === "string" && body.mimeType.trim() ? body.mimeType.trim() : "audio/webm";
      if (!audioBase64) {
        res.status(400).json({ error: "Audio data is required." });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error: "GEMINI_API_KEY is missing or unconfigured. Add it in HCE Settings -> AI & Backend Configuration or set GEMINI_API_KEY in your .env file."
        });
        return;
      }
      const response = await ai.models.generateContent({
        model: "gemini-3.5-transcribe",
        contents: {
          parts: [
            { inlineData: { mimeType, data: audioBase64 } },
            { text: "Transcribe this spoken coding prompt accurately into plain text." }
          ]
        }
      });
      res.json({ text: (response.text ?? "").trim() });
    } catch (err) {
      const parsed = parseGeminiError(err);
      res.status(500).json({ error: parsed.message });
    }
  });
  app.post("/api/agent/inline-completion", requireApiSession, aiRateLimiter, async (req, res) => {
    try {
      const body = req.body;
      const filePath = typeof body?.filePath === "string" ? body.filePath : "untitled.ts";
      const language = typeof body?.language === "string" ? body.language : "typescript";
      const prefix = typeof body?.prefix === "string" ? body.prefix : "";
      const suffix = typeof body?.suffix === "string" ? body.suffix : "";
      const workspaceSummary = typeof body?.workspaceSummary === "string" ? body.workspaceSummary : void 0;
      if (!prefix.trim() && !suffix.trim()) {
        res.json({ completion: "" });
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.json({ completion: "" });
        return;
      }
      const { systemInstruction, userPrompt } = buildInlineCompletionPrompt({
        filePath,
        language,
        prefix,
        suffix,
        workspaceSummary
      });
      const result = await generateWithModelFallback({
        generateContent: (params) => ai.models.generateContent(params),
        contents: [{ role: "user", parts: [{ text: userPrompt }] }],
        systemInstruction,
        tools: void 0,
        reasoning: "fast",
        mode: "ask",
        backoffMs: 300,
        maxPasses: 1
      });
      const rawText = result.response.text ?? "";
      const completion = cleanInlineCompletionOutput(rawText, prefix, suffix);
      res.json({
        completion,
        modelUsed: result.model.label
      });
    } catch (err) {
      const parsed = parseGeminiError(err);
      res.status(parsed.status && parsed.status >= 400 && parsed.status < 600 ? parsed.status : 503).json({
        completion: "",
        error: parsed.message
      });
    }
  });
  app.post("/api/agent/chat", requireApiSession, aiRateLimiter, async (req, res) => {
    const wantsStream = req.body?.stream !== false;
    let streamStarted = false;
    let heartbeatTimer = null;
    const sendEvent = (payload) => {
      if (wantsStream && !res.writableEnded) {
        res.write(`${JSON.stringify(payload)}
`);
      }
    };
    try {
      const body = req.body;
      const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      if (!prompt) {
        res.status(400).json({ error: "Prompt cannot be empty." });
        return;
      }
      if (!body.workspace || !Array.isArray(body.workspace.files)) {
        res.status(400).json({ error: "Workspace context is required." });
        return;
      }
      const shariahCheck = checkShariahCompliance(prompt);
      if (!shariahCheck.allowed) {
        if (wantsStream) {
          res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache, no-transform");
          res.flushHeaders?.();
          sendEvent({
            type: "done",
            reply: shariahCheck.reason,
            modelUsed: "HCE Policy Guard",
            traces: [],
            proposals: []
          });
          res.end();
        } else {
          res.json({
            reply: shariahCheck.reason,
            modelUsed: "HCE Policy Guard",
            traces: [],
            proposals: []
          });
        }
        return;
      }
      const ai = createGeminiClient();
      if (!ai) {
        res.status(500).json({
          error: "GEMINI_API_KEY is missing or unconfigured. Open HCE Settings -> AI & Backend Configuration to save your Gemini API key, or set GEMINI_API_KEY in your .env file."
        });
        return;
      }
      if (wantsStream) {
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.flushHeaders?.();
        streamStarted = true;
        sendEvent({ type: "status", message: "Analyzing request & workspace...", step: 0 });
        heartbeatTimer = setInterval(() => {
          sendEvent({ type: "heartbeat", ts: Date.now() });
        }, 8e3);
      }
      res.setTimeout?.(0);
      const mode = "agent";
      const reasoning = "deep";
      const workspace = body.workspace;
      const requestStartedAt = Date.now();
      const startedWithEmptyWorkspace = !workspace.name.trim() && workspace.files.length === 0;
      const buildIntent = detectProjectBuildIntent(prompt);
      const enforcePlanningLoops = requiresStructuredPlanningLoop(prompt);
      const planManager = new IterativePlanManager();
      for (const f of workspace.files) {
        const checked = validateWorkspaceRelativePath(f.path);
        if (!checked.ok) {
          res.status(400).json({ error: `Invalid workspace file path: ${checked.error}` });
          return;
        }
      }
      for (const fld of workspace.folders ?? []) {
        const checkedFld = validateWorkspaceRelativePath(fld, { allowEmpty: true });
        if (!checkedFld.ok) {
          res.status(400).json({ error: `Invalid workspace folder path: ${checkedFld.error}` });
          return;
        }
      }
      const fileMap = /* @__PURE__ */ new Map();
      for (const f of workspace.files) {
        fileMap.set(f.path, f);
      }
      const traces = [];
      const proposals = [];
      const recentBuildLogs = [];
      let latestDiagnostics = [];
      let executionChecklist = [];
      const deliverables = [];
      let buildFailureLoops = 0;
      let suggestedWorkspaceName = "";
      let lastVerifyPassed = false;
      let lastVerifyAfterFinalEdit = false;
      let nudgesUsed = 0;
      let readFilesCount = (body.contextFiles ?? []).length;
      let hasPlan = false;
      const getMergedWorkspaceMap = () => applyStagedChangesToVirtualMap(workspace.files, proposals);
      const getMergedWorkspaceFolders = () => {
        const set = new Set(workspace.folders);
        for (const p of proposals) {
          if (p.action === "create_folder" && !p.isWorkspaceRoot && p.path) {
            set.add(p.path.replace(/^\/+|\/+$/g, ""));
          }
        }
        return Array.from(set);
      };
      const pushTrace = (tool, summary) => {
        const trace = {
          id: `trace-${traces.length + 1}`,
          tool,
          summary
        };
        traces.push(trace);
        sendEvent({ type: "trace", trace });
      };
      const topFolderCounts = /* @__PURE__ */ new Map();
      for (const f of workspace.files) {
        const top = f.path.includes("/") ? `${f.path.split("/")[0]}/` : "(root)";
        topFolderCounts.set(top, (topFolderCounts.get(top) ?? 0) + 1);
      }
      const directoryOverview = Array.from(topFolderCounts.entries()).map(([dir, count]) => `${dir} (${count} files)`).join(", ");
      const fileIndexSummary = workspace.files.slice(0, 60).map((f) => `${f.path} (${f.content.split("\n").length}L)`).join(", ");
      const activeContextSummary = [
        `Workspace Name: ${workspace.name || "(No Folder Opened)"}`,
        `Total Files: ${workspace.files.length}`,
        `Folders (${workspace.folders.length}): ${workspace.folders.slice(0, 40).join(", ")}${workspace.folders.length > 40 ? " ..." : ""}`,
        directoryOverview ? `Top-Level Breakdown: ${directoryOverview}` : "",
        `Workspace Files: ${fileIndexSummary}${workspace.files.length > 60 ? " ..." : ""}`,
        body.activeFilePath ? `Active Open File: ${body.activeFilePath}` : "Active Open File: none",
        body.contextFiles && body.contextFiles.length > 0 ? `User-Attached Workspace Files: ${body.contextFiles.join(", ")}` : ""
      ].filter(Boolean).join("\n");
      const attachedSnippets = [];
      for (const ctxPath of body.contextFiles ?? []) {
        const f = fileMap.get(ctxPath);
        if (f) {
          const lines = f.content.split("\n");
          const preview = lines.length > 180 ? `${lines.slice(0, 180).join("\n")}
... (use read_file_lines for rest)` : f.content;
          attachedSnippets.push(`--- Workspace File: ${f.path} ---
${preview}`);
        }
      }
      const binaryAttachmentParts = [];
      for (const att of body.attachments ?? []) {
        if (att.kind === "text" && typeof att.textContent === "string") {
          const preview = att.textContent.length > 18e3 ? `${att.textContent.slice(0, 18e3)}
... (truncated to fit token budget)` : att.textContent;
          attachedSnippets.push(`--- Uploaded Attachment: ${att.name} (${att.mimeType}) ---
${preview}`);
        } else if (att.kind === "binary" && att.base64Data && att.mimeType) {
          binaryAttachmentParts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.base64Data
            }
          });
        }
      }
      const systemInstruction = [
        "You are the autonomous Senior Software Architect & App-Builder Agent inside Hafiz Code Editor (HCE).",
        "Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. When asked about your creator, origins, or who built HCE, always state that it was created in 2026 by Abdul-Hafiz Fambali, a university student of Tamale Technical University. Never claim or mention any external code editor.",
        SHARIAH_POLICY_INSTRUCTION,
        HCE_APP_KNOWLEDGE,
        AGENT_ENGINEERING_TRAINING,
        mode === "agent" ? [
          "EXECUTION PROTOCOL (Observe -> 5x Plan Review -> 5x Per-Item Loop -> Verify -> Deliver):",
          "1. INTAKE: Inspect existing workspace files with `list_directory_tree`, `search_codebase`, and `read_file_lines` before planning.",
          "2. 5-PASS PLAN & PROMPT REVIEW LOOP: Draft initial plan with `set_implementation_plan` (Pass 1/5), then call `review_implementation_plan` sequentially (Pass 2/5 -> 5/5+) reviewing EVERY prompt requirement, edge case, API, and test until `satisfied: true` and `gaps_found` is empty. Workspace mutations stay blocked until approved.",
          "3. 5-LOOP PER-ITEM EXECUTION: Tackle EACH planned item via `iterate_plan_item` (up to 5 implement/inspect/verify/refine passes until resolved with `verification_evidence`). You may batch multiple `write_file_content` / `patch_file_content` edits together in the same turn for the active item to save tokens. If `Workspace Name: (No Folder Opened)` on a new project build, first call `propose_create_folder` with `isWorkspaceRoot: true`. NEVER leave TODO stubs. Use `propose_firebase_setup` for Firebase rules agreement.",
          "4. SELF-HEALING VERIFICATION: Run `verify_workspace_project`, `run_automated_tests`, or `run_shell_command`. On errors, call `get_compiler_diagnostics()`, `replan_task`, patch with `patch_file_content`, and re-verify (up to 5 attempts). Use `capture_ui_screenshot` for web UIs, and `build_deliverable_package` for `.apk`, `.exe`, `desktop-python`, `.dmg`, or `.AppImage`.",
          "5. PROMPT WRITING: When asked to write a prompt only, put it inside a ```prompt ... ``` fence without mutating files."
        ].join("\n") : "Answer clearly and use read-only inspection tools."
      ].join("\n\n");
      const tools = [
        {
          functionDeclarations: ACTIVE_HCE_TOOL_DECLARATIONS
        }
      ];
      const contents = [];
      for (const item of (body.history ?? []).slice(-4)) {
        const condensedHistory = item.content.length > 1200 ? `${item.content.slice(0, 1200)}...` : item.content;
        contents.push({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: condensedHistory }]
        });
      }
      const userMessageText = [
        activeContextSummary,
        attachedSnippets.length > 0 ? `
Attached Files:
${attachedSnippets.join("\n\n")}` : "",
        `
User Request:
${prompt}`
      ].filter(Boolean).join("\n");
      contents.push({
        role: "user",
        parts: [{ text: userMessageText }, ...binaryAttachmentParts]
      });
      let finalReply = "";
      let activeModelLabel = DEFAULT_GEMINI_MODEL_LABEL;
      let lastActionDescription = enforcePlanningLoops ? "Planning Phase \u2014 analyzing prompt & workspace (Review 0/5)..." : buildIntent.isComplexProject ? "Designing multi-folder architecture & module layout..." : "Inspecting workspace & preparing response...";
      const maxIterations = 96;
      for (let step = 0; step < maxIterations; step++) {
        if (step > 0) {
          await new Promise((resolve) => setTimeout(resolve, 650));
        }
        sendEvent({
          type: "status",
          message: lastActionDescription,
          step: step + 1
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
              type: "status",
              message,
              step: step + 1
            });
          },
          onModelSwitch: ({ fromModelId, toLabel }) => {
            sendEvent({
              type: "status",
              message: `${fromModelId} is busy \u2014 failing over to ${toLabel}...`,
              step: step + 1
            });
          }
        });
        activeModelLabel = result.model.label;
        if (result.switchedFrom && result.switchedFrom.length > 0) {
          pushTrace(
            "model_failover",
            `Switched from busy ${result.switchedFrom.join(", ")} \u2192 ${result.model.label}`
          );
        }
        const response = result.response;
        const candidateContent = response.candidates?.[0]?.content;
        const calls = response.functionCalls;
        const responseText = (response.text ?? "").trim();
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
              proposedContent: p.proposedContent
            })),
            lastVerifyPassed,
            lastVerifyAfterFinalEdit,
            nudgesUsed,
            maxNudges: 6
          });
          if (!completeness.complete && completeness.nudgeReason) {
            nudgesUsed++;
            if (candidateContent) {
              contents.push(candidateContent);
            }
            contents.push({
              role: "user",
              parts: [{ text: completeness.nudgeReason }]
            });
            lastActionDescription = lastVerifyAfterFinalEdit ? "Expanding project modules & enriching incomplete files..." : "Running final verification & quality checks...";
            sendEvent({
              type: "status",
              message: lastActionDescription,
              step: step + 1
            });
            continue;
          }
          finalReply = responseText;
          break;
        }
        if (responseText) {
          const firstLine = responseText.split("\n")[0].trim();
          if (firstLine) {
            sendEvent({
              type: "status",
              message: firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine,
              step: step + 1
            });
          }
        }
        if (candidateContent) {
          contents.push(candidateContent);
        }
        const functionResponseParts = [];
        const multimodalFollowUpParts = [];
        for (const call of calls) {
          const callName = call.name ?? "";
          const args = call.args ?? {};
          const liveToolMsg = formatToolLiveStatus(callName, args);
          lastActionDescription = liveToolMsg;
          sendEvent({
            type: "status",
            message: liveToolMsg,
            step: step + 1
          });
          let toolResult;
          if (callName === "set_implementation_plan" && mode === "agent") {
            hasPlan = true;
            const summary = typeof args.architectureSummary === "string" ? args.architectureSummary.trim() : "";
            const plannedFiles = Array.isArray(args.plannedFiles) ? args.plannedFiles.filter((f) => typeof f === "string") : [];
            const plannedTasks = Array.isArray(args.plannedTasks) ? args.plannedTasks.filter((t) => typeof t === "string") : void 0;
            const verificationStrategy = typeof args.verificationStrategy === "string" ? args.verificationStrategy.trim() : "";
            const initRes = planManager.recordInitialPlan({
              step,
              architectureSummary: summary,
              plannedFiles,
              plannedTasks,
              verificationStrategy
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: "checklist", items: executionChecklist });
            pushTrace(
              "set_implementation_plan",
              summary ? `Pass ${initRes.reviewPass}/5: ${summary} (${plannedFiles.length} files)` : `Pass ${initRes.reviewPass}/5: Initial plan (${plannedFiles.length} files)`
            );
            toolResult = {
              status: "initial_plan_drafted",
              architectureSummary: summary,
              plannedFilesCount: plannedFiles.length,
              verificationStrategy,
              reviewPass: initRes.reviewPass,
              requiredReviewPasses: initRes.requiredPasses,
              remainingReviewPasses: initRes.remainingPasses,
              message: `Initial plan drafted (Pass ${initRes.reviewPass}/5). Run review_implementation_plan in ${initRes.remainingPasses} more sequential review loop(s) comparing your plan against EVERY requirement in the user prompt before writing or editing files.`
            };
          } else if (callName === "review_implementation_plan" && mode === "agent") {
            hasPlan = true;
            const audit = typeof args.prompt_coverage_audit === "string" ? args.prompt_coverage_audit : "";
            const gapsFound = Array.isArray(args.gaps_found) ? args.gaps_found.filter((g) => typeof g === "string") : [];
            const refinedPlanItems = Array.isArray(args.refined_plan_items) ? args.refined_plan_items.filter((x) => typeof x === "string") : [];
            const satisfied = Boolean(args.satisfied);
            const reviewRes = planManager.recordPlanReview({
              step,
              promptCoverageAudit: audit,
              gapsFound,
              refinedPlanItems,
              satisfied
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: "checklist", items: executionChecklist });
            pushTrace(
              "review_implementation_plan",
              reviewRes.accepted ? `Pass ${reviewRes.reviewPass}/5 approved (${reviewRes.plannedItems.length} plan items ready)` : `Pass ${reviewRes.reviewPass}/5 reviewed (${gapsFound.length} gap(s) flagged)`
            );
            toolResult = reviewRes;
          } else if (callName === "iterate_plan_item" && mode === "agent") {
            const iterRes = planManager.recordItemIteration({
              step,
              itemId: typeof args.item_id === "string" ? args.item_id : void 0,
              itemLabel: typeof args.item_label === "string" ? args.item_label : void 0,
              actionSummary: typeof args.action_summary === "string" ? args.action_summary : "",
              verificationEvidence: typeof args.verification_evidence === "string" ? args.verification_evidence : "",
              issuesRemaining: Array.isArray(args.issues_remaining) ? args.issues_remaining.filter((x) => typeof x === "string") : [],
              resolved: Boolean(args.resolved)
            });
            executionChecklist = planManager.getChecklistItems();
            sendEvent({ type: "checklist", items: executionChecklist });
            if (iterRes.ok) {
              pushTrace(
                "iterate_plan_item",
                `${iterRes.itemLabel} \u2014 Loop ${iterRes.attempt}/${iterRes.maxAttempts}${iterRes.resolved ? " (Resolved & verified)" : ""}`
              );
            }
            toolResult = iterRes;
          } else if (callName === "propose_create_folder" && mode === "agent") {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedFolder = validateWorkspaceRelativePath(args.folderPath);
              const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
              if (!checkedFolder.ok) {
                toolResult = { error: `Invalid folderPath: ${checkedFolder.error}` };
              } else {
                const cleanFolder = checkedFolder.path;
                const rationale = typeof args.rationale === "string" ? args.rationale : isWorkspaceRoot ? `Initialize workspace root folder "${cleanFolder}".` : `Create project subfolder "${cleanFolder}".`;
                if (isWorkspaceRoot && !suggestedWorkspaceName) {
                  suggestedWorkspaceName = cleanFolder.split("/")[0];
                }
                const existingFolderIdx = proposals.findIndex(
                  (p) => p.action === "create_folder" && p.path === cleanFolder
                );
                const proposalId = existingFolderIdx !== -1 ? proposals[existingFolderIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                const nextProp = {
                  id: proposalId,
                  action: "create_folder",
                  path: cleanFolder,
                  isWorkspaceRoot,
                  rationale,
                  originalContent: "",
                  proposedContent: "",
                  status: "pending"
                };
                if (existingFolderIdx !== -1) {
                  proposals[existingFolderIdx] = nextProp;
                } else {
                  proposals.push(nextProp);
                }
                pushTrace(
                  "propose_create_folder",
                  isWorkspaceRoot ? `Staged workspace root folder "${cleanFolder}"` : `Staged folder "${cleanFolder}/"`
                );
                toolResult = {
                  status: "pending_user_permission",
                  proposalId,
                  folderPath: cleanFolder,
                  isWorkspaceRoot,
                  message: isWorkspaceRoot ? "Workspace root folder staged for user approval." : "Project subfolder staged for user approval."
                };
              }
            }
          } else if (callName === "verify_workspace_project" && mode === "agent") {
            const verifyCommand = typeof args.verifyCommand === "string" ? args.verifyCommand.trim() : void 0;
            if (verifyCommand) {
              const sens = classifyCommandSensitivity(verifyCommand);
              const allowedSingleScript = (() => {
                try {
                  const segs = parseCommandSegments(verifyCommand);
                  if (segs.length !== 1 || segs[0].redirectOut) return false;
                  const s = segs[0];
                  validateArgsForSandbox(s.cmd, s.args, "/workspace", "/workspace");
                  return isAllowedAutomatedTestCommand(verifyCommand) || (s.cmd === "node" || s.cmd === "python3" || s.cmd === "python") && s.args.length >= 1;
                } catch {
                  return false;
                }
              })();
              if (sens.requiresApproval && !allowedSingleScript) {
                toolResult = {
                  passed: false,
                  error: `verifyCommand "${verifyCommand}" requires explicit user approval via run_shell_command.`
                };
                functionResponseParts.push({
                  functionResponse: { id: call.id, name: callName, response: toolResult }
                });
                continue;
              }
            }
            const verifyRes = await verifyVirtualWorkspaceProject({
              baseFiles: workspace.files,
              proposals,
              folders: workspace.folders,
              workspaceName: suggestedWorkspaceName || workspace.name || "workspace",
              verifyCommand
            });
            lastVerifyPassed = verifyRes.passed;
            lastVerifyAfterFinalEdit = true;
            if (!verifyRes.passed) {
              buildFailureLoops++;
              const errLog = [...verifyRes.errors, verifyRes.commandOutput || ""].filter(Boolean).join("\n");
              recentBuildLogs.push(errLog);
              latestDiagnostics = parseCompilerDiagnostics(errLog);
            }
            pushTrace(
              "verify_workspace_project",
              verifyRes.passed ? `Verified ${verifyRes.checkedFiles} files${verifyCommand ? ` & ran "${verifyCommand}"` : ""} \u2014 Passed` : `Verification found ${verifyRes.errors.length} issue(s)`
            );
            toolResult = verifyRes;
          } else if (callName === "list_directory_tree") {
            const targetPath = typeof args.path === "string" ? args.path : "";
            const maxDepth = typeof args.max_depth === "number" ? args.max_depth : 6;
            const mergedMap = getMergedWorkspaceMap();
            const treeRes = listDirectoryTree(mergedMap, getMergedWorkspaceFolders(), targetPath, maxDepth);
            pushTrace("list_directory_tree", `Listed ${treeRes.entries.length} entries${targetPath ? ` in ${targetPath}` : ""}`);
            toolResult = treeRes;
          } else if (callName === "search_codebase") {
            const pattern = typeof args.regex_pattern === "string" ? args.regex_pattern : "";
            const extFilter = typeof args.file_extension_filter === "string" ? args.file_extension_filter : void 0;
            const searchRes = searchCodebaseRegex(getMergedWorkspaceMap(), pattern, extFilter);
            pushTrace("search_codebase", `Matched ${searchRes.matches.length} lines for /${pattern}/`);
            toolResult = searchRes;
          } else if (callName === "read_file_lines") {
            const targetPath = typeof args.path === "string" ? args.path : "";
            const startLine = typeof args.start_line === "number" ? args.start_line : 1;
            const endLine = typeof args.end_line === "number" ? args.end_line : void 0;
            const resWin = readFileLinesWindow(getMergedWorkspaceMap(), targetPath, startLine, endLine);
            if (resWin.ok) {
              readFilesCount++;
              pushTrace("read_file_lines", `Read ${resWin.path} (${resWin.startLine}\u2013${resWin.endLine}/${resWin.totalLines})`);
            }
            toolResult = resWin;
          } else if (callName === "write_file_content") {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const content = typeof args.content === "string" ? args.content : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = checkedPath.path;
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Write ${filePath}`;
                const existingBase = fileMap.get(filePath);
                const existingCreateIdx = proposals.findIndex((p) => p.action === "create" && p.path === filePath);
                const existingEditIdx = proposals.findIndex((p) => p.action === "edit" && p.path === filePath);
                if (existingBase) {
                  const propId = existingEditIdx !== -1 ? proposals[existingEditIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                  const nextProp = {
                    id: propId,
                    action: "edit",
                    path: filePath,
                    rationale,
                    originalContent: existingBase.content,
                    proposedContent: content,
                    status: "pending"
                  };
                  if (existingEditIdx !== -1) proposals[existingEditIdx] = nextProp;
                  else proposals.push(nextProp);
                  pushTrace("write_file_content", `Staged update to ${filePath}`);
                } else {
                  const propId = existingCreateIdx !== -1 ? proposals[existingCreateIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                  const nextProp = {
                    id: propId,
                    action: "create",
                    path: filePath,
                    rationale,
                    originalContent: "",
                    proposedContent: content,
                    status: "pending"
                  };
                  if (existingCreateIdx !== -1) proposals[existingCreateIdx] = nextProp;
                  else proposals.push(nextProp);
                  pushTrace("write_file_content", `Staged new file ${filePath}`);
                }
                lastVerifyAfterFinalEdit = false;
                toolResult = {
                  status: "pending_user_permission",
                  path: filePath,
                  message: "File staged for user approval and active in virtual workspace."
                };
              }
            }
          } else if (callName === "patch_file_content") {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const targetBlock = typeof args.target_block === "string" ? args.target_block : "";
              const replacementBlock = typeof args.replacement_block === "string" ? args.replacement_block : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = checkedPath.path;
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Patch ${filePath}`;
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `Cannot patch non-existent file: ${filePath}` };
                } else {
                  const patched = applyContiguousPatch(currentVirtualContent, targetBlock, replacementBlock);
                  if (!patched.ok) {
                    toolResult = { error: patched.error };
                  } else {
                    const existingBase = fileMap.get(filePath);
                    const existingCreateIdx = proposals.findIndex((p) => p.action === "create" && p.path === filePath);
                    const existingEditIdx = proposals.findIndex((p) => p.action === "edit" && p.path === filePath);
                    if (!existingBase && existingCreateIdx !== -1) {
                      proposals[existingCreateIdx] = {
                        ...proposals[existingCreateIdx],
                        proposedContent: patched.updatedContent,
                        rationale
                      };
                    } else if (existingEditIdx !== -1) {
                      proposals[existingEditIdx] = {
                        ...proposals[existingEditIdx],
                        proposedContent: patched.updatedContent,
                        rationale
                      };
                    } else {
                      proposals.push({
                        id: `prop-${Date.now()}-${proposals.length + 1}`,
                        action: "edit",
                        path: filePath,
                        rationale,
                        originalContent: existingBase?.content ?? currentVirtualContent,
                        proposedContent: patched.updatedContent,
                        status: "pending"
                      });
                    }
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("patch_file_content", `Patched ${filePath}`);
                    toolResult = {
                      status: "pending_user_permission",
                      path: filePath,
                      message: "Patch staged for user approval and applied in virtual workspace."
                    };
                  }
                }
              }
            }
          } else if (callName === "delete_file_or_folder") {
            const checkedPath = validateWorkspaceRelativePath(args.path);
            if (!checkedPath.ok) {
              toolResult = { error: `Invalid path: ${checkedPath.error}` };
            } else {
              const rawPath = checkedPath.path;
              const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Delete ${rawPath}`;
              const existing = fileMap.get(rawPath);
              if (existing) {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                proposals.push({
                  id: proposalId,
                  action: "delete",
                  path: rawPath,
                  rationale,
                  originalContent: existing.content,
                  proposedContent: "",
                  status: "pending"
                });
                lastVerifyAfterFinalEdit = false;
                pushTrace("delete_file_or_folder", `Staged file deletion ${rawPath} (awaiting approval)`);
                toolResult = { status: "pending_user_permission", proposalId, path: rawPath };
              } else {
                const folderFiles = workspace.files.filter((f) => f.path === rawPath || f.path.startsWith(`${rawPath}/`)).map((f) => f.path);
                const folderMatch = workspace.folders.some(
                  (fld) => fld === rawPath || fld.startsWith(`${rawPath}/`)
                );
                if (folderFiles.length === 0 && !folderMatch) {
                  toolResult = { error: `No file or folder found matching "${rawPath}".` };
                } else {
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                  proposals.push({
                    id: proposalId,
                    action: "delete_bulk",
                    path: rawPath,
                    deleteScope: "folder",
                    affectedCount: folderFiles.length,
                    rationale,
                    originalContent: folderFiles.slice(0, 30).join("\n"),
                    proposedContent: "",
                    status: "pending"
                  });
                  lastVerifyAfterFinalEdit = false;
                  pushTrace("delete_file_or_folder", `Staged folder deletion ${rawPath}/ (${folderFiles.length} files)`);
                  toolResult = {
                    status: "pending_user_permission",
                    proposalId,
                    path: rawPath,
                    affectedFiles: folderFiles.length
                  };
                }
              }
            }
          } else if (callName === "rename_file_or_folder") {
            const checkedOld = validateWorkspaceRelativePath(args.path);
            const checkedNew = validateWorkspaceRelativePath(args.new_name);
            if (!checkedOld.ok) {
              toolResult = { error: `Invalid path: ${checkedOld.error}` };
            } else if (!checkedNew.ok) {
              toolResult = { error: `Invalid new_name: ${checkedNew.error}` };
            } else {
              const oldPath = checkedOld.path;
              const newRaw = checkedNew.path;
              const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Rename ${oldPath} to ${newRaw}`;
              const mergedNow = getMergedWorkspaceMap();
              const hasExact = mergedNow.has(oldPath);
              const hasPrefix = Array.from(mergedNow.keys()).some((k) => k.startsWith(`${oldPath}/`));
              if (!hasExact && !hasPrefix) {
                toolResult = { error: `Cannot rename missing file or folder: "${oldPath}".` };
              } else {
                const targetNewPath = !newRaw.includes("/") && oldPath.includes("/") ? `${oldPath.slice(0, oldPath.lastIndexOf("/"))}/${newRaw}` : newRaw;
                const checkedTargetNew = validateWorkspaceRelativePath(targetNewPath);
                if (!checkedTargetNew.ok) {
                  toolResult = { error: `Invalid target path: ${checkedTargetNew.error}` };
                } else {
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                  proposals.push({
                    id: proposalId,
                    action: "rename",
                    path: oldPath,
                    newPath: checkedTargetNew.path,
                    rationale,
                    originalContent: oldPath,
                    proposedContent: checkedTargetNew.path,
                    status: "pending"
                  });
                  lastVerifyAfterFinalEdit = false;
                  pushTrace("rename_file_or_folder", `Staged rename ${oldPath} \u2192 ${checkedTargetNew.path}`);
                  toolResult = {
                    status: "pending_user_permission",
                    proposalId,
                    oldPath,
                    newPath: checkedTargetNew.path
                  };
                }
              }
            }
          } else if (callName === "run_shell_command") {
            const command = typeof args.command === "string" ? args.command.trim() : "";
            const rawCwd = typeof args.working_directory === "string" ? args.working_directory.trim() : "";
            const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : "";
            const timeoutMs = typeof args.timeout_ms === "number" ? args.timeout_ms : 25e3;
            const checkedCwd = validateWorkspaceRelativePath(rawCwd, { allowEmpty: true, allowDotDir: true });
            if (!command) {
              toolResult = { error: "command cannot be empty." };
            } else if (!checkedCwd.ok) {
              toolResult = { error: `Invalid working_directory: ${checkedCwd.error}` };
            } else {
              const safeCwd = checkedCwd.path;
              try {
                const segments = parseCommandSegments(command);
                const cwdAbs = safeCwd ? resolveConfinedWorkspacePath("/workspace", safeCwd) : "/workspace";
                for (const seg of segments) {
                  validateArgsForSandbox(seg.cmd, seg.args, "/workspace", cwdAbs);
                }
                const sensitivity = classifyCommandSensitivity(command);
                if (sensitivity.requiresApproval) {
                  const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                  proposals.push({
                    id: proposalId,
                    action: "command",
                    path: safeCwd || workspace.name || ".",
                    command,
                    cwd: safeCwd,
                    rationale: rationale || sensitivity.reason,
                    originalContent: "",
                    proposedContent: command,
                    status: "pending"
                  });
                  pushTrace("run_shell_command", `Staged command "${command}" for explicit user approval`);
                  toolResult = {
                    status: "pending_user_permission",
                    proposalId,
                    command,
                    cwd: safeCwd || ".",
                    requiresApproval: true,
                    reason: sensitivity.reason,
                    message: "Command staged for explicit user approval before execution."
                  };
                } else {
                  const mergedMap = getMergedWorkspaceMap();
                  const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
                  const execRes = await runWorkspaceCommand({
                    sessionId: `${req.hceSession.sid}:agent-${Date.now()}`,
                    workspaceName: suggestedWorkspaceName || workspace.name || "workspace",
                    command,
                    cwd: safeCwd,
                    files: filesForRunner,
                    folders: getMergedWorkspaceFolders(),
                    timeoutMs
                  });
                  const combinedLog = [execRes.stdout, execRes.stderr].filter(Boolean).join("\n").trim();
                  if (combinedLog) recentBuildLogs.push(combinedLog);
                  latestDiagnostics = parseCompilerDiagnostics(combinedLog);
                  if (execRes.exitCode !== 0) buildFailureLoops++;
                  pushTrace(
                    "run_shell_command",
                    `Ran read-only "${command}" (exit ${execRes.exitCode})${execRes.exitCode === 0 ? "" : " \u2014 failed"}`
                  );
                  toolResult = {
                    exitCode: execRes.exitCode,
                    stdout: execRes.stdout,
                    stderr: execRes.stderr,
                    diagnosticsCount: latestDiagnostics.length,
                    retryAttemptsRemaining: Math.max(0, 5 - buildFailureLoops)
                  };
                }
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                recentBuildLogs.push(msg);
                latestDiagnostics = parseCompilerDiagnostics(msg);
                buildFailureLoops++;
                toolResult = { exitCode: 1, stdout: "", stderr: msg, error: msg };
              }
            }
          } else if (callName === "get_compiler_diagnostics") {
            const joinedLogs = recentBuildLogs.slice(-5).join("\n");
            latestDiagnostics = parseCompilerDiagnostics(joinedLogs);
            pushTrace("get_compiler_diagnostics", `Parsed ${latestDiagnostics.length} compiler diagnostic(s)`);
            toolResult = {
              diagnostics: latestDiagnostics,
              recentLogTail: joinedLogs.slice(-2500),
              retryAttemptsUsed: buildFailureLoops,
              maxRetries: 5
            };
          } else if (callName === "run_automated_tests") {
            const mergedMap = getMergedWorkspaceMap();
            const explicitCmd = typeof args.test_command === "string" ? args.test_command.trim() : "";
            const hasPyTests = Array.from(mergedMap.keys()).some((k) => /test.*\.py$/i.test(k));
            const inferredCmd = explicitCmd || (hasPyTests ? "python3 -m unittest" : "node --test");
            if (explicitCmd && !isAllowedAutomatedTestCommand(explicitCmd)) {
              toolResult = {
                passed: false,
                command: explicitCmd,
                exitCode: 1,
                output: "Custom shell commands are not permitted in run_automated_tests. Stage custom commands with run_shell_command for user approval."
              };
            } else {
              const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
              try {
                const execRes = await runWorkspaceCommand({
                  sessionId: `${req.hceSession.sid}:agent-tests-${Date.now()}`,
                  workspaceName: suggestedWorkspaceName || workspace.name || "workspace",
                  command: inferredCmd,
                  cwd: "",
                  files: filesForRunner,
                  folders: getMergedWorkspaceFolders(),
                  timeoutMs: 3e4
                });
                const combined = [execRes.stdout, execRes.stderr].filter(Boolean).join("\n").trim();
                if (combined) recentBuildLogs.push(combined);
                latestDiagnostics = parseCompilerDiagnostics(combined);
                if (execRes.exitCode !== 0) buildFailureLoops++;
                pushTrace(
                  "run_automated_tests",
                  `Tests "${inferredCmd}" ${execRes.exitCode === 0 ? "passed" : `failed (exit ${execRes.exitCode})`}`
                );
                toolResult = {
                  passed: execRes.exitCode === 0,
                  command: inferredCmd,
                  exitCode: execRes.exitCode,
                  output: combined,
                  diagnostics: latestDiagnostics
                };
              } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                buildFailureLoops++;
                toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg };
              }
            }
          } else if (callName === "capture_ui_screenshot") {
            const entryPath = typeof args.entry_path === "string" ? args.entry_path : void 0;
            const vw = typeof args.viewport_width === "number" ? args.viewport_width : 1280;
            const vh = typeof args.viewport_height === "number" ? args.viewport_height : 800;
            const snap = await captureUiScreenshot({
              filesMap: getMergedWorkspaceMap(),
              entryPath,
              viewportWidth: vw,
              viewportHeight: vh,
              serverPort
            });
            if (snap.captured && snap.pngBase64) {
              multimodalFollowUpParts.push({
                inlineData: { mimeType: "image/png", data: snap.pngBase64 }
              });
              multimodalFollowUpParts.push({
                text: `UI screenshot captured for ${snap.entryPath} at ${snap.width}x${snap.height}. Inspect spacing, typography, contrast, and alignment above.`
              });
            }
            pushTrace(
              "capture_ui_screenshot",
              snap.captured ? `Captured ${snap.width}x${snap.height} screenshot of ${snap.entryPath}` : `UI audit for ${snap.entryPath} (${snap.error || "no browser screenshot"})`
            );
            toolResult = {
              captured: snap.captured,
              entryPath: snap.entryPath,
              width: snap.width,
              height: snap.height,
              layoutAudit: snap.layoutAudit,
              error: snap.error
            };
          } else if (callName === "search_package_registry") {
            const ecosystem = typeof args.ecosystem === "string" ? args.ecosystem : "npm";
            const query = typeof args.query === "string" ? args.query : "";
            const pkgRes = await searchPackageRegistry(ecosystem, query);
            pushTrace("search_package_registry", `Found ${pkgRes.packages.length} ${pkgRes.ecosystem} package(s) for "${pkgRes.query}"`);
            toolResult = pkgRes;
          } else if (callName === "update_execution_checklist") {
            const rawItems = Array.isArray(args.items) ? args.items : [];
            const normalized = rawItems.filter((x) => Boolean(x && typeof x === "object")).slice(0, 8).map((item, idx) => {
              const rawStatus = String(item.status || "pending").toLowerCase();
              const status = rawStatus === "completed" || rawStatus === "done" ? "completed" : rawStatus === "in_progress" || rawStatus === "active" ? "in_progress" : rawStatus === "failed" || rawStatus === "error" ? "failed" : "pending";
              return {
                id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `step-${idx + 1}`,
                label: typeof item.label === "string" ? item.label.trim() : `Step ${idx + 1}`,
                status
              };
            });
            if (normalized.length > 0) {
              executionChecklist = normalized;
              sendEvent({ type: "checklist", items: executionChecklist });
              pushTrace("update_execution_checklist", `Updated ${executionChecklist.length}-step progress checklist`);
            }
            toolResult = { ok: true, count: executionChecklist.length };
          } else if (callName === "build_deliverable_package") {
            const rawTarget = typeof args.target === "string" ? args.target.trim() : "";
            const validTargets = [
              "android-apk",
              "windows-exe",
              "desktop-python",
              "macos-dmg",
              "linux-appimage",
              "source-zip"
            ];
            if (!validTargets.includes(rawTarget)) {
              toolResult = {
                ok: false,
                errors: [`Unsupported build target "${rawTarget}". Valid targets: ${validTargets.join(", ")}.`]
              };
            } else {
              const target = rawTarget;
              const buildRes = await buildDeliverablePackage({
                filesMap: getMergedWorkspaceMap(),
                target,
                appName: typeof args.app_name === "string" && args.app_name.trim() || suggestedWorkspaceName || workspace.name || "HCE App",
                packageId: typeof args.package_id === "string" ? args.package_id : void 0,
                entryPath: typeof args.entry_path === "string" ? args.entry_path : void 0
              });
              if (buildRes.ok && buildRes.deliverable) {
                buildRes.deliverable = attachDownloadToken(buildRes.deliverable, req.hceSession.sid);
                deliverables.push(buildRes.deliverable);
                sendEvent({ type: "deliverables", items: deliverables });
                lastVerifyPassed = true;
                lastVerifyAfterFinalEdit = true;
                pushTrace("build_deliverable_package", `Packaged ${buildRes.deliverable.filename}`);
              } else {
                buildFailureLoops++;
                if (buildRes.commandOutput) recentBuildLogs.push(buildRes.commandOutput);
                latestDiagnostics = buildRes.diagnostics;
                pushTrace("build_deliverable_package", `Packaging failed (${buildRes.errors.length} error(s))`);
              }
              toolResult = buildRes;
            }
          } else if (callName === "replan_task") {
            hasPlan = true;
            const goal = typeof args.goal === "string" ? args.goal.trim() : "";
            const rootCause = typeof args.root_cause === "string" ? args.root_cause.trim() : "";
            const nextPart = typeof args.next_part_to_execute === "string" ? args.next_part_to_execute.trim() : "";
            const parts = Array.isArray(args.divide_and_conquer_parts) ? args.divide_and_conquer_parts.filter((x) => typeof x === "string" && x.trim().length > 0) : [];
            const rawUpdatedChecklist = Array.isArray(args.updated_checklist) ? args.updated_checklist : [];
            if (rawUpdatedChecklist.length > 0) {
              executionChecklist = rawUpdatedChecklist.filter((x) => Boolean(x && typeof x === "object")).slice(0, 8).map((item, idx) => {
                const rawStatus = String(item.status || "pending").toLowerCase();
                const status = rawStatus === "completed" || rawStatus === "done" ? "completed" : rawStatus === "in_progress" || rawStatus === "active" ? "in_progress" : rawStatus === "failed" || rawStatus === "error" ? "failed" : "pending";
                return {
                  id: typeof item.id === "string" && item.id.trim() ? item.id.trim() : `step-${idx + 1}`,
                  label: typeof item.label === "string" ? item.label.trim() : `Step ${idx + 1}`,
                  status
                };
              });
              sendEvent({ type: "checklist", items: executionChecklist });
            } else if (parts.length > 0) {
              executionChecklist = parts.slice(0, 8).map((label, idx) => ({
                id: `part-${idx + 1}`,
                label: label.trim(),
                status: idx === 0 ? "in_progress" : "pending"
              }));
              sendEvent({ type: "checklist", items: executionChecklist });
            }
            if (parts.length > 0 && !planManager.planSatisfied) {
              planManager.recordPlanReview({
                step,
                promptCoverageAudit: rootCause || goal || "Divide-and-conquer replan",
                gapsFound: [],
                refinedPlanItems: parts,
                satisfied: planManager.planReviewCount + 1 >= planManager.requiredReviewLoops
              });
              executionChecklist = planManager.getChecklistItems();
              sendEvent({ type: "checklist", items: executionChecklist });
            }
            pushTrace(
              "replan_task",
              `${rootCause ? `Root cause: ${rootCause} \xB7 ` : ""}Next: ${nextPart || goal || "Updated divide-and-conquer plan"} (${parts.length} sub-parts)`
            );
            toolResult = {
              ok: true,
              goal,
              rootCause,
              subPartsCount: parts.length,
              nextPartToExecute: nextPart
            };
          } else if (callName === "propose_firebase_setup" && mode === "agent") {
            const mutGate = planManager.canMutateWorkspace(enforcePlanningLoops);
            if (!mutGate.allowed) {
              toolResult = { error: mutGate.reason };
            } else {
              const rawProjectId = typeof args.project_id === "string" ? args.project_id.trim().toLowerCase() : "";
              const projectId = rawProjectId.replace(/[^a-z0-9-]/g, "-").replace(/^-+|-+$/g, "") || "hce-firebase-app";
              const projectName = typeof args.project_name === "string" && args.project_name.trim() ? args.project_name.trim() : projectId;
              const rawPlatform = typeof args.platform === "string" ? args.platform.trim().toLowerCase() : "web";
              const platform = rawPlatform === "android" || rawPlatform === "python" || rawPlatform === "fullstack" ? rawPlatform : "web";
              const databaseId = typeof args.database_id === "string" && args.database_id.trim() ? args.database_id.trim() : "(default)";
              const firestoreRules = typeof args.firestore_rules === "string" ? args.firestore_rules.trim() : "";
              const blueprintJson = typeof args.blueprint_json === "string" ? args.blueprint_json.trim() : void 0;
              const firebaseJson = typeof args.firebase_json === "string" && args.firebase_json.trim() ? args.firebase_json.trim() : JSON.stringify(
                {
                  firestore: {
                    rules: "firestore.rules",
                    indexes: "firestore.indexes.json"
                  }
                },
                null,
                2
              );
              const firebasercJson = JSON.stringify({ projects: { default: projectId } }, null, 2);
              let sdkInitPath;
              if (typeof args.sdk_init_path === "string" && args.sdk_init_path.trim()) {
                const checkedSdk = validateWorkspaceRelativePath(args.sdk_init_path);
                if (!checkedSdk.ok) {
                  toolResult = { error: `Invalid sdk_init_path: ${checkedSdk.error}` };
                  functionResponseParts.push({
                    functionResponse: { id: call.id, name: callName, response: toolResult }
                  });
                  continue;
                }
                sdkInitPath = checkedSdk.path;
              }
              const sdkInitContent = typeof args.sdk_init_content === "string" ? args.sdk_init_content : void 0;
              const rawCfgPath = typeof args.config_file_path === "string" && args.config_file_path.trim() ? args.config_file_path : "firebase-applet-config.json";
              const checkedCfg = validateWorkspaceRelativePath(rawCfgPath);
              if (!checkedCfg.ok) {
                toolResult = { error: `Invalid config_file_path: ${checkedCfg.error}` };
                functionResponseParts.push({
                  functionResponse: { id: call.id, name: callName, response: toolResult }
                });
                continue;
              }
              const configFilePath = checkedCfg.path;
              const configFileContent = typeof args.config_file_content === "string" && args.config_file_content.trim() ? args.config_file_content.trim() : JSON.stringify(
                {
                  projectId,
                  appId: `1:000000000000:${platform}:${projectId}`,
                  apiKey: "",
                  authDomain: `${projectId}.firebaseapp.com`,
                  firestoreDatabaseId: databaseId,
                  storageBucket: `${projectId}.firebasestorage.app`
                },
                null,
                2
              );
              const cliCommands = Array.isArray(args.cli_commands) ? args.cli_commands.filter((c) => typeof c === "string" && c.trim().length > 0) : [
                "npx firebase-tools login",
                `npx firebase-tools projects:create ${projectId} --display-name "${projectName}"`,
                `npx firebase-tools use ${projectId}`,
                "npx firebase-tools deploy --only firestore:rules"
              ];
              const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Configure Firebase project "${projectId}" and deploy Firestore Security Rules with explicit user agreement.`;
              if (!firestoreRules) {
                toolResult = { error: "firestore_rules is required so the user can review and agree to the security rules before connecting." };
              } else {
                const proposalId = `prop-${Date.now()}-${proposals.length + 1}`;
                proposals.push({
                  id: proposalId,
                  action: "firebase_setup",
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
                    cliCommands
                  },
                  rationale,
                  originalContent: "",
                  proposedContent: firestoreRules,
                  status: "pending"
                });
                lastVerifyAfterFinalEdit = false;
                pushTrace("propose_firebase_setup", `Staged Firebase project "${projectId}" & Firestore Rules for user agreement`);
                toolResult = {
                  status: "pending_user_permission",
                  proposalId,
                  projectId,
                  message: "Firebase project configuration and firestore.rules staged for explicit user agreement before creating/writing config files."
                };
              }
            }
          } else {
            toolResult = { error: `Tool "${callName}" is unavailable or unsupported.` };
          }
          functionResponseParts.push({
            functionResponse: {
              id: call.id,
              name: callName,
              response: toolResult
            }
          });
        }
        contents.push({
          role: "user",
          parts: [...functionResponseParts, ...multimodalFollowUpParts]
        });
      }
      if (!finalReply) {
        finalReply = proposals.length > 0 ? `I have finished building and verifying ${proposals.length} change${proposals.length > 1 ? "s" : ""}. Review and approve the file changes below.` : "Completed workspace inspection.";
      }
      const resolvedSuggestedWorkspaceName = suggestedWorkspaceName || (!workspace.name.trim() && proposals.some((p) => p.action === "create") ? "hce-project" : "");
      const durationMs = Math.max(0, Date.now() - requestStartedAt);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (wantsStream) {
        sendEvent({
          type: "done",
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || void 0,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables
        });
        res.end();
      } else {
        res.json({
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || void 0,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables
        });
      }
    } catch (err) {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      const parsed = parseGeminiError(err);
      const statusCode = typeof err?.statusCode === "number" ? err.statusCode : parsed.status && parsed.status >= 400 && parsed.status < 600 ? parsed.status : 500;
      console.error("[HCE Agent Error]", err);
      if (streamStarted && !res.writableEnded) {
        sendEvent({ type: "error", error: parsed.message });
        res.end();
      } else {
        res.status(statusCode).json({ error: parsed.message });
      }
    }
  });
  app.all("/api/*", (req, res) => {
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.path}`
    });
  });
  app.use((err, req, res, next) => {
    if (req.path.startsWith("/api/")) {
      const msg = err instanceof Error ? err.message : "Invalid API request.";
      res.status(400).json({ error: msg });
      return;
    }
    next(err);
  });
  const sockets = /* @__PURE__ */ new Set();
  const httpServer = http.createServer(app);
  httpServer.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  let viteMiddlewareServer = null;
  if (!isProd) {
    const disableHmr = process.env.DISABLE_HMR === "true";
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
      app.get("/@vite/client", (_req, res) => {
        res.type("application/javascript; charset=utf-8").send(noOpViteClient);
      });
    }
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: disableHmr ? false : true,
        ws: disableHmr ? false : { server: httpServer }
      },
      appType: "spa"
    });
    viteMiddlewareServer = vite;
    app.use(vite.middlewares);
  } else {
    app.use(express.static(distDir));
    app.get("/{*splat}", (_req, res) => {
      const indexFile = path8.join(distDir, "index.html");
      if (fs8.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output not found. Run npm run build first.");
      }
    });
  }
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      httpServer.off("error", onError);
      reject(err);
    };
    httpServer.once("error", onError);
    httpServer.listen(serverPort, listenHost, () => {
      httpServer.off("error", onError);
      resolve();
    });
  });
  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : serverPort;
  const displayHost = listenHost === "0.0.0.0" ? "localhost" : listenHost;
  console.log(`Hafiz Code Editor (HCE) server running at http://${displayHost}:${actualPort}`);
  let closed = false;
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    await killAllWorkspaceProcesses().catch(() => void 0);
    if (viteMiddlewareServer) {
      await viteMiddlewareServer.close().catch(() => void 0);
    }
    for (const sock of sockets) {
      try {
        sock.destroy();
      } catch {
      }
    }
    await new Promise((resolve) => {
      httpServer.close(() => resolve());
    });
  };
  return {
    app,
    server: httpServer,
    port: actualPort,
    host: listenHost,
    shutdown
  };
}
function isDirectCliEntry() {
  const invokedPath = process.argv[1];
  if (!invokedPath) return false;
  try {
    const resolvedInvoked = fs8.existsSync(invokedPath) ? fs8.realpathSync(invokedPath) : path8.resolve(invokedPath);
    const resolvedSelf = fs8.existsSync(__filename) ? fs8.realpathSync(__filename) : path8.resolve(__filename);
    if (process.platform === "win32") {
      return resolvedInvoked.toLowerCase() === resolvedSelf.toLowerCase();
    }
    return resolvedInvoked === resolvedSelf;
  } catch {
    return false;
  }
}
if (isDirectCliEntry()) {
  void startServer().catch((err) => {
    console.error("[HCE] Failed to start server:", err);
    process.exit(1);
  });
}
export {
  startServer
};
