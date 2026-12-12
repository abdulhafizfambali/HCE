// server.ts
import crypto7 from "node:crypto";
import express from "express";
import fs10 from "node:fs";
import http2 from "node:http";
import os9 from "node:os";
import path12 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
import { GoogleGenAI } from "@google/genai";
import { WebSocketServer } from "ws";

// server/envConfig.ts
import dotenv from "dotenv";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
var AI_PROVIDER_DEFINITIONS = [
  {
    id: "gemini",
    name: "Google Gemini",
    description: "Powers the HCE AI Agent, inline completions, and live preview AI gateway.",
    fields: [
      {
        envVar: "GEMINI_API_KEY",
        fieldKey: "apiKey",
        label: "Gemini API Key",
        secret: true
      }
    ]
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    description: "Requires both your Cloudflare Account ID and Workers AI API Token.",
    fields: [
      {
        envVar: "CLOUDFLARE_ACCOUNT_ID",
        fieldKey: "accountId",
        label: "Cloudflare Account ID",
        secret: true
      },
      {
        envVar: "CLOUDFLARE_API_TOKEN",
        fieldKey: "apiToken",
        label: "Cloudflare API Token",
        secret: true
      }
    ]
  },
  {
    id: "groq",
    name: "Groq",
    description: "Ultra-low-latency inference powered by GroqCloud API credentials.",
    fields: [
      {
        envVar: "GROQ_API_KEY",
        fieldKey: "apiKey",
        label: "Groq API Key",
        secret: true
      }
    ]
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    description: "Unified multi-model routing gateway configured on the backend server.",
    fields: [
      {
        envVar: "OPENROUTER_API_KEY",
        fieldKey: "apiKey",
        label: "OpenRouter API Key",
        secret: true
      }
    ]
  }
];
var AI_CREDENTIAL_ENV_VARS = [
  "GEMINI_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY"
];
var AI_CREDENTIAL_ENV_SET = new Set(AI_CREDENTIAL_ENV_VARS);
var PLACEHOLDER_KEYS = /* @__PURE__ */ new Set([
  "MY_GEMINI_API_KEY",
  "YOUR_GEMINI_API_KEY",
  "YOUR_API_KEY",
  "GEMINI_API_KEY",
  "MY_CLOUDFLARE_API_TOKEN",
  "YOUR_CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_API_TOKEN",
  "MY_CLOUDFLARE_ACCOUNT_ID",
  "YOUR_CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_ACCOUNT_ID",
  "MY_GROQ_API_KEY",
  "YOUR_GROQ_API_KEY",
  "GROQ_API_KEY",
  "MY_OPENROUTER_API_KEY",
  "YOUR_OPENROUTER_API_KEY",
  "OPENROUTER_API_KEY",
  "REPLACE_WITH_YOUR_KEY",
  "REPLACE_ME",
  "YOUR_TOKEN_HERE",
  "CHANGEME"
]);
function isAiProviderId(value) {
  return value === "gemini" || value === "cloudflare" || value === "groq" || value === "openrouter";
}
function getAiProviderDefinition(providerId) {
  const def = AI_PROVIDER_DEFINITIONS.find((p) => p.id === providerId);
  if (!def) {
    throw new Error(`Unknown AI provider: ${String(providerId)}`);
  }
  return def;
}
function isPlaceholderOrEmptyApiKey(value) {
  if (typeof value !== "string") return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLACEHOLDER_KEYS.has(trimmed.toUpperCase())) return true;
  if (/^<[^>]+>$/.test(trimmed)) return true;
  if (/^(?:your|my|example|sample|placeholder)[_-]/i.test(trimmed)) return true;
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
        const isCredentialKey = AI_CREDENTIAL_ENV_SET.has(k);
        const currentIsEmptyOrPlaceholder = isCredentialKey ? isPlaceholderOrEmptyApiKey(current) : current === void 0 || current === "";
        const incomingIsValid = isCredentialKey ? !isPlaceholderOrEmptyApiKey(v) : v !== "";
        if (currentIsEmptyOrPlaceholder && incomingIsValid) {
          process.env[k] = v;
          dotenvKeys.add(k);
        }
      }
    } catch {
    }
  }
  const geminiStatus = getGeminiConfigStatus(options);
  const allStatuses = getAllAiProviderConfigStatus(options);
  const configuredProviders = Object.keys(allStatuses.providers).filter(
    (id) => allStatuses.providers[id].configured
  );
  return {
    loadedFiles,
    primaryEnvPath: primaryWritablePath,
    geminiConfigured: geminiStatus.configured,
    geminiSource: geminiStatus.source,
    configuredProviders
  };
}
function getFieldSource(envVar) {
  const configured = !isPlaceholderOrEmptyApiKey(process.env[envVar]);
  if (!configured) {
    return { configured: false, source: "none" };
  }
  return {
    configured: true,
    source: getEnvSourceMap().has(envVar) ? "dotenv" : "environment"
  };
}
function getPersistenceEnvironmentInfo(options = {}) {
  const { primaryWritablePath } = resolveHceEnvPaths(options);
  const resolvedPrimary = path.resolve(primaryWritablePath);
  const resolvedTmp = path.resolve(os.tmpdir());
  const isInsideTmp = resolvedPrimary === resolvedTmp || resolvedPrimary.startsWith(resolvedTmp + path.sep);
  const isCloudRunContainer = Boolean(
    process.env.K_SERVICE || process.env.CLOUD_RUN_JOB || process.env.K_REVISION
  );
  const hasDesktopUserData = Boolean(options.userDataDir && options.userDataDir.trim());
  let writable = true;
  try {
    const dir = path.dirname(resolvedPrimary);
    fs.mkdirSync(dir, { recursive: true });
    fs.accessSync(dir, fs.constants.W_OK);
    if (fs.existsSync(resolvedPrimary)) {
      fs.accessSync(resolvedPrimary, fs.constants.W_OK);
    }
  } catch {
    writable = false;
  }
  if (!writable) {
    return {
      persistenceMode: "read-only",
      persistentAcrossRestarts: false,
      envPath: resolvedPrimary,
      summary: "Read-only filesystem detected; runtime changes cannot be written to .env.",
      warning: "Configure AI provider credentials as environment variables or secrets in your hosting platform so they remain available across restarts."
    };
  }
  if (hasDesktopUserData && !isInsideTmp) {
    return {
      persistenceMode: "desktop-userdata",
      persistentAcrossRestarts: true,
      envPath: resolvedPrimary,
      summary: "Credentials are stored server-side in your persistent desktop user-data .env file (0600 permissions) and survive refreshes and restarts."
    };
  }
  if (isCloudRunContainer || isInsideTmp) {
    return {
      persistenceMode: "ephemeral-container",
      persistentAcrossRestarts: false,
      envPath: resolvedPrimary,
      summary: "Running in a cloud/container runtime: saved .env credentials persist across page refreshes on this running instance, but container redeploys or instance recycles reset local container files.",
      warning: "For permanent persistence across cloud container restarts or redeploys, configure GEMINI_API_KEY, CLOUDFLARE_ACCOUNT_ID, CLOUDFLARE_API_TOKEN, GROQ_API_KEY, and OPENROUTER_API_KEY in your deployment environment secrets (or run HCE locally/desktop)."
    };
  }
  return {
    persistenceMode: "local-dotenv",
    persistentAcrossRestarts: true,
    envPath: resolvedPrimary,
    summary: "Credentials are stored server-side in your local .env file (0600 permissions, git-ignored) and persist across refreshes, reopens, and backend restarts."
  };
}
function getGeminiConfigStatus(options = {}) {
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;
  const fieldState = getFieldSource("GEMINI_API_KEY");
  return {
    configured: fieldState.configured,
    envVar: "GEMINI_API_KEY",
    source: fieldState.source,
    envPath: existingEnvPath
  };
}
function getAiProviderConfigStatus(providerId, options = {}) {
  const def = getAiProviderDefinition(providerId);
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const existingEnvPath = candidates.find((p) => fs.existsSync(p)) ?? primaryWritablePath;
  const fields = def.fields.map((field) => {
    const st = getFieldSource(field.envVar);
    return {
      envVar: field.envVar,
      fieldKey: field.fieldKey,
      label: field.label,
      configured: st.configured,
      source: st.source
    };
  });
  const configuredCount = fields.filter((f) => f.configured).length;
  const configured = configuredCount === fields.length;
  const partiallyConfigured = configuredCount > 0 && configuredCount < fields.length;
  const activeSources = new Set(fields.filter((f) => f.configured).map((f) => f.source));
  let source = "none";
  if (activeSources.size === 1) {
    source = Array.from(activeSources)[0];
  } else if (activeSources.size > 1) {
    source = "mixed";
  }
  return {
    providerId: def.id,
    name: def.name,
    description: def.description,
    configured,
    partiallyConfigured,
    source,
    envPath: existingEnvPath,
    fields
  };
}
function getAllAiProviderConfigStatus(options = {}) {
  return {
    providers: {
      gemini: getAiProviderConfigStatus("gemini", options),
      cloudflare: getAiProviderConfigStatus("cloudflare", options),
      groq: getAiProviderConfigStatus("groq", options),
      openrouter: getAiProviderConfigStatus("openrouter", options)
    },
    persistence: getPersistenceEnvironmentInfo(options)
  };
}
function validateCredentialValue(envVar, rawValue) {
  const friendlyLabel = envVar === "CLOUDFLARE_ACCOUNT_ID" ? "Cloudflare Account ID" : envVar === "CLOUDFLARE_API_TOKEN" ? "Cloudflare API Token" : envVar === "GROQ_API_KEY" ? "Groq API key" : envVar === "OPENROUTER_API_KEY" ? "OpenRouter API key" : "API key";
  if (typeof rawValue !== "string") {
    return { ok: false, error: `${friendlyLabel} must be a string.` };
  }
  const trimmed = rawValue.trim();
  if (!trimmed) {
    return { ok: false, error: `${friendlyLabel} cannot be empty.` };
  }
  if (isPlaceholderOrEmptyApiKey(trimmed)) {
    return {
      ok: false,
      error: `Please enter a real ${friendlyLabel} rather than a placeholder value.`
    };
  }
  if (/[\s\0\r\n"'`\\]/.test(trimmed)) {
    return {
      ok: false,
      error: `${friendlyLabel} contains invalid whitespace, quotes, or control characters.`
    };
  }
  if (envVar === "CLOUDFLARE_ACCOUNT_ID") {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(trimmed)) {
      return {
        ok: false,
        error: "Cloudflare Account ID must be 16\u2013128 alphanumeric, hyphen, or underscore characters."
      };
    }
    return { ok: true, value: trimmed };
  }
  if (trimmed.length < 16 || trimmed.length > 256) {
    return {
      ok: false,
      error: `${friendlyLabel} length looks invalid (expected 16\u2013256 characters).`
    };
  }
  return { ok: true, value: trimmed };
}
function validateSubmittedGeminiApiKey(rawKey) {
  const res = validateCredentialValue("GEMINI_API_KEY", rawKey);
  if (!res.ok) return res;
  return { ok: true, key: res.value };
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
function writeEnvEntriesToPrimaryFile(updates, options = {}) {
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
  let updatedText = currentText;
  for (const item of updates) {
    updatedText = upsertEnvVarText(updatedText, item.envVar, item.value);
  }
  fs.writeFileSync(primaryWritablePath, updatedText, { encoding: "utf8", mode: 384 });
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(primaryWritablePath, 384);
    } catch {
    }
  }
  const dotenvKeys = getEnvSourceMap();
  for (const item of updates) {
    process.env[item.envVar] = item.value;
    dotenvKeys.add(item.envVar);
  }
}
function saveAiProviderCredentials(providerId, payload, options = {}) {
  const def = getAiProviderDefinition(providerId);
  const updates = [];
  for (const field of def.fields) {
    const rawCandidate = payload[field.envVar] !== void 0 ? payload[field.envVar] : payload[field.fieldKey];
    if (rawCandidate === void 0 || rawCandidate === null) {
      continue;
    }
    if (typeof rawCandidate === "string" && rawCandidate.trim() === "") {
      continue;
    }
    const checked = validateCredentialValue(field.envVar, rawCandidate);
    if (!checked.ok) {
      throw new Error(checked.error);
    }
    updates.push({ envVar: field.envVar, value: checked.value });
  }
  if (updates.length === 0) {
    throw new Error(
      `Enter a valid ${def.fields.map((f) => f.label).join(" or ")} to save. Existing saved values are preserved when left blank.`
    );
  }
  writeEnvEntriesToPrimaryFile(updates, options);
  return getAiProviderConfigStatus(providerId, options);
}
function clearAiProviderCredentials(providerId, options = {}) {
  const def = getAiProviderDefinition(providerId);
  const { candidates, primaryWritablePath } = resolveHceEnvPaths(options);
  const targets = /* @__PURE__ */ new Set([primaryWritablePath, ...candidates]);
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      let nextText = fs.readFileSync(target, "utf8");
      for (const field of def.fields) {
        nextText = upsertEnvVarText(nextText, field.envVar, null);
      }
      fs.writeFileSync(target, nextText, { encoding: "utf8", mode: 384 });
    } catch {
    }
  }
  const dotenvKeys = getEnvSourceMap();
  for (const field of def.fields) {
    delete process.env[field.envVar];
    dotenvKeys.delete(field.envVar);
  }
  return getAiProviderConfigStatus(providerId, options);
}
function saveGeminiApiKeyToEnv(rawKey, options = {}) {
  const checked = validateSubmittedGeminiApiKey(rawKey);
  if (!checked.ok) {
    throw new Error(checked.error);
  }
  writeEnvEntriesToPrimaryFile([{ envVar: "GEMINI_API_KEY", value: checked.key }], options);
  return getGeminiConfigStatus(options);
}
function clearGeminiApiKeyFromEnv(options = {}) {
  clearAiProviderCredentials("gemini", options);
  return getGeminiConfigStatus(options);
}
function redactProviderSecrets(text) {
  if (!text) return "";
  let sanitized = text;
  for (const envVar of AI_CREDENTIAL_ENV_VARS) {
    const val = process.env[envVar]?.trim();
    if (val && val.length >= 6) {
      sanitized = sanitized.split(val).join(`[REDACTED:${envVar}]`);
    }
  }
  return sanitized;
}

// server/aiProviderTester.ts
var STATUS_LABELS = {
  connected: "Connected",
  authentication_failed: "Authentication failed",
  invalid_configuration: "Invalid configuration",
  provider_unavailable: "Provider unavailable",
  rate_limited: "Rate limited"
};
function makeTestResult(providerId, status, message, httpStatus) {
  return {
    providerId,
    status,
    statusLabel: STATUS_LABELS[status],
    ok: status === "connected",
    message: redactProviderSecrets(message),
    ...httpStatus !== void 0 ? { httpStatus } : {},
    checkedAt: Date.now()
  };
}
async function readUpstreamSummary(res) {
  try {
    const raw = await res.text();
    if (!raw) return "";
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return redactProviderSecrets(parsed.error.trim()).slice(0, 200);
      }
      if (parsed?.error && typeof parsed.error === "object" && typeof parsed.error.message === "string" && parsed.error.message.trim()) {
        return redactProviderSecrets(parsed.error.message.trim()).slice(0, 200);
      }
      if (Array.isArray(parsed?.errors) && parsed.errors[0]?.message) {
        return redactProviderSecrets(String(parsed.errors[0].message)).slice(0, 200);
      }
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return redactProviderSecrets(parsed.message.trim()).slice(0, 200);
      }
    } catch {
    }
    return redactProviderSecrets(raw.replace(/\s+/g, " ").trim()).slice(0, 200);
  } catch {
    return "";
  }
}
function classifyFetchError(providerId, err) {
  const rawMsg = err instanceof Error ? err.message : String(err || "Network error");
  const safeMsg = redactProviderSecrets(rawMsg);
  if (/abort|timeout/i.test(safeMsg)) {
    return makeTestResult(
      providerId,
      "provider_unavailable",
      "Connection timed out while contacting provider API."
    );
  }
  return makeTestResult(
    providerId,
    "provider_unavailable",
    `Unable to reach provider endpoint: ${safeMsg}`
  );
}
async function testAiProviderConnection(providerId, options = {}) {
  const fetchImpl = options.fetchFn ?? fetch;
  const timeoutMs = options.timeoutMs ?? 1e4;
  if (providerId === "gemini") {
    const rawKey2 = process.env.GEMINI_API_KEY;
    if (isPlaceholderOrEmptyApiKey(rawKey2)) {
      return makeTestResult(
        "gemini",
        "invalid_configuration",
        "GEMINI_API_KEY is missing or still set to a placeholder value."
      );
    }
    const keyCheck2 = validateCredentialValue("GEMINI_API_KEY", rawKey2);
    if (!keyCheck2.ok) {
      return makeTestResult("gemini", "invalid_configuration", keyCheck2.error);
    }
    try {
      const res = await fetchImpl(
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
        {
          method: "GET",
          headers: {
            Accept: "application/json",
            "x-goog-api-key": keyCheck2.value
          },
          signal: AbortSignal.timeout(timeoutMs)
        }
      );
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (Array.isArray(body?.models)) {
          return makeTestResult(
            "gemini",
            "connected",
            "Authenticated with Google Gemini API successfully.",
            res.status
          );
        }
        return makeTestResult(
          "gemini",
          "provider_unavailable",
          "Gemini API returned an unexpected response format.",
          res.status
        );
      }
      const detail = await readUpstreamSummary(res);
      if (res.status === 401 || res.status === 403 || res.status === 400 && /api.?key|invalid|unauthorized/i.test(detail)) {
        return makeTestResult(
          "gemini",
          "authentication_failed",
          detail ? `Gemini authentication failed: ${detail}` : "Gemini API key was rejected.",
          res.status
        );
      }
      if (res.status === 429) {
        return makeTestResult(
          "gemini",
          "rate_limited",
          detail ? `Gemini rate limit reached: ${detail}` : "Gemini API quota or rate limit exceeded.",
          res.status
        );
      }
      if (res.status === 400 || res.status === 404) {
        return makeTestResult(
          "gemini",
          "invalid_configuration",
          detail || `Invalid Gemini request configuration (HTTP ${res.status}).`,
          res.status
        );
      }
      return makeTestResult(
        "gemini",
        "provider_unavailable",
        detail || `Gemini API returned HTTP ${res.status}.`,
        res.status
      );
    } catch (err) {
      return classifyFetchError("gemini", err);
    }
  }
  if (providerId === "cloudflare") {
    const rawAccountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    const rawToken = process.env.CLOUDFLARE_API_TOKEN;
    if (isPlaceholderOrEmptyApiKey(rawAccountId) || isPlaceholderOrEmptyApiKey(rawToken)) {
      return makeTestResult(
        "cloudflare",
        "invalid_configuration",
        "Both CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required."
      );
    }
    const acctCheck = validateCredentialValue("CLOUDFLARE_ACCOUNT_ID", rawAccountId);
    if (!acctCheck.ok) {
      return makeTestResult("cloudflare", "invalid_configuration", acctCheck.error);
    }
    const tokenCheck = validateCredentialValue("CLOUDFLARE_API_TOKEN", rawToken);
    if (!tokenCheck.ok) {
      return makeTestResult("cloudflare", "invalid_configuration", tokenCheck.error);
    }
    try {
      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(acctCheck.value)}/ai/models/search?per_page=1`;
      const res = await fetchImpl(endpoint, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${tokenCheck.value}`
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      const body = await res.json().catch(() => null);
      if (res.ok && body?.success === true) {
        return makeTestResult(
          "cloudflare",
          "connected",
          "Authenticated with Cloudflare Workers AI successfully.",
          res.status
        );
      }
      const cfMessage = redactProviderSecrets(
        body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || ""
      ).slice(0, 200);
      if (res.status === 401 || res.status === 403) {
        return makeTestResult(
          "cloudflare",
          "authentication_failed",
          cfMessage ? `Cloudflare authentication failed: ${cfMessage}` : "Cloudflare API token was rejected.",
          res.status
        );
      }
      if (res.status === 429) {
        return makeTestResult(
          "cloudflare",
          "rate_limited",
          cfMessage || "Cloudflare API rate limit exceeded.",
          res.status
        );
      }
      if (res.status === 400 || res.status === 404) {
        const isAuthErr = /token|auth|unauthorized|permission/i.test(cfMessage);
        return makeTestResult(
          "cloudflare",
          isAuthErr ? "authentication_failed" : "invalid_configuration",
          cfMessage || `Invalid Cloudflare Account ID or configuration (HTTP ${res.status}).`,
          res.status
        );
      }
      return makeTestResult(
        "cloudflare",
        "provider_unavailable",
        cfMessage || `Cloudflare Workers AI returned HTTP ${res.status}.`,
        res.status
      );
    } catch (err) {
      return classifyFetchError("cloudflare", err);
    }
  }
  if (providerId === "groq") {
    const rawKey2 = process.env.GROQ_API_KEY;
    if (isPlaceholderOrEmptyApiKey(rawKey2)) {
      return makeTestResult(
        "groq",
        "invalid_configuration",
        "GROQ_API_KEY is missing or still set to a placeholder value."
      );
    }
    const keyCheck2 = validateCredentialValue("GROQ_API_KEY", rawKey2);
    if (!keyCheck2.ok) {
      return makeTestResult("groq", "invalid_configuration", keyCheck2.error);
    }
    try {
      const res = await fetchImpl("https://api.groq.com/openai/v1/models", {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${keyCheck2.value}`
        },
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        if (Array.isArray(body?.data)) {
          return makeTestResult(
            "groq",
            "connected",
            "Authenticated with Groq API successfully.",
            res.status
          );
        }
        return makeTestResult(
          "groq",
          "provider_unavailable",
          "Groq API returned an unexpected response payload.",
          res.status
        );
      }
      const detail = await readUpstreamSummary(res);
      if (res.status === 401 || res.status === 403) {
        return makeTestResult(
          "groq",
          "authentication_failed",
          detail ? `Groq authentication failed: ${detail}` : "Groq API key was rejected.",
          res.status
        );
      }
      if (res.status === 429) {
        return makeTestResult(
          "groq",
          "rate_limited",
          detail || "Groq API rate limit exceeded.",
          res.status
        );
      }
      if (res.status === 400 || res.status === 404) {
        return makeTestResult(
          "groq",
          "invalid_configuration",
          detail || `Invalid Groq configuration (HTTP ${res.status}).`,
          res.status
        );
      }
      return makeTestResult(
        "groq",
        "provider_unavailable",
        detail || `Groq API returned HTTP ${res.status}.`,
        res.status
      );
    } catch (err) {
      return classifyFetchError("groq", err);
    }
  }
  const rawKey = process.env.OPENROUTER_API_KEY;
  if (isPlaceholderOrEmptyApiKey(rawKey)) {
    return makeTestResult(
      "openrouter",
      "invalid_configuration",
      "OPENROUTER_API_KEY is missing or still set to a placeholder value."
    );
  }
  const keyCheck = validateCredentialValue("OPENROUTER_API_KEY", rawKey);
  if (!keyCheck.ok) {
    return makeTestResult("openrouter", "invalid_configuration", keyCheck.error);
  }
  try {
    const res = await fetchImpl("https://openrouter.ai/api/v1/auth/key", {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${keyCheck.value}`
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (res.ok) {
      const body = await res.json().catch(() => ({}));
      if (body && typeof body.data === "object" && body.data !== null) {
        return makeTestResult(
          "openrouter",
          "connected",
          "Authenticated with OpenRouter API successfully.",
          res.status
        );
      }
      return makeTestResult(
        "openrouter",
        "provider_unavailable",
        "OpenRouter returned an unexpected auth payload.",
        res.status
      );
    }
    const detail = await readUpstreamSummary(res);
    if (res.status === 401 || res.status === 403) {
      return makeTestResult(
        "openrouter",
        "authentication_failed",
        detail ? `OpenRouter authentication failed: ${detail}` : "OpenRouter API key was rejected.",
        res.status
      );
    }
    if (res.status === 429) {
      return makeTestResult(
        "openrouter",
        "rate_limited",
        detail || "OpenRouter API rate limit exceeded.",
        res.status
      );
    }
    if (res.status === 400 || res.status === 404) {
      return makeTestResult(
        "openrouter",
        "invalid_configuration",
        detail || `Invalid OpenRouter configuration (HTTP ${res.status}).`,
        res.status
      );
    }
    return makeTestResult(
      "openrouter",
      "provider_unavailable",
      detail || `OpenRouter API returned HTTP ${res.status}.`,
      res.status
    );
  } catch (err) {
    return classifyFetchError("openrouter", err);
  }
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
  "replacement_content",
  "code_to_insert",
  "replacement_code",
  "old_text",
  "new_text",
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
      2e3,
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
      1e3,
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
  if (!part.thought && typeof part.text === "string" && part.text.length > 1500) {
    return {
      ...part,
      text: summarizeText(part.text, 1500)
    };
  }
  return part;
}
function compactAgentConversationContents(contents, keepRecentTurns = 6) {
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
      let currentMaxOutputTokens = 65536;
      const buildConfig = (includeThinking) => {
        const cfg = {
          systemInstruction,
          tools,
          maxOutputTokens: currentMaxOutputTokens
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
            if (currentMaxOutputTokens > 8192 && parsedCompatErr.status === 400 && (msgLower.includes("max_output_tokens") || msgLower.includes("maxoutputtokens"))) {
              currentMaxOutputTokens = 8192;
              continue;
            }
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
import os2 from "node:os";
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
var SENSITIVE_ENV_EXACT_KEYS = /* @__PURE__ */ new Set([
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENAI_API_KEY",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDFLARE_ACCOUNT_ID",
  "GROQ_API_KEY",
  "OPENROUTER_API_KEY",
  "HCE_SESSION_SECRET",
  "HCE_ACCESS_CODE",
  "GITHUB_CLIENT_SECRET",
  "GITHUB_OAUTH_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "OAUTH_CLIENT_SECRET",
  "NETLIFY_AUTH_TOKEN",
  "VERCEL_TOKEN",
  "RENDER_API_KEY",
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY"
]);
function isSensitiveEnvKey(key) {
  const upper = key.trim().toUpperCase();
  if (SENSITIVE_ENV_EXACT_KEYS.has(upper)) return true;
  if (upper.startsWith("HCE_") && (upper.includes("SECRET") || upper.includes("TOKEN") || upper.includes("KEY") || upper.includes("CODE"))) {
    return true;
  }
  return false;
}
function stripSensitiveEnvVars(env) {
  const cleaned = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === void 0) continue;
    if (isSensitiveEnvKey(k)) continue;
    cleaned[k] = v;
  }
  return cleaned;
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
  const parentEnv = stripSensitiveEnvVars(options.parentEnv ?? process.env);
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
    const baseWinEnv = options.interactiveUserShell ? { ...parentEnv } : {};
    const hostUserProfile = getEnvCaseInsensitive(parentEnv, "USERPROFILE");
    const winEnv = {
      ...baseWinEnv,
      PATH: dedupedPath.join(";"),
      PATHEXT: getEnvCaseInsensitive(parentEnv, "PATHEXT") || ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC",
      HOME: options.preserveHostHome && (getEnvCaseInsensitive(parentEnv, "HOME") || hostUserProfile) ? getEnvCaseInsensitive(parentEnv, "HOME") || hostUserProfile : sandboxRoot,
      TMPDIR: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, "TEMP") || sandboxRoot : sandboxRoot,
      TEMP: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, "TEMP") || sandboxRoot : sandboxRoot,
      TMP: options.interactiveUserShell ? getEnvCaseInsensitive(parentEnv, "TMP") || sandboxRoot : sandboxRoot,
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONNOUSERSITE: options.allowPythonUserSite ? "0" : "1",
      PYTHONIOENCODING: "utf-8",
      NODE_OPTIONS: "",
      TERM_PROGRAM: "HafizCodeEditor",
      TERM_PROGRAM_VERSION: "1.0",
      ...options.interactiveUserShell ? {} : {
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "NUL"
      }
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
  const safePathEntries = rawPosixPath.split(":").map((p) => p.trim()).filter((p) => Boolean(p && p.startsWith("/") && !/[\0\r\n"':]/.test(p) && !p.includes("..")));
  const combinedPosix = [];
  const seenPosix = /* @__PURE__ */ new Set();
  for (const p of [
    ...prepended,
    ...safePathEntries.length > 0 ? safePathEntries : ["/usr/local/bin", "/usr/bin", "/bin"],
    "/usr/local/bin",
    "/usr/bin",
    "/bin"
  ]) {
    if (p && !seenPosix.has(p)) {
      seenPosix.add(p);
      combinedPosix.push(p);
    }
  }
  const basePosixEnv = options.interactiveUserShell ? { ...parentEnv } : {};
  return {
    ...basePosixEnv,
    PATH: combinedPosix.join(":"),
    HOME: options.preserveHostHome && parentEnv.HOME ? parentEnv.HOME : sandboxRoot,
    TMPDIR: options.interactiveUserShell && parentEnv.TMPDIR ? parentEnv.TMPDIR : sandboxRoot,
    TEMP: options.interactiveUserShell && parentEnv.TEMP ? parentEnv.TEMP : sandboxRoot,
    TMP: options.interactiveUserShell && parentEnv.TMP ? parentEnv.TMP : sandboxRoot,
    LANG: parentEnv.LANG || "C.UTF-8",
    LC_ALL: parentEnv.LC_ALL || "C.UTF-8",
    TERM: options.interactiveUserShell ? parentEnv.TERM || "xterm-256color" : "xterm-256color",
    COLORTERM: "truecolor",
    TERM_PROGRAM: "HafizCodeEditor",
    TERM_PROGRAM_VERSION: "1.0",
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: options.allowPythonUserSite ? "0" : "1",
    PYTHONIOENCODING: "utf-8",
    NODE_OPTIONS: "",
    ...options.interactiveUserShell ? {} : {
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null"
    },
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
  const tempRoot = await fs2.mkdtemp(path2.join(os2.tmpdir(), "hce-clone-"));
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
  const tempRoot = await fs2.mkdtemp(path2.join(os2.tmpdir(), "hce-push-"));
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
import os4 from "node:os";
import path4 from "node:path";
import { promisify as promisify3 } from "node:util";

// server/toolchain.ts
import { execFile as execFile2 } from "node:child_process";
import fs3 from "node:fs/promises";
import os3 from "node:os";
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
        const activateShCand = p.join(binDir, "activate");
        const activatePs1Cand = p.join(binDir, "Activate.ps1");
        const activateBatCand = p.join(binDir, "activate.bat");
        const [shProbe, ps1Probe, batProbe] = await Promise.all([
          probeExecutableFile(activateShCand, platform, fsProbe),
          probeExecutableFile(activatePs1Cand, platform, fsProbe),
          probeExecutableFile(activateBatCand, platform, fsProbe)
        ]);
        return {
          venvName,
          venvDir,
          binDir,
          pythonBin: pyCand,
          pipBin,
          activateSh: shProbe.exists ? activateShCand : void 0,
          activatePs1: ps1Probe.exists ? activatePs1Cand : void 0,
          activateBat: batProbe.exists ? activateBatCand : void 0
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
async function getWindowsFallbackGitDirs(env, fsProbe) {
  const winPath = path3.win32;
  const candidateDirs = [];
  const programFiles = getEnvValueCI(env, "ProgramFiles") || "C:\\Program Files";
  const programFilesX86 = getEnvValueCI(env, "ProgramFiles(x86)") || "C:\\Program Files (x86)";
  const localAppData = getEnvValueCI(env, "LOCALAPPDATA");
  const programData = getEnvValueCI(env, "ProgramData") || "C:\\ProgramData";
  candidateDirs.push(winPath.join(programFiles, "Git", "cmd"));
  candidateDirs.push(winPath.join(programFiles, "Git", "bin"));
  candidateDirs.push(winPath.join(programFilesX86, "Git", "cmd"));
  candidateDirs.push(winPath.join(programFilesX86, "Git", "bin"));
  if (localAppData) {
    candidateDirs.push(winPath.join(localAppData, "Programs", "Git", "cmd"));
    candidateDirs.push(winPath.join(localAppData, "Programs", "Git", "bin"));
  }
  candidateDirs.push(winPath.join(programData, "Git", "cmd"));
  candidateDirs.push("C:\\Git\\cmd");
  candidateDirs.push("C:\\Git\\bin");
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
  if (platform === "win32" && cmdLower === "git") {
    const winGitDirs = await getWindowsFallbackGitDirs(env, fsProbe);
    const gitExe = await searchDirsForCommand(["git"], winGitDirs, extList, platform, fsProbe);
    if (gitExe) {
      return {
        resolvedPath: gitExe,
        isBatchScript: isWindowsBatchFile(gitExe),
        viaVenv: false,
        source: "windows-git"
      };
    }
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
async function detectAvailableShells(options = {}) {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fsProbe = options.fsProbe ?? defaultFsProbe;
  const pathDelimiter = platform === "win32" ? ";" : ":";
  const pathDirs = (getEnvValueCI(env, "PATH") || "").split(pathDelimiter).map((d) => d.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean);
  if (platform === "win32") {
    const winPath = path3.win32;
    const systemRoot = getEnvValueCI(env, "SystemRoot") || getEnvValueCI(env, "WINDIR") || "C:\\Windows";
    const programFiles = getEnvValueCI(env, "ProgramFiles") || "C:\\Program Files";
    const programFilesX86 = getEnvValueCI(env, "ProgramFiles(x86)") || "C:\\Program Files (x86)";
    const localAppData = getEnvValueCI(env, "LOCALAPPDATA") || "";
    const pwshPath = await searchDirsForCommand(
      ["pwsh.exe"],
      [
        ...pathDirs,
        winPath.join(programFiles, "PowerShell", "7"),
        winPath.join(programFiles, "PowerShell", "7-preview"),
        winPath.join(localAppData, "Microsoft", "WindowsApps")
      ],
      [".exe"],
      platform,
      fsProbe
    );
    const powershellPath = await searchDirsForCommand(
      ["powershell.exe"],
      [
        winPath.join(systemRoot, "System32", "WindowsPowerShell", "v1.0"),
        ...pathDirs
      ],
      [".exe"],
      platform,
      fsProbe
    );
    const comSpec = getEnvValueCI(env, "ComSpec");
    const cmdPath = await searchDirsForCommand(
      ["cmd.exe"],
      [
        comSpec ? winPath.dirname(comSpec) : "",
        winPath.join(systemRoot, "System32"),
        ...pathDirs
      ],
      [".exe"],
      platform,
      fsProbe
    );
    const gitBashPath = await searchDirsForCommand(
      ["bash.exe"],
      [
        winPath.join(programFiles, "Git", "bin"),
        winPath.join(programFiles, "Git", "usr", "bin"),
        winPath.join(programFilesX86, "Git", "bin"),
        localAppData ? winPath.join(localAppData, "Programs", "Git", "bin") : ""
      ],
      [".exe"],
      platform,
      fsProbe
    );
    const defaultShellId2 = pwshPath ? "pwsh" : powershellPath ? "powershell" : "cmd";
    const candidates = [
      ...pwshPath ? [
        {
          id: "pwsh",
          label: "PowerShell 7",
          executable: pwshPath,
          args: ["-NoLogo"],
          available: true,
          isDefault: defaultShellId2 === "pwsh"
        }
      ] : [],
      ...powershellPath ? [
        {
          id: "powershell",
          label: "PowerShell",
          executable: powershellPath,
          args: ["-NoLogo"],
          available: true,
          isDefault: defaultShellId2 === "powershell"
        }
      ] : [],
      ...cmdPath ? [
        {
          id: "cmd",
          label: "Command Prompt",
          executable: cmdPath,
          args: ["/K"],
          available: true,
          isDefault: defaultShellId2 === "cmd"
        }
      ] : [],
      ...gitBashPath ? [
        {
          id: "git-bash",
          label: "Git Bash",
          executable: gitBashPath,
          args: ["--login", "-i"],
          available: true,
          isDefault: false
        }
      ] : []
    ];
    if (candidates.length === 0) {
      candidates.push({
        id: "cmd",
        label: "Command Prompt",
        executable: comSpec || winPath.join(systemRoot, "System32", "cmd.exe"),
        args: ["/K"],
        available: true,
        isDefault: true
      });
    }
    return { defaultShellId: defaultShellId2, shells: candidates };
  }
  const bashPath = await searchDirsForCommand(
    ["bash"],
    ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", ...pathDirs],
    [""],
    platform,
    fsProbe
  );
  const zshPath = await searchDirsForCommand(
    ["zsh"],
    ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", ...pathDirs],
    [""],
    platform,
    fsProbe
  );
  const shPath = await searchDirsForCommand(
    ["sh"],
    ["/bin", "/usr/bin", ...pathDirs],
    [""],
    platform,
    fsProbe
  );
  const pwshUnixPath = await searchDirsForCommand(
    ["pwsh"],
    ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", ...pathDirs],
    [""],
    platform,
    fsProbe
  );
  const envShellBase = path3.posix.basename(env.SHELL || "").toLowerCase();
  const defaultShellId = platform === "darwin" && envShellBase === "zsh" && zshPath ? "zsh" : bashPath ? "bash" : zshPath ? "zsh" : "sh";
  const shells = [];
  if (bashPath) {
    shells.push({
      id: "bash",
      label: "bash",
      executable: bashPath,
      args: ["-i"],
      available: true,
      isDefault: defaultShellId === "bash"
    });
  }
  if (zshPath) {
    shells.push({
      id: "zsh",
      label: "zsh",
      executable: zshPath,
      args: ["-i"],
      available: true,
      isDefault: defaultShellId === "zsh"
    });
  }
  if (shPath) {
    shells.push({
      id: "sh",
      label: "sh",
      executable: shPath,
      args: ["-i"],
      available: true,
      isDefault: defaultShellId === "sh"
    });
  }
  if (pwshUnixPath) {
    shells.push({
      id: "pwsh",
      label: "PowerShell",
      executable: pwshUnixPath,
      args: ["-NoLogo"],
      available: true,
      isDefault: false
    });
  }
  if (shells.length === 0) {
    shells.push({
      id: "sh",
      label: "sh",
      executable: "/bin/sh",
      args: ["-i"],
      available: true,
      isDefault: true
    });
  }
  return { defaultShellId, shells };
}
async function inspectPythonDiagnostics(sandboxRoot) {
  const pyResolved = await resolveExecutable("python3", { sandboxRoot }) || await resolveExecutable("python", { sandboxRoot });
  if (!pyResolved) {
    return {
      available: false,
      pipAvailable: false,
      ensurepipAvailable: false,
      venvModuleAvailable: false,
      pytestAvailable: false,
      diagnosticNote: "No Python interpreter found in workspace .venv, system PATH, or standard install folders."
    };
  }
  const pySpec = await buildSafeSpawnCommand(pyResolved, []);
  const childEnv = buildSanitizedChildEnv(sandboxRoot || process.cwd(), {}, { allowPythonUserSite: true });
  const version = await readToolVersion(pySpec, "--version", sandboxRoot);
  const probeModule = async (args) => {
    try {
      const { stdout, stderr } = await execFileAsync2(pySpec.command, [...pySpec.args, ...args], {
        timeout: 3e3,
        windowsHide: true,
        env: childEnv
      });
      return { ok: true, output: `${stdout}
${stderr}`.trim() };
    } catch (err) {
      const e = err;
      return {
        ok: false,
        output: `${e.stdout || ""}
${e.stderr || ""}
${e.message || ""}`.trim()
      };
    }
  };
  const [pipProbe, venvProbe, pytestProbe] = await Promise.all([
    probeModule(["-m", "pip", "--version"]),
    probeModule(["-c", 'import venv; has_ep=True\ntry:\n import ensurepip\nexcept Exception:\n has_ep=False\nprint("VENV=1;ENSUREPIP=" + ("1" if has_ep else "0"))']),
    probeModule(["-m", "pytest", "--version"])
  ]);
  const venvModuleAvailable = venvProbe.ok && venvProbe.output.includes("VENV=1");
  const ensurepipAvailable = venvProbe.ok && venvProbe.output.includes("ENSUREPIP=1");
  const notes = [];
  if (!pipProbe.ok) {
    notes.push("pip is not installed for this Python interpreter.");
  }
  if (venvModuleAvailable && !ensurepipAvailable) {
    notes.push("ensurepip is unavailable on host; `python -m venv .venv` requires `python3-venv` or `--without-pip`.");
  }
  if (!pytestProbe.ok) {
    notes.push("pytest is not installed in the active Python environment.");
  }
  return {
    available: true,
    executablePath: pyResolved.resolvedPath,
    version,
    pipAvailable: pipProbe.ok,
    pipVersion: pipProbe.ok ? pipProbe.output.split(/\r?\n/)[0]?.slice(0, 120) : void 0,
    ensurepipAvailable,
    venvModuleAvailable,
    pytestAvailable: pytestProbe.ok,
    pytestVersion: pytestProbe.ok ? pytestProbe.output.split(/\r?\n/)[0]?.slice(0, 120) : void 0,
    diagnosticNote: notes.length > 0 ? notes.join(" ") : void 0
  };
}
function getPlatformOsLabel(platform = process.platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return platform;
}
async function detectInstalledToolchains(sandboxRoot) {
  const [venv, shellInfo, pythonDiagnostics] = await Promise.all([
    detectWorkspaceVenv(sandboxRoot),
    detectAvailableShells(),
    inspectPythonDiagnostics(sandboxRoot)
  ]);
  const probes = [
    { key: "python", bin: "python" },
    { key: "python3", bin: "python3" },
    { key: "pip", bin: "pip" },
    { key: "pytest", bin: "pytest" },
    { key: "node", bin: "node" },
    { key: "npm", bin: "npm" },
    { key: "npx", bin: "npx" },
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
      if (item.key === "pip" && !pythonDiagnostics.pipAvailable) {
        const directPip = await resolveExecutable("pip", { sandboxRoot });
        if (!directPip || directPip.prependArgs?.includes("pip")) {
          return [item.key, { available: false }];
        }
      }
      if (item.key === "pytest" && !pythonDiagnostics.pytestAvailable) {
        return [item.key, { available: false }];
      }
      const resolved = await resolveExecutable(item.bin, { sandboxRoot });
      if (!resolved) {
        return [item.key, { available: false }];
      }
      const spec = await buildSafeSpawnCommand(resolved, []);
      const version = await readToolVersion(spec, item.flag ?? "--version", sandboxRoot);
      if ((item.key === "pip" || item.key === "pytest") && !version) {
        return [item.key, { available: false, path: resolved.resolvedPath, viaVenv: resolved.viaVenv }];
      }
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
    osLabel: getPlatformOsLabel(process.platform),
    arch: process.arch,
    hostname: os3.hostname(),
    venv,
    defaultShellId: shellInfo.defaultShellId,
    shells: shellInfo.shells,
    pythonDiagnostics,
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
var SANDBOX_BASE_DIR = path4.join(os4.tmpdir(), "hce-terminal-sandboxes");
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
function validateArgsForSandbox(cmd, args, sandboxRoot, cwdDir, options) {
  if (cmd === "find" && args.some(
    (a) => ["-exec", "-execdir", "-ok", "-okdir", "-delete", "-fls", "-fprint", "-fprint0", "-fprintf"].includes(a)
  )) {
    throw new Error("Destructive or command-executing find flags are disabled for workspace safety.");
  }
  if (cmd === "git") {
    validateGitArgsForSandbox(args);
  }
  if (cmd === "python3" || cmd === "python" || cmd === "py") {
    const isHuman = options?.callerContext === "human";
    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (!isHuman && (arg === "-c" || arg === "--command" || /^-[A-Za-z]*c/.test(arg) || arg.startsWith("--command=")) || arg === "-i" || arg === "--interactive" || arg === "-" || /^-[A-Za-z]*i/.test(arg)) {
        throw new Error(
          `Inline or interactive Python execution flag "${arg}" is blocked${isHuman ? "" : " for AI agents"}. Write code to a workspace .py file and run python <file.py> instead.`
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
function getSandboxBaseDir() {
  return SANDBOX_BASE_DIR;
}
async function resolveWorkspaceExecutionRoot(params) {
  const envLocalRoot = process.env.HCE_WORKSPACE_ROOT?.trim();
  const candidateLocal = params.localWorkspaceRoot?.trim() || envLocalRoot;
  if (candidateLocal) {
    const resolvedLocal = path4.resolve(candidateLocal);
    const stat = await fs4.stat(resolvedLocal).catch(() => null);
    if (stat?.isDirectory()) {
      return {
        sandboxParent: path4.dirname(resolvedLocal),
        sandboxRoot: resolvedLocal,
        executionMode: "local"
      };
    }
  }
  const safeProjectName = (params.workspaceName || "workspace").replace(/[^A-Za-z0-9._-]/g, "_") || "workspace";
  const sessionHash = crypto2.createHash("sha256").update(params.sessionId || "default").digest("hex").slice(0, 16);
  const sandboxParent = path4.join(SANDBOX_BASE_DIR, sessionHash);
  const sandboxRoot = path4.join(sandboxParent, safeProjectName);
  return {
    sandboxParent,
    sandboxRoot,
    executionMode: "cloud-sandbox"
  };
}
async function prepareSandboxWorkspace(params) {
  const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
    sessionId: params.sessionId,
    workspaceName: params.workspaceName,
    localWorkspaceRoot: params.localWorkspaceRoot
  });
  if (executionMode === "local") {
    const realSandboxRoot2 = await fs4.realpath(sandboxRoot);
    return { sandboxParent, sandboxRoot, realSandboxRoot: realSandboxRoot2, executionMode };
  }
  await syncWorkspaceFilesToPersistentSandbox({
    sandboxParent,
    sandboxRoot,
    files: params.files,
    folders: params.folders
  });
  const realSandboxRoot = await fs4.realpath(sandboxRoot);
  return { sandboxParent, sandboxRoot, realSandboxRoot, executionMode };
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
async function buildHumanShellSpawnSpec(params) {
  const { defaultShellId, shells } = await detectAvailableShells({ env: params.env });
  const chosen = shells.find((s) => s.id === params.shellId) || shells.find((s) => s.id === defaultShellId) || shells[0];
  if (process.platform === "win32") {
    if (chosen.id === "cmd") {
      return {
        command: chosen.executable,
        args: ["/d", "/c", params.command]
      };
    }
    if (chosen.id === "git-bash") {
      return {
        command: chosen.executable,
        args: ["-lc", params.command]
      };
    }
    return {
      command: chosen.executable,
      args: ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", params.command]
    };
  }
  if (chosen.id === "pwsh") {
    return {
      command: chosen.executable,
      args: ["-NoLogo", "-NoProfile", "-Command", params.command]
    };
  }
  return {
    command: chosen.executable,
    args: ["-c", params.command]
  };
}
async function runWorkspaceCommand(params) {
  const rawCommand = params.command.trim();
  if (!rawCommand) {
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
  const callerContext = params.callerContext ?? "agent";
  const segments = callerContext === "agent" ? parseCommandSegments(rawCommand) : [];
  if (callerContext === "agent" && segments.length === 0) {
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
  const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
    sessionId: params.sessionId,
    workspaceName: params.workspaceName,
    localWorkspaceRoot: params.localWorkspaceRoot
  });
  const safeProjectName = (params.workspaceName || path4.basename(sandboxRoot) || "workspace").replace(/[^A-Za-z0-9._-]/g, "_") || "workspace";
  const originalMap = executionMode === "local" ? await snapshotSandboxFiles(sandboxRoot) : await syncWorkspaceFilesToPersistentSandbox({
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
    const stat = await fs4.stat(checkDir).catch(() => null);
    if (!stat?.isDirectory()) {
      currentRelCwd = "";
    }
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
  if (callerContext === "human") {
    const currentAbsCwd = currentRelCwd ? resolveConfinedWorkspacePath(sandboxRoot, currentRelCwd) : sandboxRoot;
    const lowerTrimmed = rawCommand.toLowerCase();
    if (lowerTrimmed === "clear" || lowerTrimmed === "cls" || lowerTrimmed === "clear-host") {
      return {
        stdout: "",
        stderr: "",
        exitCode: 0,
        newCwd: currentRelCwd,
        workspacePath: sandboxRoot,
        executionMode,
        platform: process.platform,
        clear: true,
        updatedFiles: [],
        deletedPaths: [],
        createdFolders: []
      };
    }
    const cdMatch = /^cd(?:\s+(.*))?$/i.exec(rawCommand);
    if (cdMatch && !/[;&|`$<>]/.test(rawCommand)) {
      const rawTarget = (cdMatch[1] ?? "").trim().replace(/^["']|["']$/g, "");
      if (!rawTarget || rawTarget === "~" || rawTarget === "/" || rawTarget === "\\") {
        return {
          stdout: "",
          stderr: "",
          exitCode: 0,
          newCwd: "",
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: []
        };
      }
      const nextAbs = resolveConfinedWorkspacePath(
        sandboxRoot,
        currentRelCwd ? `${currentRelCwd}/${rawTarget}` : rawTarget
      );
      const stat = await fs4.stat(nextAbs).catch(() => null);
      if (!stat) {
        emitStderr(`cd: no such file or directory: ${rawTarget}
`);
        return {
          stdout: "",
          stderr: stderrChunks.join("\n"),
          exitCode: 1,
          newCwd: currentRelCwd,
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: []
        };
      }
      if (!stat.isDirectory()) {
        emitStderr(`cd: not a directory: ${rawTarget}
`);
        return {
          stdout: "",
          stderr: stderrChunks.join("\n"),
          exitCode: 1,
          newCwd: currentRelCwd,
          workspacePath: sandboxRoot,
          executionMode,
          platform: process.platform,
          updatedFiles: [],
          deletedPaths: [],
          createdFolders: []
        };
      }
      const nextRel = path4.relative(sandboxRoot, nextAbs).replace(/\\/g, "/");
      return {
        stdout: "",
        stderr: "",
        exitCode: 0,
        newCwd: nextRel,
        workspacePath: sandboxRoot,
        executionMode,
        platform: process.platform,
        updatedFiles: [],
        deletedPaths: [],
        createdFolders: []
      };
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
      allowPythonUserSite: true,
      interactiveUserShell: true,
      preserveHostHome: executionMode === "local"
    });
    const spawnSpec = await buildHumanShellSpawnSpec({
      command: rawCommand,
      shellId: params.shellId,
      env: childEnv
    });
    const cmdTimeout = Math.max(
      1e3,
      typeof params.timeoutMs === "number" && params.timeoutMs > 0 ? params.timeoutMs : 6e5
    );
    const execRes = await spawnStreamedSegment({
      sessionId: params.sessionId,
      command: spawnSpec.command,
      args: spawnSpec.args,
      windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
      cwd: currentAbsCwd,
      env: childEnv,
      timeoutMs: cmdTimeout,
      onStdout: (chunk) => params.callbacks?.onStdout?.(chunk),
      onStderr: (chunk) => params.callbacks?.onStderr?.(chunk)
    });
    const afterMap2 = await snapshotSandboxFiles(sandboxRoot);
    const updatedFiles2 = [];
    const deletedPaths2 = [];
    const createdFoldersSet2 = /* @__PURE__ */ new Set();
    for (const [relPath, content] of afterMap2.entries()) {
      const prev = originalMap.get(relPath);
      if (prev === void 0 || prev !== content) {
        updatedFiles2.push({
          path: relPath,
          content,
          originalContent: prev ?? content,
          language: detectLanguageFromPath(relPath),
          lastModified: Date.now()
        });
        const parts = relPath.split("/");
        for (let i = 1; i < parts.length; i++) {
          createdFoldersSet2.add(parts.slice(0, i).join("/"));
        }
      }
    }
    for (const prevPath of originalMap.keys()) {
      if (!afterMap2.has(prevPath)) {
        deletedPaths2.push(prevPath);
      }
    }
    if (executionMode === "cloud-sandbox") {
      try {
        const manifestPath = path4.join(sandboxParent, SYNC_MANIFEST_FILENAME);
        await fs4.writeFile(
          manifestPath,
          JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap2.keys()) }),
          "utf8"
        );
      } catch {
      }
    }
    return {
      stdout: execRes.stdout.replace(/\n$/, ""),
      stderr: execRes.stderr.replace(/\n$/, ""),
      exitCode: execRes.exitCode,
      newCwd: currentRelCwd,
      workspacePath: sandboxRoot,
      executionMode,
      platform: process.platform,
      clear: shouldClear,
      killed: execRes.killed,
      timedOut: execRes.timedOut,
      updatedFiles: updatedFiles2,
      deletedPaths: deletedPaths2,
      createdFolders: Array.from(createdFoldersSet2)
    };
  }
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
      if (sub === "--version") {
        try {
          const resolvedGit = await resolveExecutable("git", { sandboxRoot, cwd: currentAbsCwd });
          if (resolvedGit) {
            const spec = await buildSafeSpawnCommand(resolvedGit, seg.args);
            const execRes = await spawnStreamedSegment({
              sessionId: params.sessionId,
              command: spec.command,
              args: spec.args,
              cwd: currentAbsCwd,
              env: buildSanitizedChildEnv(sandboxRoot),
              timeoutMs: 1e4
            });
            emitStdout(execRes.stdout);
            if (execRes.stderr) emitStderr(execRes.stderr);
            exitCode = execRes.exitCode;
            continue;
          }
        } catch {
        }
        emitStdout("git version 2.40.0-HCE-Virtual\n");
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
    validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, currentAbsCwd, {
      callerContext: params.callerContext
    });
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
  if (executionMode === "cloud-sandbox") {
    try {
      const manifestPath = path4.join(sandboxParent, SYNC_MANIFEST_FILENAME);
      await fs4.writeFile(
        manifestPath,
        JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
        "utf8"
      );
    } catch {
    }
  }
  return {
    stdout: stdoutChunks.join("\n"),
    stderr: stderrChunks.join("\n"),
    exitCode,
    newCwd: currentRelCwd,
    workspacePath: sandboxRoot,
    executionMode,
    platform: process.platform,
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

// server/terminalSessionManager.ts
import { execFile as execFile4, spawn as spawn2 } from "node:child_process";
import crypto3 from "node:crypto";
import fs5 from "node:fs/promises";
import { createRequire } from "node:module";
import os5 from "node:os";
import path5 from "node:path";
import { promisify as promisify4 } from "node:util";
var execFileAsync4 = promisify4(execFile4);
var require2 = createRequire(import.meta.url);
var cachedNodePty;
function getNodePtyModule() {
  if (cachedNodePty !== void 0) return cachedNodePty;
  try {
    const loaded = require2("node-pty");
    if (loaded && typeof loaded.spawn === "function") {
      cachedNodePty = loaded;
      return loaded;
    }
  } catch {
  }
  cachedNodePty = null;
  return null;
}
var POSIX_PTY_BRIDGE_PY = `
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios

def set_winsize(fd, rows, cols):
    try:
        rows = max(4, min(500, int(rows)))
        cols = max(10, min(500, int(cols)))
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except Exception:
        pass

def main():
    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    shell_exe = sys.argv[3]
    shell_args = sys.argv[4:]

    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, rows, cols)

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        try:
            os.setsid()
        except Exception:
            pass
        try:
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        except Exception:
            pass
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        for extra_fd in (3, 4):
            try:
                os.close(extra_fd)
            except Exception:
                pass
        os.execvp(shell_exe, [shell_exe] + shell_args)
        os._exit(127)

    os.close(slave_fd)

    def handle_sig(signum, frame):
        try:
            os.killpg(os.getpgid(pid), signum)
        except Exception:
            try:
                os.kill(pid, signum)
            except Exception:
                pass

    signal.signal(signal.SIGTERM, handle_sig)
    signal.signal(signal.SIGHUP, handle_sig)

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    ctrl_fd = 3
    ctrl_buf = b""
    stdin_open = True
    ctrl_open = True

    try:
        while True:
            watch = [master_fd]
            if stdin_open:
                watch.append(stdin_fd)
            if ctrl_open:
                watch.append(ctrl_fd)

            try:
                readable, _, _ = select.select(watch, [], [], 0.25)
            except InterruptedError:
                continue

            if master_fd in readable:
                try:
                    data = os.read(master_fd, 8192)
                except OSError:
                    data = b""
                if not data:
                    break
                mv = memoryview(data)
                written = 0
                while written < len(mv):
                    written += os.write(stdout_fd, mv[written:])

            if stdin_open and stdin_fd in readable:
                try:
                    inp = os.read(stdin_fd, 4096)
                except OSError:
                    inp = b""
                if not inp:
                    stdin_open = False
                else:
                    mv = memoryview(inp)
                    written = 0
                    while written < len(mv):
                        written += os.write(master_fd, mv[written:])

            if ctrl_open and ctrl_fd in readable:
                try:
                    chunk = os.read(ctrl_fd, 1024)
                except OSError:
                    chunk = b""
                if not chunk:
                    ctrl_open = False
                else:
                    ctrl_buf += chunk
                    while b"\\n" in ctrl_buf:
                        line, ctrl_buf = ctrl_buf.split(b"\\n", 1)
                        line = line.strip()
                        if not line:
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                            if "cols" in msg and "rows" in msg:
                                set_winsize(master_fd, msg["rows"], msg["cols"])
                                try:
                                    os.killpg(os.getpgid(pid), signal.SIGWINCH)
                                except Exception:
                                    pass
                        except Exception:
                            pass

            done_pid, status = os.waitpid(pid, os.WNOHANG)
            if done_pid == pid:
                while True:
                    try:
                        r, _, _ = select.select([master_fd], [], [], 0.02)
                        if not r:
                            break
                        tail = os.read(master_fd, 8192)
                        if not tail:
                            break
                        os.write(stdout_fd, tail)
                    except OSError:
                        break
                code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
                sys.exit(code)
    finally:
        try:
            os.close(master_fd)
        except Exception:
            pass

    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1)
    sys.exit(code)

if __name__ == "__main__":
    main()
`.trim();
var MAX_SCROLLBACK_CHARS = 25e4;
var HCE_OSC_PREFIX = "\x1B]1337;Hce";
function appendScrollback(session, text) {
  if (!text) return;
  session.scrollback += text;
  if (session.scrollback.length > MAX_SCROLLBACK_CHARS) {
    session.scrollback = session.scrollback.slice(session.scrollback.length - MAX_SCROLLBACK_CHARS);
  }
}
function computeRelativeCwd(workspaceRoot, currentCwd) {
  const normRoot = path5.resolve(workspaceRoot);
  const normCwd = path5.resolve(currentCwd);
  if (normCwd === normRoot) return "";
  if (normCwd.startsWith(normRoot + path5.sep)) {
    return path5.relative(normRoot, normCwd).replace(/\\/g, "/");
  }
  return currentCwd;
}
function summarizeSession(session) {
  return {
    id: session.id,
    title: session.title,
    shellId: session.shell.id,
    shellLabel: session.shell.label,
    platform: process.platform,
    osLabel: getPlatformOsLabel(process.platform),
    executionMode: session.executionMode,
    workspaceRoot: session.workspaceRoot,
    cwd: session.cwd,
    relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd),
    venvDir: session.venvDir,
    pid: session.pid,
    ptyMode: session.ptyMode,
    alive: session.alive,
    exitCode: session.exitCode,
    ports: Array.from(session.ports.values()).sort((a, b) => a.port - b.port),
    createdAt: session.createdAt
  };
}
function parseHceOscPayload(payload) {
  if (!payload.startsWith("Cwd=")) return null;
  const fields = payload.split(";");
  let cwd;
  let venvDir;
  let exitCode;
  for (const field of fields) {
    const eq = field.indexOf("=");
    if (eq === -1) continue;
    const key = field.slice(0, eq);
    const val = field.slice(eq + 1);
    if (key === "Cwd" && val) cwd = val;
    if (key === "Venv") venvDir = val || void 0;
    if (key === "Exit") {
      const parsed = Number.parseInt(val, 10);
      exitCode = Number.isFinite(parsed) ? parsed : null;
    }
  }
  return { cwd, venvDir, exitCode };
}
function detectPortsInOutput(chunk) {
  const clean = chunk.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
  const found = [];
  const patterns = [
    /https?:\/\/(?:127\.0\.0\.1|localhost|0\.0\.0\.0|\[::\]):(\d{2,5})/gi,
    /(?:listening|running|started|serving)(?:\s+http)?(?:\s+on)?(?:\s+port|\s+at)?\s*[: ](\d{4,5})\b/gi
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(clean)) !== null) {
      const portNum = Number.parseInt(match[1], 10);
      if (portNum >= 80 && portNum <= 65535 && portNum !== 3e3) {
        found.push({
          port: portNum,
          url: `http://localhost:${portNum}`,
          label: `localhost:${portNum}`,
          detectedAt: Date.now()
        });
      }
    }
  }
  return found;
}
var TerminalSessionManager = class {
  constructor() {
    this.sessions = /* @__PURE__ */ new Map();
    this.sessionCounter = 0;
  }
  emit(session, event) {
    for (const listener of session.listeners) {
      try {
        listener(event);
      } catch {
      }
    }
  }
  processIncomingOutput(session, rawChunk) {
    if (!rawChunk) return;
    const combined = session.oscCarry + rawChunk;
    session.oscCarry = "";
    let cursor = 0;
    let visibleOut = "";
    let stateChanged = false;
    let promptDoneExit;
    while (cursor < combined.length) {
      const start = combined.indexOf(HCE_OSC_PREFIX, cursor);
      if (start === -1) {
        let partialLen = 0;
        for (let l = Math.min(HCE_OSC_PREFIX.length - 1, combined.length - cursor); l >= 1; l--) {
          if (HCE_OSC_PREFIX.startsWith(combined.slice(combined.length - l))) {
            partialLen = l;
            break;
          }
        }
        visibleOut += combined.slice(cursor, combined.length - partialLen);
        if (partialLen > 0) {
          session.oscCarry = combined.slice(combined.length - partialLen);
        }
        break;
      }
      visibleOut += combined.slice(cursor, start);
      const payloadStart = start + HCE_OSC_PREFIX.length;
      const belEnd = combined.indexOf("\x07", payloadStart);
      const stEnd = combined.indexOf("\x1B\\", payloadStart);
      let endIdx = -1;
      let terminatorLen = 0;
      if (belEnd !== -1 && (stEnd === -1 || belEnd < stEnd)) {
        endIdx = belEnd;
        terminatorLen = 1;
      } else if (stEnd !== -1) {
        endIdx = stEnd;
        terminatorLen = 2;
      }
      if (endIdx === -1) {
        const remaining = combined.slice(start);
        if (remaining.length < 4096) {
          session.oscCarry = remaining;
        } else {
          visibleOut += remaining;
        }
        break;
      }
      const payload = combined.slice(payloadStart, endIdx);
      const parsed = parseHceOscPayload(payload);
      if (parsed) {
        if (parsed.cwd && parsed.cwd !== session.cwd) {
          session.cwd = parsed.cwd;
          stateChanged = true;
        }
        if (parsed.venvDir !== session.venvDir) {
          session.venvDir = parsed.venvDir;
          stateChanged = true;
        }
        if (parsed.exitCode !== void 0) {
          promptDoneExit = parsed.exitCode;
        }
      }
      cursor = endIdx + terminatorLen;
    }
    if (visibleOut) {
      appendScrollback(session, visibleOut);
      this.emit(session, { type: "output", sessionId: session.id, data: visibleOut });
      const detectedPorts = detectPortsInOutput(visibleOut);
      if (detectedPorts.length > 0) {
        let portAdded = false;
        for (const p of detectedPorts) {
          if (!session.ports.has(p.port)) {
            session.ports.set(p.port, p);
            portAdded = true;
          }
        }
        if (portAdded) {
          this.emit(session, {
            type: "ports",
            sessionId: session.id,
            ports: Array.from(session.ports.values()).sort((a, b) => a.port - b.port)
          });
        }
      }
    }
    if (stateChanged) {
      this.emit(session, { type: "state", session: summarizeSession(session) });
    }
    if (promptDoneExit !== void 0) {
      this.emit(session, {
        type: "prompt_done",
        sessionId: session.id,
        exitCode: promptDoneExit,
        relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd)
      });
    }
  }
  async prepareShellLaunch(params) {
    const { shell, sessionId } = params;
    const oscEmitPosix = `printf '\\033]1337;HceCwd=%s;Venv=%s;Exit=%s\\007' "$PWD" "\${VIRTUAL_ENV:-}" "$__hce_ec"`;
    if (shell.id === "bash" || shell.id === "git-bash") {
      const rcTempDir = await fs5.mkdtemp(path5.join(os5.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const rcFile = path5.join(rcTempDir, ".bashrc");
      const rcScript = [
        'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc" 2>/dev/null || true; fi',
        "__hce_prompt_cmd() {",
        "  local __hce_ec=$?",
        `  ${oscEmitPosix}`,
        '  if [ -n "${VIRTUAL_ENV:-}" ]; then',
        "    local __venv_name",
        '    __venv_name="$(basename "$VIRTUAL_ENV")"',
        '    PS1="($__venv_name) \\[\\033[01;32m\\]\\u@\\h\\[\\033[00m\\]:\\[\\033[01;34m\\]\\w\\[\\033[00m\\]\\$ "',
        "  else",
        '    PS1="\\[\\033[01;32m\\]\\u@\\h\\[\\033[00m\\]:\\[\\033[01;34m\\]\\w\\[\\033[00m\\]\\$ "',
        "  fi",
        "}",
        'PROMPT_COMMAND="__hce_prompt_cmd"'
      ].join("\n");
      await fs5.writeFile(rcFile, rcScript, "utf8");
      return {
        command: shell.executable,
        args: ["--rcfile", rcFile, "-i"],
        env: {
          ...params.env,
          HCE_SHELL_SESSION: sessionId
        },
        rcTempDir,
        preferPty: process.platform !== "win32"
      };
    }
    if (shell.id === "zsh") {
      const rcTempDir = await fs5.mkdtemp(path5.join(os5.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const rcFile = path5.join(rcTempDir, ".zshrc");
      const rcScript = [
        'if [ -f "${ZDOTDIR_ORIG:-$HOME}/.zshrc" ]; then . "${ZDOTDIR_ORIG:-$HOME}/.zshrc" 2>/dev/null || true; fi',
        "setopt PROMPT_SUBST",
        "precmd() {",
        "  local __hce_ec=$?",
        `  ${oscEmitPosix}`,
        '  if [ -n "${VIRTUAL_ENV:-}" ]; then',
        '    local __venv_name="$(basename "$VIRTUAL_ENV")"',
        '    PROMPT="($__venv_name) %F{green}%n@%m%f:%F{blue}%~%f%# "',
        "  else",
        '    PROMPT="%F{green}%n@%m%f:%F{blue}%~%f%# "',
        "  fi",
        "}"
      ].join("\n");
      await fs5.writeFile(rcFile, rcScript, "utf8");
      return {
        command: shell.executable,
        args: ["-i"],
        env: {
          ...params.env,
          ZDOTDIR_ORIG: params.env.ZDOTDIR || params.env.HOME || "",
          ZDOTDIR: rcTempDir,
          HCE_SHELL_SESSION: sessionId
        },
        rcTempDir,
        preferPty: process.platform !== "win32"
      };
    }
    if (shell.id === "sh") {
      const rcTempDir = await fs5.mkdtemp(path5.join(os5.tmpdir(), `hce-term-${sessionId.slice(0, 8)}-`));
      const envFile = path5.join(rcTempDir, ".shrc");
      await fs5.writeFile(envFile, 'PS1="$ "\n', "utf8");
      return {
        command: shell.executable,
        args: ["-i"],
        env: {
          ...params.env,
          ENV: envFile,
          HCE_SHELL_SESSION: sessionId
        },
        rcTempDir,
        preferPty: process.platform !== "win32"
      };
    }
    if (shell.id === "pwsh" || shell.id === "powershell") {
      const initCmd = 'function global:prompt { $ec = $LASTEXITCODE; if ($null -eq $ec) { $ec = 0 }; $loc = (Get-Location).Path; $ve = $env:VIRTUAL_ENV; [Console]::Write("$([char]27)]1337;HceCwd=$loc;Venv=$ve;Exit=$ec$([char]7)"); if ($ve) { "($(Split-Path $ve -Leaf)) PS $loc> " } else { "PS $loc> " } }';
      return {
        command: shell.executable,
        args: ["-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-Command", initCmd],
        env: params.env,
        preferPty: true
      };
    }
    return {
      command: shell.executable,
      args: shell.args.length ? shell.args : ["/K"],
      env: params.env,
      preferPty: true
    };
  }
  async createSession(params) {
    const { sandboxParent, sandboxRoot, executionMode } = await resolveWorkspaceExecutionRoot({
      sessionId: params.workspaceSessionKey,
      workspaceName: params.workspaceName,
      localWorkspaceRoot: params.localWorkspaceRoot
    });
    let baselineMap;
    if (executionMode === "local") {
      baselineMap = await snapshotSandboxFiles(sandboxRoot);
    } else {
      baselineMap = await syncWorkspaceFilesToPersistentSandbox({
        sandboxParent,
        sandboxRoot,
        files: params.files ?? [],
        folders: params.folders ?? []
      });
    }
    let startCwd = sandboxRoot;
    if (params.initialRelCwd) {
      const checked = validateWorkspaceRelativePath(params.initialRelCwd, {
        allowEmpty: true,
        allowDotDir: true
      });
      if (checked.ok && checked.path) {
        const candidate = resolveConfinedWorkspacePath(sandboxRoot, checked.path);
        const st = await fs5.stat(candidate).catch(() => null);
        if (st?.isDirectory()) {
          startCwd = candidate;
        }
      }
    }
    const venvInfo = await detectWorkspaceVenv(sandboxRoot);
    const prependedPathEntries = [];
    const extraEnv = {};
    if (venvInfo) {
      prependedPathEntries.push(venvInfo.binDir);
      extraEnv.VIRTUAL_ENV = venvInfo.venvDir;
    }
    prependedPathEntries.push(path5.join(sandboxRoot, "node_modules", ".bin"));
    const childEnv = buildSanitizedChildEnv(sandboxRoot, extraEnv, {
      prependedPathEntries,
      allowPythonUserSite: true,
      interactiveUserShell: true,
      preserveHostHome: executionMode === "local"
    });
    const { defaultShellId, shells } = await detectAvailableShells({ env: childEnv });
    const chosenShell = shells.find((s) => s.id === params.shellId) || shells.find((s) => s.id === defaultShellId) || shells[0];
    const sessionId = `term-${crypto3.randomBytes(6).toString("hex")}`;
    this.sessionCounter += 1;
    const cols = Math.max(20, Math.min(400, params.cols ?? 110));
    const rows = Math.max(6, Math.min(200, params.rows ?? 28));
    const launch = await this.prepareShellLaunch({
      sessionId,
      shell: chosenShell,
      workspaceRoot: sandboxRoot,
      initialCwd: startCwd,
      env: childEnv
    });
    const session = {
      id: sessionId,
      ownerSid: params.ownerSid,
      title: params.title?.trim() || `${chosenShell.label} #${this.sessionCounter}`,
      shell: chosenShell,
      executionMode,
      sandboxParent,
      workspaceRoot: sandboxRoot,
      cwd: startCwd,
      venvDir: venvInfo?.venvDir,
      ptyMode: "pipe",
      pid: 0,
      alive: true,
      exitCode: null,
      createdAt: Date.now(),
      scrollback: "",
      oscCarry: "",
      rcTempDir: launch.rcTempDir,
      ports: /* @__PURE__ */ new Map(),
      lastSnapshot: baselineMap,
      listeners: /* @__PURE__ */ new Set()
    };
    this.sessions.set(sessionId, session);
    const finalizeExit = (exitCode, signal) => {
      if (!session.alive && session.exitCode !== null) return;
      session.alive = false;
      session.exitCode = exitCode;
      if (session.rcTempDir) {
        void fs5.rm(session.rcTempDir, { recursive: true, force: true }).catch(() => void 0);
      }
      this.emit(session, { type: "exit", sessionId: session.id, exitCode, signal });
      this.emit(session, { type: "state", session: summarizeSession(session) });
    };
    const nodePty = launch.preferPty ? getNodePtyModule() : null;
    if (nodePty) {
      try {
        const ptyProc = nodePty.spawn(launch.command, launch.args, {
          name: "xterm-256color",
          cols,
          rows,
          cwd: startCwd,
          env: launch.env
        });
        session.ptyMode = "node-pty";
        session.pid = ptyProc.pid;
        session.ptyProcess = ptyProc;
        ptyProc.onData((data) => this.processIncomingOutput(session, data));
        ptyProc.onExit((ev) => finalizeExit(ev.exitCode, ev.signal ? String(ev.signal) : null));
        return summarizeSession(session);
      } catch {
      }
    }
    if (process.platform !== "win32" && launch.preferPty) {
      const pyExec = await resolveExecutable("python3", { sandboxRoot }) || await resolveExecutable("python", { sandboxRoot });
      if (pyExec) {
        const child2 = spawn2(
          pyExec.resolvedPath,
          ["-u", "-c", POSIX_PTY_BRIDGE_PY, String(cols), String(rows), launch.command, ...launch.args],
          {
            cwd: startCwd,
            env: launch.env,
            detached: true,
            stdio: ["pipe", "pipe", "pipe", "pipe"]
          }
        );
        session.ptyMode = "python-pty";
        session.pid = child2.pid ?? 0;
        session.childProcess = child2;
        session.resizeStream = child2.stdio[3];
        child2.stdout?.on("data", (chunk) => {
          this.processIncomingOutput(session, chunk.toString("utf8"));
        });
        child2.stderr?.on("data", (chunk) => {
          this.processIncomingOutput(session, chunk.toString("utf8"));
        });
        child2.on("error", (err) => {
          this.emit(session, { type: "error", sessionId: session.id, message: err.message });
          finalizeExit(1);
        });
        child2.on("close", (code, signal) => {
          finalizeExit(typeof code === "number" ? code : null, signal);
        });
        return summarizeSession(session);
      }
    }
    const fallbackArgs = chosenShell.id === "bash" || chosenShell.id === "zsh" || chosenShell.id === "sh" ? launch.args : launch.args;
    const child = spawn2(launch.command, fallbackArgs, {
      cwd: startCwd,
      env: launch.env,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"]
    });
    session.ptyMode = "pipe";
    session.pid = child.pid ?? 0;
    session.childProcess = child;
    child.stdout?.on("data", (chunk) => {
      this.processIncomingOutput(session, chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk) => {
      this.processIncomingOutput(session, chunk.toString("utf8"));
    });
    child.on("error", (err) => {
      this.emit(session, { type: "error", sessionId: session.id, message: err.message });
      finalizeExit(1);
    });
    child.on("close", (code, signal) => {
      finalizeExit(typeof code === "number" ? code : null, signal);
    });
    return summarizeSession(session);
  }
  getSession(sessionId, ownerSid) {
    const s = this.sessions.get(sessionId);
    if (!s || s.ownerSid !== ownerSid) return null;
    return s;
  }
  getSessionSummary(sessionId, ownerSid) {
    const s = this.getSession(sessionId, ownerSid);
    return s ? summarizeSession(s) : null;
  }
  listSessions(ownerSid) {
    return Array.from(this.sessions.values()).filter((s) => s.ownerSid === ownerSid).map(summarizeSession);
  }
  attachListener(sessionId, ownerSid, listener) {
    const session = this.getSession(sessionId, ownerSid);
    if (!session) return null;
    session.listeners.add(listener);
    return {
      session: summarizeSession(session),
      scrollback: session.scrollback,
      detach: () => {
        session.listeners.delete(listener);
      }
    };
  }
  writeInput(sessionId, ownerSid, data) {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;
    if (session.ptyProcess) {
      session.ptyProcess.write(data);
      return true;
    }
    if (session.childProcess?.stdin && !session.childProcess.stdin.destroyed) {
      if (session.ptyMode === "pipe") {
        if (data === "") {
          void this.interruptForeground(sessionId, ownerSid);
          return true;
        }
        const normalized = data.replace(/\r(?!\n)/g, "\n");
        session.childProcess.stdin.write(normalized);
        return true;
      }
      session.childProcess.stdin.write(data);
      return true;
    }
    return false;
  }
  resize(sessionId, ownerSid, cols, rows) {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;
    const safeCols = Math.max(10, Math.min(500, Math.floor(cols)));
    const safeRows = Math.max(4, Math.min(500, Math.floor(rows)));
    if (session.ptyProcess) {
      try {
        session.ptyProcess.resize(safeCols, safeRows);
        return true;
      } catch {
        return false;
      }
    }
    if (session.resizeStream && !session.resizeStream.destroyed) {
      try {
        session.resizeStream.write(`${JSON.stringify({ cols: safeCols, rows: safeRows })}
`);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
  async interruptForeground(sessionId, ownerSid) {
    const session = this.getSession(sessionId, ownerSid);
    if (!session || !session.alive) return false;
    if (session.ptyProcess) {
      session.ptyProcess.write("");
      return true;
    }
    if (session.ptyMode === "python-pty" && session.childProcess?.stdin && !session.childProcess.stdin.destroyed) {
      session.childProcess.stdin.write("");
      return true;
    }
    if (session.pid > 0 && process.platform !== "win32") {
      try {
        process.kill(-session.pid, "SIGINT");
        return true;
      } catch {
        try {
          session.childProcess?.kill("SIGINT");
          return true;
        } catch {
          return false;
        }
      }
    }
    return false;
  }
  async syncSessionFiles(params) {
    const session = this.getSession(params.sessionId, params.ownerSid);
    if (!session) return null;
    if (params.files && session.executionMode === "cloud-sandbox") {
      await syncWorkspaceFilesToPersistentSandbox({
        sandboxParent: session.sandboxParent,
        sandboxRoot: session.workspaceRoot,
        files: params.files,
        folders: params.folders ?? []
      });
    }
    const afterMap = await snapshotSandboxFiles(session.workspaceRoot);
    const updatedFiles = [];
    const deletedPaths = [];
    const createdFoldersSet = /* @__PURE__ */ new Set();
    for (const [relPath, content] of afterMap.entries()) {
      const prev = session.lastSnapshot.get(relPath);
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
    for (const prevPath of session.lastSnapshot.keys()) {
      if (!afterMap.has(prevPath)) {
        deletedPaths.push(prevPath);
      }
    }
    session.lastSnapshot = afterMap;
    if (session.executionMode === "cloud-sandbox") {
      try {
        const manifestPath = path5.join(session.sandboxParent, SYNC_MANIFEST_FILENAME);
        await fs5.writeFile(
          manifestPath,
          JSON.stringify({ updatedAt: Date.now(), files: Array.from(afterMap.keys()) }),
          "utf8"
        );
      } catch {
      }
    }
    return {
      updatedFiles,
      deletedPaths,
      createdFolders: Array.from(createdFoldersSet),
      relCwd: computeRelativeCwd(session.workspaceRoot, session.cwd),
      workspaceRoot: session.workspaceRoot
    };
  }
  async killSession(sessionId, ownerSid) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (ownerSid && session.ownerSid !== ownerSid) return false;
    session.alive = false;
    session.listeners.clear();
    if (session.ptyProcess) {
      try {
        session.ptyProcess.kill();
      } catch {
      }
    }
    if (session.childProcess) {
      const pid = session.pid;
      if (pid > 0 && process.platform === "win32") {
        try {
          await execFileAsync4("taskkill", ["/PID", String(pid), "/T", "/F"], {
            timeout: 4e3,
            windowsHide: true
          });
        } catch {
          try {
            session.childProcess.kill("SIGTERM");
          } catch {
          }
        }
      } else if (pid > 0) {
        try {
          process.kill(-pid, "SIGTERM");
        } catch {
          try {
            session.childProcess.kill("SIGTERM");
          } catch {
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (session.childProcess.exitCode === null && session.childProcess.signalCode === null) {
          try {
            process.kill(-pid, "SIGKILL");
          } catch {
            try {
              session.childProcess.kill("SIGKILL");
            } catch {
            }
          }
        }
      }
    }
    if (session.rcTempDir) {
      await fs5.rm(session.rcTempDir, { recursive: true, force: true }).catch(() => void 0);
    }
    this.sessions.delete(sessionId);
    return true;
  }
  async killAll() {
    const ids = Array.from(this.sessions.keys());
    await Promise.all(ids.map((id) => this.killSession(id)));
  }
};
var terminalSessionManager = new TerminalSessionManager();
async function shutdownAllInteractiveTerminals() {
  await terminalSessionManager.killAll();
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
    case "read_file_lines":
    case "read_file_range": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return `Reading ${p} to inspect existing code`;
    }
    case "get_file_metadata": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return `Checking size & metadata for ${p}`;
    }
    case "inspect_project_structure":
      return "Inspecting project stacks, entry points, and directory layout";
    case "search_workspace":
    case "search_codebase":
    case "search_files": {
      const q = typeof args.query === "string" ? args.query.trim() : typeof args.regex_pattern === "string" ? args.regex_pattern.trim() : "";
      return q ? `Searching codebase for "${q}"` : "Searching project codebase";
    }
    case "search_symbols": {
      const q = typeof args.query === "string" ? args.query.trim() : "";
      return q ? `Searching symbols matching "${q}"` : "Indexing functions, classes, and symbols";
    }
    case "find_references": {
      const sym = typeof args.symbol === "string" ? args.symbol.trim() : "symbol";
      return `Finding references to "${sym}" across workspace`;
    }
    case "propose_create_folder":
    case "create_directory": {
      const folderPath = typeof args.folderPath === "string" ? args.folderPath.trim() : typeof args.path === "string" ? args.path.trim() : "project";
      const isRoot = Boolean(args.isWorkspaceRoot);
      return isRoot ? `Creating project workspace folder "${folderPath}"` : `Creating folder ${folderPath}/`;
    }
    case "propose_create_file":
    case "create_file": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Creating ${p} \u2014 ${rationale}` : `Creating ${p}`;
    }
    case "write_file_content": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Writing ${p} \u2014 ${rationale}` : `Writing ${p}`;
    }
    case "propose_edit_file":
    case "edit_file": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Editing ${p} \u2014 ${rationale}` : `Editing ${p}`;
    }
    case "patch_file_content":
    case "apply_patch":
    case "replace_text": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Patching ${p} \u2014 ${rationale}` : `Updating targeted block in ${p}`;
    }
    case "edit_file_lines": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      const s = typeof args.start_line === "number" ? args.start_line : 1;
      const e = typeof args.end_line === "number" ? args.end_line : s;
      return rationale ? `Surgically editing lines ${s}\u2013${e} in ${p} \u2014 ${rationale}` : `Surgically editing lines ${s}\u2013${e} in ${p}`;
    }
    case "insert_code": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      const ln = typeof args.line_number === "number" ? args.line_number : void 0;
      return ln ? `Inserting code near line ${ln} in ${p}` : `Inserting code into ${p}`;
    }
    case "edit_symbol": {
      const sym = typeof args.symbol_name === "string" ? args.symbol_name.trim() : "symbol";
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return `Updating symbol "${sym}" in ${p}`;
    }
    case "rename_symbol": {
      const oldN = typeof args.old_name === "string" ? args.old_name.trim() : "symbol";
      const newN = typeof args.new_name === "string" ? args.new_name.trim() : "newName";
      return `Renaming symbol "${oldN}" \u2192 "${newN}" across workspace`;
    }
    case "append_file_content": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Appending code to ${p} \u2014 ${rationale}` : `Appending code to ${p}`;
    }
    case "deploy_to_free_hosting": {
      const provider = typeof args.provider === "string" ? args.provider : "hosting";
      return `Configuring free hosting & live URL on ${provider}`;
    }
    case "propose_delete_file":
    case "delete_file":
    case "delete_file_or_folder": {
      const p = typeof args.path === "string" ? args.path.trim() : "file";
      return rationale ? `Preparing removal of ${p} \u2014 ${rationale}` : `Preparing removal of ${p}`;
    }
    case "rename_file":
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
    case "launch_application": {
      const cmd = typeof args.start_command === "string" ? args.start_command.trim() : "";
      return cmd ? `Launching app (${cmd}) & checking HTTP readiness` : "Launching workspace application for live inspection";
    }
    case "open_application_preview":
      return "Syncing live application preview & entry URL";
    case "capture_ui_screenshot":
    case "capture_screenshot":
    case "capture_viewport_screenshot":
      return "Capturing live browser viewport screenshot & DOM audit";
    case "capture_full_page_screenshot":
      return "Capturing full-page scrollable screenshot in Chromium";
    case "capture_responsive_screenshots":
      return "Capturing desktop, tablet, and mobile responsive screenshots";
    case "inspect_screenshot":
      return "Visually inspecting captured screenshot with multimodal analysis";
    case "compare_screenshots":
      return "Comparing before & after screenshots to verify visual fixes";
    case "inspect_element": {
      const sel = typeof args.selector === "string" ? args.selector.trim() : "element";
      return `Inspecting computed styles & bounds for "${sel}"`;
    }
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
    case "update_task_ledger":
      return "Recording requirement & verification status in task ledger";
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
    if (input.buildMode && fileChanges.length > 0) {
      const codeLines = fileChanges.filter((f) => !/\.(json|env|gitignore|md|txt)$/i.test(f.path)).map((f) => (f.proposedContent ?? "").split("\n").length);
      const maxCodeLines = codeLines.length > 0 ? Math.max(...codeLines) : 0;
      if (maxCodeLines < 55) {
        missing.push(
          `Your largest code/UI file is only ${maxCodeLines} lines. Expand core backend routes, business logic, UI views, and styling into complete, production-grade modules (use \`append_file_content\` or \`edit_file_lines\` to build thorough implementations).`
        );
      }
    }
    if (missing.length > 0) {
      return {
        complete: false,
        isProjectBuild: true,
        isComplexProject: true,
        nudgeReason: `Continue building and enriching the project before finishing:
- ${missing.join("\n- ")}
Use \`propose_create_folder\`, \`write_file_content\`, \`edit_file_lines\`, or \`append_file_content\`, and finish with \`verify_workspace_project\` or \`run_shell_command\`.`
      };
    }
  }
  if (input.enforcePlanningLoops && !input.buildMode) {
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
      nudgeReason: !input.lastVerifyAfterFinalEdit ? "You changed files without running `verify_workspace_project` afterward. Call `verify_workspace_project` (or `run_automated_tests` / `run_shell_command` in Build Mode) now and resolve any errors before giving your final summary." : "The latest verification run did not pass cleanly. Fix every reported error with `edit_file_lines`, `patch_file_content`, or `write_file_content`, then re-verify until it passes."
    };
  }
  if (input.requireVisualInspection) {
    const changedUiFiles = fileChanges.some((f) => /\.(html|htm|css|jsx|tsx)$/i.test(f.path));
    if ((input.hasUiFiles || changedUiFiles) && fileChanges.length > 0) {
      if (!input.hasCapturedScreenshot) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason: "This workspace includes UI files. Before concluding, launch the running application with `launch_application` (if needed), capture desktop/mobile renders using `capture_responsive_screenshots` or `capture_viewport_screenshot`, and inspect them with `inspect_screenshot`."
        };
      }
      if (!input.hasInspectedScreenshot) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason: "You captured a screenshot, now call `inspect_screenshot` on the captured shotId to verify visual layout, readability, responsiveness, and zero overlaps/overflows."
        };
      }
      if ((input.unresolvedVisualDefects ?? 0) > 0) {
        return {
          complete: false,
          isProjectBuild: intent.isProjectBuild,
          isComplexProject: intent.isComplexProject,
          nudgeReason: `Visual inspection found ${input.unresolvedVisualDefects} unresolved defect(s). Fix the layout/CSS/markup issue, re-capture the screenshot, and confirm the improvement with \`compare_screenshots\` or \`inspect_screenshot\`.`
        };
      }
    }
  }
  return {
    complete: true,
    isProjectBuild: intent.isProjectBuild,
    isComplexProject: intent.isComplexProject
  };
}

// server/projectVerifier.ts
import { execFile as execFile5 } from "node:child_process";
import fs6 from "node:fs/promises";
import os6 from "node:os";
import path7 from "node:path";
import { promisify as promisify5 } from "node:util";

// server/workspaceTools.ts
import path6 from "node:path";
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
  const safeEnd = typeof endLine === "number" && endLine === -1 ? allLines.length : typeof endLine === "number" && endLine >= safeStart ? Math.min(allLines.length, Math.floor(endLine)) : Math.min(allLines.length, safeStart + 999);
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
function editFileLines(originalContent, startLine, endLine, replacementContent) {
  const allLines = originalContent.split("\n");
  const safeStart = Math.max(1, Math.floor(startLine));
  const safeEnd = Math.min(allLines.length, Math.floor(endLine));
  if (safeStart > allLines.length || safeStart > safeEnd) {
    return {
      ok: false,
      error: `Invalid line range ${startLine}..${endLine} for file with ${allLines.length} lines.`
    };
  }
  const before = allLines.slice(0, safeStart - 1);
  const after = allLines.slice(safeEnd);
  const replacementLines = replacementContent.split("\n");
  const updatedLines = [...before, ...replacementLines, ...after];
  return {
    ok: true,
    updatedContent: updatedLines.join("\n"),
    linesReplaced: safeEnd - safeStart + 1
  };
}
function appendFileContent(originalContent, contentToAppend) {
  const existing = originalContent ?? "";
  let updated;
  if (!existing) {
    updated = contentToAppend;
  } else if (existing.endsWith("\n")) {
    updated = existing + contentToAppend;
  } else {
    updated = existing + "\n" + contentToAppend;
  }
  return {
    ok: true,
    updatedContent: updated,
    lineCount: updated.split("\n").length,
    appendedLines: contentToAppend.split("\n").length
  };
}
function guessLanguageFromExtension(ext) {
  switch (ext.toLowerCase()) {
    case "ts":
      return "TypeScript";
    case "tsx":
      return "TypeScript React";
    case "js":
    case "mjs":
    case "cjs":
      return "JavaScript";
    case "jsx":
      return "JavaScript React";
    case "py":
      return "Python";
    case "html":
    case "htm":
      return "HTML";
    case "css":
    case "scss":
      return "CSS";
    case "json":
      return "JSON";
    case "java":
      return "Java";
    case "c":
    case "h":
      return "C";
    case "cpp":
    case "cc":
    case "hpp":
      return "C++";
    case "md":
      return "Markdown";
    default:
      return ext ? ext.toUpperCase() : "Plain Text";
  }
}
function extractFileSymbols(filePath, content) {
  const symbols = [];
  const lower = filePath.toLowerCase();
  const ext = lower.includes(".") ? lower.split(".").pop() ?? "" : "";
  const lines = content.split("\n");
  const seen = /* @__PURE__ */ new Set();
  const pushSym = (line, kind, name, rawLine) => {
    const cleanName = name.trim();
    if (!cleanName) return;
    const key = `${line}:${cleanName}`;
    if (seen.has(key)) return;
    seen.add(key);
    symbols.push({
      path: filePath,
      line,
      kind,
      name: cleanName,
      signature: rawLine.trim().slice(0, 140)
    });
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*") || trimmed.startsWith("#")) {
      continue;
    }
    if (ext === "py") {
      const pyClass = trimmed.match(/^class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (pyClass) {
        pushSym(i + 1, "class", pyClass[1], raw);
        continue;
      }
      const pyDef = trimmed.match(/^(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
      if (pyDef) {
        const isMethod = /^\s+/.test(raw);
        pushSym(i + 1, isMethod ? "method" : "function", pyDef[1], raw);
        continue;
      }
      continue;
    }
    if (ext === "java" || ext === "c" || ext === "cpp" || ext === "cc" || ext === "h" || ext === "hpp") {
      const cls = trimmed.match(/^(?:public|private|protected|abstract|final|static|\s)*class\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (cls) {
        pushSym(i + 1, "class", cls[1], raw);
        continue;
      }
      const iface = trimmed.match(/^(?:public\s+)?interface\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
      if (iface) {
        pushSym(i + 1, "interface", iface[1], raw);
        continue;
      }
      const fn = trimmed.match(/^(?:public|private|protected|static|final|inline|virtual|extern|const|\s)*[A-Za-z_][A-Za-z0-9_<>:*&\s]*?\s+([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:const)?\s*\{?$/);
      if (fn && !["if", "for", "while", "switch", "catch"].includes(fn[1])) {
        pushSym(i + 1, "function", fn[1], raw);
        continue;
      }
      continue;
    }
    const fnMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (fnMatch) {
      const name = fnMatch[1];
      const kind = /^[A-Z]/.test(name) && (ext === "tsx" || ext === "jsx") ? "component" : "function";
      pushSym(i + 1, kind, name, raw);
      continue;
    }
    const clsMatch = trimmed.match(/^(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (clsMatch) {
      pushSym(i + 1, "class", clsMatch[1], raw);
      continue;
    }
    const ifaceMatch = trimmed.match(/^(?:export\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (ifaceMatch) {
      pushSym(i + 1, "interface", ifaceMatch[1], raw);
      continue;
    }
    const typeMatch = trimmed.match(/^(?:export\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (typeMatch) {
      pushSym(i + 1, "type", typeMatch[1], raw);
      continue;
    }
    const enumMatch = trimmed.match(/^(?:export\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
    if (enumMatch) {
      pushSym(i + 1, "enum", enumMatch[1], raw);
      continue;
    }
    const constFnMatch = trimmed.match(
      /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=]+)?\s*=\s*(?:React\.memo|React\.forwardRef|async\s*\(|\(|[A-Za-z_$][A-Za-z0-9_$]*\s*=>|function\b)/
    );
    if (constFnMatch) {
      const name = constFnMatch[1];
      const kind = /^[A-Z]/.test(name) && (ext === "tsx" || ext === "jsx") ? "component" : "function";
      pushSym(i + 1, kind, name, raw);
      continue;
    }
    const routeMatch = trimmed.match(/^(?:app|router)\.(get|post|put|patch|delete|all|use)\s*\(\s*['"`]([^'"`]+)['"`]/);
    if (routeMatch) {
      pushSym(i + 1, "route", `${routeMatch[1].toUpperCase()} ${routeMatch[2]}`, raw);
    }
  }
  return symbols;
}
function readFileWithChunking(fileMap, targetPath, startLine = 1, maxLines = 400) {
  const checked = validateWorkspaceRelativePath(targetPath || "");
  if (!checked.ok) {
    return {
      ok: false,
      path: targetPath,
      totalLines: 0,
      startLine: 1,
      endLine: 0,
      truncated: false,
      content: "",
      error: checked.error
    };
  }
  const clean = checked.path;
  const raw = fileMap.get(clean);
  if (raw === void 0) {
    return {
      ok: false,
      path: clean,
      totalLines: 0,
      startLine: 1,
      endLine: 0,
      truncated: false,
      content: "",
      error: `File not found: ${clean || targetPath}`
    };
  }
  const allLines = raw.split("\n");
  const safeStart = Math.max(1, Math.floor(startLine || 1));
  const safeWindow = Math.max(1, Math.min(1200, Math.floor(maxLines || 400)));
  const safeEnd = Math.min(allLines.length, safeStart + safeWindow - 1);
  const numbered = allLines.slice(safeStart - 1, safeEnd).map((lineText, idx) => `${safeStart + idx}: ${lineText}`).join("\n");
  const truncated = safeEnd < allLines.length;
  return {
    ok: true,
    path: clean,
    totalLines: allLines.length,
    startLine: safeStart,
    endLine: safeEnd,
    truncated,
    nextStartLine: truncated ? safeEnd + 1 : void 0,
    content: numbered
  };
}
function getFileMetadata(fileMap, targetPath) {
  const checked = validateWorkspaceRelativePath(targetPath || "");
  if (!checked.ok) {
    return {
      ok: false,
      path: targetPath,
      exists: false,
      lineCount: 0,
      byteSize: 0,
      charCount: 0,
      extension: "",
      languageGuess: "Unknown",
      symbolCount: 0,
      topSymbols: [],
      error: checked.error
    };
  }
  const clean = checked.path;
  const content = fileMap.get(clean);
  if (content === void 0) {
    return {
      ok: false,
      path: clean,
      exists: false,
      lineCount: 0,
      byteSize: 0,
      charCount: 0,
      extension: "",
      languageGuess: "Unknown",
      symbolCount: 0,
      topSymbols: [],
      error: `File not found: ${clean}`
    };
  }
  const ext = clean.includes(".") ? clean.split(".").pop()?.toLowerCase() ?? "" : "";
  const symbols = extractFileSymbols(clean, content);
  return {
    ok: true,
    path: clean,
    exists: true,
    lineCount: content.split("\n").length,
    byteSize: Buffer.byteLength(content, "utf8"),
    charCount: content.length,
    extension: ext,
    languageGuess: guessLanguageFromExtension(ext),
    symbolCount: symbols.length,
    topSymbols: symbols.slice(0, 30).map((s) => ({ name: s.name, kind: s.kind, line: s.line }))
  };
}
function searchSymbolsInWorkspace(fileMap, query = "", fileExtensionFilter) {
  const q = query.trim().toLowerCase();
  const extFilter = (fileExtensionFilter || "").split(",").map((e) => e.trim().toLowerCase().replace(/^\*/, "").replace(/^\./, "")).filter(Boolean);
  const matched = [];
  for (const filePath of Array.from(fileMap.keys()).sort()) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes(".") ? filePath.split(".").pop()?.toLowerCase() ?? "" : "";
      if (!extFilter.includes(ext)) continue;
    }
    const syms = extractFileSymbols(filePath, fileMap.get(filePath) ?? "");
    for (const sym of syms) {
      if (!q || sym.name.toLowerCase().includes(q) || sym.signature.toLowerCase().includes(q)) {
        matched.push(sym);
      }
    }
  }
  return {
    symbols: matched.slice(0, 100),
    totalMatched: matched.length
  };
}
function findSymbolReferences(fileMap, symbolName, fileExtensionFilter) {
  const cleanSym = symbolName.trim();
  if (!cleanSym) {
    return { references: [], totalMatched: 0, error: "symbol_name cannot be empty." };
  }
  const escaped = cleanSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const wordRegex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`);
  const extFilter = (fileExtensionFilter || "").split(",").map((e) => e.trim().toLowerCase().replace(/^\*/, "").replace(/^\./, "")).filter(Boolean);
  const refs = [];
  let total = 0;
  for (const filePath of Array.from(fileMap.keys()).sort()) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (extFilter.length > 0) {
      const ext = filePath.includes(".") ? filePath.split(".").pop()?.toLowerCase() ?? "" : "";
      if (!extFilter.includes(ext)) continue;
    }
    const content = fileMap.get(filePath) ?? "";
    const defLines = new Set(
      extractFileSymbols(filePath, content).filter((s) => s.name === cleanSym).map((s) => s.line)
    );
    const lines = content.split("\n");
    for (let i = 0; i < lines.length; i++) {
      if (wordRegex.test(lines[i])) {
        total++;
        if (refs.length < 100) {
          refs.push({
            path: filePath,
            line: i + 1,
            isDefinition: defLines.has(i + 1),
            text: lines[i].trim().slice(0, 220)
          });
        }
      }
    }
  }
  return { references: refs, totalMatched: total };
}
function inspectProjectStructure(fileMap, folders) {
  const keys = Array.from(fileMap.keys()).filter((k) => !isIgnoredWorkspacePath(k)).sort();
  const folderCounts = /* @__PURE__ */ new Map();
  const stacksSet = /* @__PURE__ */ new Set();
  const entryPoints = [];
  const testFiles = [];
  const configFiles = [];
  let packageName;
  let scripts = {};
  let dependencies = [];
  let devDependencies = [];
  for (const k of keys) {
    const top = k.includes("/") ? k.split("/")[0] : "(root)";
    folderCounts.set(top, (folderCounts.get(top) ?? 0) + 1);
    const lower = k.toLowerCase();
    const base = path6.posix.basename(lower);
    if (/^(index|main|app|server|manage)\.(html|ts|tsx|js|jsx|mjs|py|java|c|cpp)$/.test(base) || /^(src|server|app)\/(index|main|app|server)\.(ts|tsx|js|jsx|py)$/.test(lower)) {
      entryPoints.push(k);
    }
    if (/(?:^|\/)(?:tests?|__tests__)\/|(?:\.test\.|\.spec\.|_test\.py$|test_.*\.py$)/.test(lower)) {
      testFiles.push(k);
    }
    if (/^(package\.json|tsconfig\.json|vite\.config\..*|requirements\.txt|pyproject\.toml|pom\.xml|build\.gradle.*|cmakelists\.txt|makefile|\.env\.example|firebase\.json|vercel\.json|netlify\.toml)$/.test(
      base
    )) {
      configFiles.push(k);
    }
    if (lower.endsWith(".ts") || lower.endsWith(".tsx")) stacksSet.add("TypeScript");
    if (lower.endsWith(".py")) stacksSet.add("Python");
    if (lower.endsWith(".java")) stacksSet.add("Java");
    if (/\.(c|cpp|cc|h|hpp)$/.test(lower)) stacksSet.add("C/C++");
    if (lower.endsWith(".html")) stacksSet.add("Web/HTML");
  }
  const pkgRaw = fileMap.get("package.json");
  if (pkgRaw) {
    stacksSet.add("Node.js");
    try {
      const parsed = JSON.parse(pkgRaw);
      if (typeof parsed.name === "string") packageName = parsed.name;
      if (parsed.scripts && typeof parsed.scripts === "object") scripts = parsed.scripts;
      if (parsed.dependencies && typeof parsed.dependencies === "object") {
        dependencies = Object.keys(parsed.dependencies);
      }
      if (parsed.devDependencies && typeof parsed.devDependencies === "object") {
        devDependencies = Object.keys(parsed.devDependencies);
      }
      const allDeps = /* @__PURE__ */ new Set([...dependencies, ...devDependencies]);
      if (allDeps.has("react") || allDeps.has("react-dom")) stacksSet.add("React");
      if (allDeps.has("vite")) stacksSet.add("Vite");
      if (allDeps.has("express")) stacksSet.add("Express");
    } catch {
    }
  }
  if (fileMap.has("requirements.txt") || fileMap.has("pyproject.toml")) {
    stacksSet.add("Python");
  }
  return {
    totalFiles: keys.length,
    totalFolders: new Set(folders.filter((f) => !isIgnoredWorkspacePath(f))).size,
    stacks: Array.from(stacksSet),
    packageName,
    scripts,
    dependencies,
    devDependencies,
    entryPoints: entryPoints.slice(0, 20),
    testFiles: testFiles.slice(0, 25),
    configFiles: configFiles.slice(0, 20),
    topLevelFolders: Array.from(folderCounts.entries()).map(([folder, fileCount]) => ({
      folder,
      fileCount
    }))
  };
}
function insertCodeAtLocation(originalContent, codeToInsert, options) {
  const normalizedOrig = originalContent.replace(/\r\n/g, "\n");
  const normalizedInsert = codeToInsert.replace(/\r\n/g, "\n");
  const lines = normalizedOrig.split("\n");
  const pos = options.position ?? "after";
  if (typeof options.anchorText === "string" && options.anchorText.length > 0) {
    const anchor = options.anchorText.replace(/\r\n/g, "\n");
    const firstIdx = normalizedOrig.indexOf(anchor);
    if (firstIdx === -1) {
      return {
        ok: false,
        error: "anchor_text was not found in the file. Read the target region first to supply a unique anchor."
      };
    }
    const secondIdx = normalizedOrig.indexOf(anchor, firstIdx + 1);
    if (secondIdx !== -1) {
      return {
        ok: false,
        error: "anchor_text matched multiple locations. Provide a longer, unique anchor."
      };
    }
    const beforeAnchor = normalizedOrig.slice(0, firstIdx);
    const afterAnchorStart = firstIdx + anchor.length;
    const anchorStartLine = beforeAnchor.split("\n").length;
    let updatedContent;
    let insertedAtLine;
    if (pos === "before") {
      const needsTrailingNewline = normalizedInsert && !normalizedInsert.endsWith("\n") ? "\n" : "";
      updatedContent = beforeAnchor + normalizedInsert + needsTrailingNewline + normalizedOrig.slice(firstIdx);
      insertedAtLine = anchorStartLine;
    } else {
      const needsLeadingNewline = !normalizedOrig.slice(0, afterAnchorStart).endsWith("\n") && normalizedInsert && !normalizedInsert.startsWith("\n") ? "\n" : "";
      const afterSlice = normalizedOrig.slice(afterAnchorStart);
      const needsTrailingNewline = afterSlice.length > 0 && !afterSlice.startsWith("\n") && !normalizedInsert.endsWith("\n") ? "\n" : "";
      updatedContent = normalizedOrig.slice(0, afterAnchorStart) + needsLeadingNewline + normalizedInsert + needsTrailingNewline + afterSlice;
      insertedAtLine = normalizedOrig.slice(0, afterAnchorStart).split("\n").length + (needsLeadingNewline ? 1 : 0);
    }
    return { ok: true, updatedContent, insertedAtLine };
  }
  if (typeof options.lineNumber === "number" && Number.isFinite(options.lineNumber)) {
    const rawLine = Math.max(1, Math.min(lines.length + 1, Math.floor(options.lineNumber)));
    const insertIdx = pos === "before" ? rawLine - 1 : Math.min(lines.length, rawLine);
    const insertLines = normalizedInsert.split("\n");
    const updatedLines = [...lines.slice(0, insertIdx), ...insertLines, ...lines.slice(insertIdx)];
    return {
      ok: true,
      updatedContent: updatedLines.join("\n"),
      insertedAtLine: insertIdx + 1
    };
  }
  return { ok: false, error: "Provide either anchor_text or line_number to insert_code." };
}
function replaceTextScoped(originalContent, oldText, newText, replaceAll = false) {
  if (!oldText) {
    return { ok: false, error: "old_text cannot be empty." };
  }
  const normalizedOrig = originalContent.replace(/\r\n/g, "\n");
  const normalizedOld = oldText.replace(/\r\n/g, "\n");
  const normalizedNew = newText.replace(/\r\n/g, "\n");
  const firstIdx = normalizedOrig.indexOf(normalizedOld);
  if (firstIdx === -1) {
    return {
      ok: false,
      error: "old_text was not found verbatim in file. Read the section first before replacing."
    };
  }
  if (!replaceAll) {
    const secondIdx = normalizedOrig.indexOf(normalizedOld, firstIdx + 1);
    if (secondIdx !== -1) {
      return {
        ok: false,
        error: "old_text appears multiple times. Include surrounding context or pass replace_all: true."
      };
    }
    return {
      ok: true,
      updatedContent: normalizedOrig.slice(0, firstIdx) + normalizedNew + normalizedOrig.slice(firstIdx + normalizedOld.length),
      replacements: 1
    };
  }
  const parts = normalizedOrig.split(normalizedOld);
  return {
    ok: true,
    updatedContent: parts.join(normalizedNew),
    replacements: parts.length - 1
  };
}
function editSymbolBlock(originalContent, filePath, symbolName, replacementCode) {
  const cleanName = symbolName.trim();
  if (!cleanName) {
    return { ok: false, error: "symbol_name cannot be empty." };
  }
  const normalized = originalContent.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const symbols = extractFileSymbols(filePath, normalized);
  const targetSym = symbols.find((s) => s.name === cleanName);
  if (!targetSym) {
    return {
      ok: false,
      error: `Symbol "${cleanName}" definition not found in ${filePath}. Use search_symbols or read_file to inspect available symbols.`
    };
  }
  const startIdx = targetSym.line - 1;
  const isPython = filePath.toLowerCase().endsWith(".py");
  let endIdx = startIdx;
  if (isPython) {
    const defIndentMatch = lines[startIdx].match(/^(\s*)/);
    const defIndent = defIndentMatch ? defIndentMatch[1].length : 0;
    for (let i = startIdx + 1; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln.trim() || ln.trim().startsWith("#")) {
        continue;
      }
      const indentMatch = ln.match(/^(\s*)/);
      const indent = indentMatch ? indentMatch[1].length : 0;
      if (indent <= defIndent) {
        break;
      }
      endIdx = i;
    }
  } else {
    let braceDepth = 0;
    let sawOpenBrace = false;
    for (let i = startIdx; i < lines.length; i++) {
      const ln = lines[i];
      let inSingle = false;
      let inDouble = false;
      let inBacktick = false;
      let escaped = false;
      for (let c = 0; c < ln.length; c++) {
        const ch = ln[c];
        if (escaped) {
          escaped = false;
          continue;
        }
        if (ch === "\\") {
          escaped = true;
          continue;
        }
        if (!inDouble && !inBacktick && ch === "'") {
          inSingle = !inSingle;
          continue;
        }
        if (!inSingle && !inBacktick && ch === '"') {
          inDouble = !inDouble;
          continue;
        }
        if (!inSingle && !inDouble && ch === "`") {
          inBacktick = !inBacktick;
          continue;
        }
        if (!inSingle && !inDouble && !inBacktick) {
          if (ch === "/" && ln[c + 1] === "/") break;
          if (ch === "{") {
            braceDepth++;
            sawOpenBrace = true;
          } else if (ch === "}") {
            braceDepth--;
          }
        }
      }
      endIdx = i;
      if (sawOpenBrace && braceDepth <= 0) {
        break;
      }
      if (!sawOpenBrace && ln.trim().endsWith(";")) {
        break;
      }
    }
  }
  const replacementLines = replacementCode.replace(/\r\n/g, "\n").split("\n");
  const nextLines = [...lines.slice(0, startIdx), ...replacementLines, ...lines.slice(endIdx + 1)];
  return {
    ok: true,
    updatedContent: nextLines.join("\n"),
    startLine: startIdx + 1,
    endLine: endIdx + 1,
    linesBefore: lines.length,
    linesAfter: nextLines.length
  };
}
function renameSymbolAcrossWorkspace(fileMap, symbolName, newName, targetPaths) {
  const oldSym = symbolName.trim();
  const nextSym = newName.trim();
  if (!oldSym || !nextSym) {
    return { ok: false, updates: [], totalReplacements: 0, error: "Both symbol_name and new_name are required." };
  }
  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nextSym)) {
    return {
      ok: false,
      updates: [],
      totalReplacements: 0,
      error: `Invalid target identifier "${nextSym}".`
    };
  }
  if (oldSym === nextSym) {
    return { ok: true, updates: [], totalReplacements: 0 };
  }
  const escaped = oldSym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`(?<![A-Za-z0-9_$])${escaped}(?![A-Za-z0-9_$])`, "g");
  const allowedTargets = targetPaths && targetPaths.length > 0 ? new Set(targetPaths.map((p) => p.replace(/^\/+/, ""))) : null;
  const updates = [];
  let totalReplacements = 0;
  for (const [filePath, content] of Array.from(fileMap.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
    if (isIgnoredWorkspacePath(filePath)) continue;
    if (allowedTargets && !allowedTargets.has(filePath)) continue;
    let count = 0;
    const updatedContent = content.replace(regex, () => {
      count++;
      return nextSym;
    });
    if (count > 0) {
      updates.push({ path: filePath, updatedContent, replacements: count });
      totalReplacements += count;
    }
  }
  return {
    ok: true,
    updates,
    totalReplacements
  };
}
function stageFreeHostingDeployment(params) {
  const cleanName = (params.projectName || "my-app").toLowerCase().replace(/[^a-z0-9_-]/g, "-");
  const filesToCreate = [];
  const instructions = [];
  let liveUrl = "";
  switch (params.provider) {
    case "hce-live-preview": {
      liveUrl = `/api/preview/${cleanName}/index.html`;
      instructions.push(
        "Your application is immediately hosted on the HCE Live Server.",
        `Access URL: ${liveUrl}`,
        "Supports live hot reload, client-side routing, and integrated AI gateway endpoints."
      );
      break;
    }
    case "github-pages": {
      let owner = "username";
      if (params.repoUrl) {
        const match = params.repoUrl.match(/github\.com[/:]([^/]+)\/([^/.]+)/);
        if (match) owner = match[1];
      }
      liveUrl = `https://${owner}.github.io/${cleanName}/`;
      filesToCreate.push({
        path: ".github/workflows/deploy.yml",
        content: `name: Deploy to GitHub Pages

on:
  push:
    branches: [main, master]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
      - name: Setup Pages
        uses: actions/configure-pages@v4
      - name: Upload artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: '${params.buildOutputDir || "."}'
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
`,
        rationale: "Configure automated free GitHub Pages deployment workflow."
      });
      instructions.push(
        "1. Commit and push code to your GitHub repository main branch.",
        "2. In GitHub, navigate to Settings -> Pages -> Build and deployment -> Source: GitHub Actions.",
        `3. Your website will be live at: ${liveUrl}`
      );
      break;
    }
    case "vercel": {
      liveUrl = `https://${cleanName}.vercel.app`;
      filesToCreate.push({
        path: "vercel.json",
        content: JSON.stringify(
          {
            version: 2,
            rewrites: [{ source: "/(.*)", destination: "/index.html" }]
          },
          null,
          2
        ),
        rationale: "Configure free static SPA hosting and routing on Vercel."
      });
      instructions.push(
        "1. Connect your repository at https://vercel.com/new or run `npx vercel` in the terminal.",
        `2. Free deployment is automatic and published at: ${liveUrl}`
      );
      break;
    }
    case "netlify": {
      liveUrl = `https://${cleanName}.netlify.app`;
      filesToCreate.push({
        path: "netlify.toml",
        content: `[build]
  publish = "${params.buildOutputDir || "."}"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
`,
        rationale: "Configure Netlify free hosting build and SPA routing rules."
      });
      instructions.push(
        "1. Deploy via Netlify Drop (drag & drop folder at https://app.netlify.com/drop) or run `npx netlify deploy --prod`.",
        `2. Your website will be live at: ${liveUrl}`
      );
      break;
    }
    case "cloudflare-pages": {
      liveUrl = `https://${cleanName}.pages.dev`;
      filesToCreate.push({
        path: "wrangler.toml",
        content: `name = "${cleanName}"
compatibility_date = "2024-01-01"
pages_build_output_dir = "${params.buildOutputDir || "."}"
`,
        rationale: "Configure Cloudflare Pages free static deployment configuration."
      });
      instructions.push(
        "1. Connect GitHub repository at Cloudflare Pages dashboard (https://dash.cloudflare.com) or run `npx wrangler pages deploy`.",
        `2. Your website will be live with free global CDN at: ${liveUrl}`
      );
      break;
    }
    case "firebase-hosting": {
      liveUrl = `https://${cleanName}.web.app`;
      filesToCreate.push({
        path: "firebase.json",
        content: JSON.stringify(
          {
            hosting: {
              public: params.buildOutputDir || ".",
              ignore: ["firebase.json", "**/.*", "**/node_modules/**"],
              rewrites: [{ source: "**", destination: "/index.html" }]
            }
          },
          null,
          2
        ),
        rationale: "Configure Firebase Hosting free tier deployment."
      });
      instructions.push(
        "1. Run `npx firebase-tools login` and `npx firebase-tools deploy --only hosting` in the terminal.",
        `2. Your website will be published live at: ${liveUrl}`
      );
      break;
    }
    case "surge": {
      liveUrl = `https://${cleanName}.surge.sh`;
      instructions.push(
        `1. Run \`npx surge ${params.buildOutputDir || "."} ${cleanName}.surge.sh\` in the terminal.`,
        `2. Instant free static hosting live at: ${liveUrl}`
      );
      break;
    }
    case "render": {
      liveUrl = `https://${cleanName}.onrender.com`;
      filesToCreate.push({
        path: "render.yaml",
        content: `services:
  - type: web
    name: ${cleanName}
    env: static
    staticPublishPath: ${params.buildOutputDir || "."}
`,
        rationale: "Configure free static site deployment on Render."
      });
      instructions.push(
        "1. Connect your repository at https://dashboard.render.com.",
        `2. Automatic deployment will publish your site at: ${liveUrl}`
      );
      break;
    }
  }
  return {
    ok: true,
    provider: params.provider,
    liveUrl,
    previewUrl: `/api/preview/${cleanName}/index.html`,
    filesToCreate,
    instructions,
    message: `Free hosting configured for ${params.provider}. Live website link: ${liveUrl}`
  };
}

// server/projectVerifier.ts
var execFileAsync5 = promisify5(execFile5);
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
  const structure = inspectProjectStructure(merged, params.folders);
  const detectedStacks = structure.stacks;
  const tempDir = await fs6.mkdtemp(path7.join(os6.tmpdir(), "hce-verify-"));
  try {
    const pyFiles = [];
    const cFiles = [];
    const cppFiles = [];
    const javaFiles = [];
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
          const dest = resolveConfinedWorkspacePath(tempDir, path7.basename(safeRelPath));
          await fs6.writeFile(dest, content, "utf8");
          const nodeResolved = await resolveExecutable("node");
          if (nodeResolved) {
            try {
              const nodeSpec = await buildSafeSpawnCommand(nodeResolved, ["--check", dest]);
              await execFileAsync5(nodeSpec.command, nodeSpec.args, {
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
        await fs6.mkdir(path7.dirname(dest), { recursive: true });
        await fs6.writeFile(dest, content, "utf8");
        pyFiles.push(dest);
      } else if (lower.endsWith(".html") || lower.endsWith(".htm")) {
        const htmlDir = path7.posix.dirname(safeRelPath);
        const assetAttrRegex = /<(?:script\b[^>]*\bsrc|link\b[^>]*\bhref)=["']([^"']+)["']/gi;
        let assetMatch;
        while ((assetMatch = assetAttrRegex.exec(content)) !== null) {
          const ref = assetMatch[1].trim();
          if (!ref || ref.startsWith("http://") || ref.startsWith("https://") || ref.startsWith("//") || ref.startsWith("data:") || ref.startsWith("#") || ref.startsWith("/api/")) {
            continue;
          }
          const cleanRef = ref.split("?")[0].split("#")[0];
          const resolved = cleanRef.startsWith("/") ? cleanRef.replace(/^\/+/, "") : path7.posix.normalize(htmlDir === "." ? cleanRef : path7.posix.join(htmlDir, cleanRef));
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
      } else if (lower.endsWith(".css")) {
        let depth = 0;
        for (let ci = 0; ci < content.length; ci++) {
          const ch = content[ci];
          if (ch === "{") depth++;
          else if (ch === "}") depth--;
          if (depth < 0) {
            errors.push(`${safeRelPath}: Unmatched closing '}' in CSS stylesheet.`);
            break;
          }
        }
        if (depth > 0) {
          errors.push(`${safeRelPath}: Unclosed '{' block in CSS stylesheet.`);
        }
      } else if (lower.endsWith(".c")) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs6.mkdir(path7.dirname(dest), { recursive: true });
        await fs6.writeFile(dest, content, "utf8");
        cFiles.push(dest);
      } else if (lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".cxx")) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs6.mkdir(path7.dirname(dest), { recursive: true });
        await fs6.writeFile(dest, content, "utf8");
        cppFiles.push(dest);
      } else if (lower.endsWith(".java")) {
        const dest = resolveConfinedWorkspacePath(tempDir, safeRelPath);
        await fs6.mkdir(path7.dirname(dest), { recursive: true });
        await fs6.writeFile(dest, content, "utf8");
        javaFiles.push(dest);
      }
    }
    if (pyFiles.length > 0) {
      const pyResolved = await resolveExecutable("python3");
      if (pyResolved) {
        for (const pyPath of pyFiles.slice(0, 20)) {
          try {
            const pySpec = await buildSafeSpawnCommand(pyResolved, ["-m", "py_compile", pyPath]);
            await execFileAsync5(pySpec.command, pySpec.args, {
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
    if (cFiles.length > 0) {
      const gccResolved = await resolveExecutable("gcc");
      if (gccResolved) {
        for (const cPath of cFiles.slice(0, 12)) {
          try {
            const spec = await buildSafeSpawnCommand(gccResolved, ["-fsyntax-only", cPath]);
            await execFileAsync5(spec.command, spec.args, {
              timeout: 8e3,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir)
            });
          } catch (err) {
            const msg = err.stderr || String(err);
            errors.push(`C syntax check error: ${msg.trim()}`);
          }
        }
      }
    }
    if (cppFiles.length > 0) {
      const gppResolved = await resolveExecutable("g++");
      if (gppResolved) {
        for (const cppPath of cppFiles.slice(0, 12)) {
          try {
            const spec = await buildSafeSpawnCommand(gppResolved, ["-fsyntax-only", cppPath]);
            await execFileAsync5(spec.command, spec.args, {
              timeout: 8e3,
              windowsHide: true,
              env: buildSanitizedChildEnv(tempDir)
            });
          } catch (err) {
            const msg = err.stderr || String(err);
            errors.push(`C++ syntax check error: ${msg.trim()}`);
          }
        }
      }
    }
    if (javaFiles.length > 0) {
      const javacResolved = await resolveExecutable("javac");
      if (javacResolved) {
        try {
          const outDir = path7.join(tempDir, ".javac-out");
          await fs6.mkdir(outDir, { recursive: true });
          const spec = await buildSafeSpawnCommand(javacResolved, ["-d", outDir, ...javaFiles.slice(0, 15)]);
          await execFileAsync5(spec.command, spec.args, {
            timeout: 12e3,
            windowsHide: true,
            env: buildSanitizedChildEnv(tempDir)
          });
        } catch (err) {
          const msg = err.stderr || String(err);
          errors.push(`Java compile error: ${msg.trim()}`);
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
          sessionId: params.sandboxSessionId || `verify-${Date.now()}`,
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
      detectedStacks,
      commandOutput,
      commandExitCode
    };
  } finally {
    await fs6.rm(tempDir, { recursive: true, force: true }).catch(() => void 0);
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

// server/uiSnapshot.ts
import { execFile as execFile6 } from "node:child_process";
import crypto4 from "node:crypto";
import fs7 from "node:fs/promises";
import { createRequire as createRequire2 } from "node:module";
import os7 from "node:os";
import path8 from "node:path";
import { promisify as promisify6 } from "node:util";
var execFileAsync6 = promisify6(execFile6);
var nodeRequire = createRequire2(import.meta.url);
function getChromeCandidates(platform = process.platform, env = process.env) {
  const explicit = env.CHROME_PATH?.trim() || "";
  if (platform === "win32") {
    const programFiles = env.ProgramFiles || env.ProgramW6432 || "C:\\Program Files";
    const programFilesX86 = env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localAppData = env.LOCALAPPDATA || "";
    return [
      explicit,
      localAppData ? path8.win32.join(localAppData, "Google", "Chrome", "Application", "chrome.exe") : "",
      path8.win32.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      path8.win32.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
      path8.win32.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
      path8.win32.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
      localAppData ? path8.win32.join(localAppData, "Chromium", "Application", "chrome.exe") : ""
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
  const id = crypto4.randomBytes(12).toString("hex");
  const token = crypto4.randomBytes(16).toString("hex");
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
  return crypto4.timingSafeEqual(a, b);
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
      await fs7.access(candidate);
      return candidate;
    } catch {
    }
  }
  return null;
}
var cachedPlaywrightCore;
async function loadPlaywrightCore() {
  if (cachedPlaywrightCore !== void 0) return cachedPlaywrightCore;
  const candidates = [
    "playwright-core",
    "playwright",
    "/usr/local/share/bun-global/node_modules/playwright-core/index.js"
  ];
  for (const modPath of candidates) {
    try {
      const mod = nodeRequire(modPath);
      if (mod?.chromium?.launch) {
        cachedPlaywrightCore = mod;
        return mod;
      }
    } catch {
    }
  }
  cachedPlaywrightCore = null;
  return null;
}
var activeScreenshots = /* @__PURE__ */ new Map();
var MAX_STORED_SCREENSHOTS = 60;
var SCREENSHOT_TTL_MS = 30 * 60 * 1e3;
function serializeScreenshotArtifact(art) {
  const { pngBuffer: _omitted, ...meta } = art;
  return meta;
}
function registerCapturedScreenshot(params) {
  const cutoff = Date.now() - SCREENSHOT_TTL_MS;
  for (const [id, art] of activeScreenshots.entries()) {
    if (Date.parse(art.capturedAt) < cutoff) {
      activeScreenshots.delete(id);
    }
  }
  while (activeScreenshots.size >= MAX_STORED_SCREENSHOTS) {
    const oldest = activeScreenshots.keys().next().value;
    if (!oldest) break;
    activeScreenshots.delete(oldest);
  }
  const shotId = `shot-${crypto4.randomBytes(8).toString("hex")}`;
  const token = issueScopedToken(
    {
      typ: "screenshot",
      sid: params.ownerSid,
      shotId
    },
    SCREENSHOT_TTL_MS
  );
  const url = `/api/agent/screenshots/${shotId}?token=${encodeURIComponent(token)}`;
  const artifact = {
    shotId,
    ownerSid: params.ownerSid,
    url,
    targetUrl: params.targetUrl,
    label: params.label,
    viewportLabel: params.viewportLabel,
    width: params.width,
    height: params.height,
    fullPage: params.fullPage,
    entryPath: params.entryPath,
    capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
    previousShotId: params.previousShotId,
    telemetry: params.telemetry,
    visionInspection: params.visionInspection,
    pngBuffer: params.pngBuffer
  };
  activeScreenshots.set(shotId, artifact);
  return artifact;
}
function getCapturedScreenshot(shotId) {
  return activeScreenshots.get(shotId);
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
function buildEmptyTelemetry(mode) {
  return {
    mode,
    documentTitle: "",
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    scrollWidth: 0,
    clientWidth: 0,
    horizontalOverflowPx: 0,
    hasHorizontalOverflow: false,
    overlappingElements: [],
    clippedTextCount: 0,
    brokenImages: [],
    missingAltImages: 0,
    emptySections: 0
  };
}
async function collectLiveDomTelemetry(page) {
  const script = `(() => {
    var docEl = document.documentElement;
    var scrollWidth = Math.max(docEl ? docEl.scrollWidth : 0, document.body ? document.body.scrollWidth : 0);
    var clientWidth = (docEl && docEl.clientWidth) || window.innerWidth || 0;
    var horizontalOverflowPx = Math.max(0, scrollWidth - clientWidth);

    var brokenImages = [];
    var missingAltImages = 0;
    var imgs = Array.from(document.querySelectorAll('img'));
    for (var ii = 0; ii < imgs.length; ii++) {
      var img = imgs[ii];
      var style = window.getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      if (img.complete && img.naturalWidth === 0) {
        brokenImages.push(img.getAttribute('src') || '<img>');
      }
      if (!img.hasAttribute('alt') && img.getAttribute('aria-hidden') !== 'true') {
        missingAltImages++;
      }
    }

    var clippedTextCount = 0;
    var textEls = Array.from(document.querySelectorAll('h1,h2,h3,h4,p,span,a,button,label,div'));
    for (var ti = 0; ti < textEls.length; ti++) {
      var el = textEls[ti];
      var st = window.getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      if (
        (st.overflowX === 'hidden' || st.overflowX === 'clip') &&
        el.clientWidth > 0 &&
        el.scrollWidth > el.clientWidth + 6 &&
        el.childElementCount === 0 &&
        (el.textContent || '').trim().length > 0
      ) {
        clippedTextCount++;
      }
    }

    var emptySections = 0;
    var secs = Array.from(document.querySelectorAll('main,section,article'));
    for (var si = 0; si < secs.length; si++) {
      var sec = secs[si];
      var stSec = window.getComputedStyle(sec);
      if (stSec.display === 'none' || stSec.visibility === 'hidden') continue;
      var rectSec = sec.getBoundingClientRect();
      var hasMedia = sec.querySelector('img,svg,canvas,video,input,textarea,button,table') !== null;
      if (!hasMedia && !(sec.textContent || '').trim() && rectSec.height >= 0) {
        emptySections++;
      }
    }

    function describeEl(el) {
      var tag = el.tagName.toLowerCase();
      var id = el.id ? '#' + el.id : '';
      var cls =
        typeof el.className === 'string' && el.className.trim()
          ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.')
          : '';
      return tag + id + cls;
    }

    var allCandidates = Array.from(
      document.querySelectorAll('h1,h2,h3,button,a,input,select,textarea,nav,header,section,[data-overlap-check]')
    );
    var candidates = [];
    for (var ci = 0; ci < allCandidates.length && candidates.length < 80; ci++) {
      var cand = allCandidates[ci];
      var stCand = window.getComputedStyle(cand);
      if (stCand.display === 'none' || stCand.visibility === 'hidden' || Number(stCand.opacity) === 0) {
        continue;
      }
      var rCand = cand.getBoundingClientRect();
      if (rCand.width > 8 && rCand.height > 8) {
        candidates.push(cand);
      }
    }

    var overlappingElements = [];
    for (var i = 0; i < candidates.length && overlappingElements.length < 8; i++) {
      var elA = candidates[i];
      var rA = elA.getBoundingClientRect();
      var stA = window.getComputedStyle(elA);
      for (var j = i + 1; j < candidates.length && overlappingElements.length < 8; j++) {
        var elB = candidates[j];
        if (elA.contains(elB) || elB.contains(elA)) continue;
        var stB = window.getComputedStyle(elB);
        if ((stA.position === 'fixed' || stB.position === 'fixed') && stA.position !== stB.position) {
          continue;
        }
        var rB = elB.getBoundingClientRect();
        var overlapX = Math.min(rA.right, rB.right) - Math.max(rA.left, rB.left);
        var overlapY = Math.min(rA.bottom, rB.bottom) - Math.max(rA.top, rB.top);
        if (overlapX > 8 && overlapY > 8) {
          overlappingElements.push({
            a: describeEl(elA),
            b: describeEl(elB),
            overlapPx: Math.round(overlapX * overlapY)
          });
        }
      }
    }

    return {
      documentTitle: document.title || '',
      scrollWidth: scrollWidth,
      clientWidth: clientWidth,
      horizontalOverflowPx: horizontalOverflowPx,
      hasHorizontalOverflow: horizontalOverflowPx > 2,
      overlappingElements: overlappingElements,
      clippedTextCount: clippedTextCount,
      brokenImages: brokenImages,
      missingAltImages: missingAltImages,
      emptySections: emptySections
    };
  })()`;
  return page.evaluate(script);
}
function deriveTelemetryDefects(telemetry) {
  const defects = [];
  if (telemetry.pageErrors.length > 0) {
    defects.push(`Uncaught page error(s): ${telemetry.pageErrors.slice(0, 3).join("; ")}`);
  }
  if (telemetry.consoleErrors.length > 0) {
    defects.push(`Console error(s): ${telemetry.consoleErrors.slice(0, 3).join("; ")}`);
  }
  if (telemetry.failedRequests.length > 0) {
    defects.push(`Failed resource request(s): ${telemetry.failedRequests.slice(0, 3).join("; ")}`);
  }
  if (telemetry.hasHorizontalOverflow) {
    defects.push(
      `Horizontal overflow detected (${telemetry.horizontalOverflowPx}px excess width: scrollWidth ${telemetry.scrollWidth}px > viewport ${telemetry.clientWidth}px).`
    );
  }
  if (telemetry.overlappingElements.length > 0) {
    const sample = telemetry.overlappingElements.slice(0, 3).map((o) => `${o.a} overlaps ${o.b}`).join(", ");
    defects.push(`Overlapping UI elements detected: ${sample}.`);
  }
  if (telemetry.brokenImages.length > 0) {
    defects.push(`Broken images detected (${telemetry.brokenImages.slice(0, 3).join(", ")}).`);
  }
  if (telemetry.clippedTextCount > 0) {
    defects.push(`${telemetry.clippedTextCount} text element(s) appear horizontally clipped inside overflow:hidden containers.`);
  }
  return defects;
}
async function captureSingleWithPlaywrightBrowser(browser, params) {
  const context = await browser.newContext({
    viewport: { width: params.width, height: params.height }
  });
  const telemetry = buildEmptyTelemetry("playwright");
  try {
    const page = await context.newPage();
    page.on("console", (msg) => {
      const m = msg;
      if (m.type?.() === "error") {
        const text = (m.text?.() || "").trim();
        if (text && !text.includes("favicon.ico")) {
          telemetry.consoleErrors.push(text.slice(0, 300));
        }
      }
    });
    page.on("pageerror", (err) => {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg) telemetry.pageErrors.push(msg.slice(0, 300));
    });
    page.on("requestfailed", (req) => {
      const r = req;
      const u = r.url?.() || "";
      if (u && !u.endsWith("/favicon.ico")) {
        telemetry.failedRequests.push(`${u} (${r.failure?.()?.errorText || "failed"})`);
      }
    });
    page.on("response", (res) => {
      const resp = res;
      const st = resp.status?.() ?? 200;
      const u = resp.url?.() || "";
      if (st >= 400 && u && !u.endsWith("/favicon.ico")) {
        telemetry.failedRequests.push(`HTTP ${st} on ${u}`);
      }
    });
    await page.goto(params.targetUrl, { waitUntil: "domcontentloaded", timeout: 15e3 });
    if (params.waitForSelector) {
      await page.waitForSelector(params.waitForSelector, { timeout: 5e3 }).catch(() => void 0);
    }
    await page.waitForTimeout(350);
    const domAudit = await collectLiveDomTelemetry(page);
    Object.assign(telemetry, domAudit);
    const pngBuffer = await page.screenshot({
      fullPage: params.fullPage,
      type: "png"
    });
    const artifact = registerCapturedScreenshot({
      ownerSid: params.ownerSid,
      targetUrl: params.targetUrl,
      label: params.label,
      viewportLabel: params.viewportLabel,
      width: params.width,
      height: params.height,
      fullPage: params.fullPage,
      entryPath: params.entryPath,
      previousShotId: params.previousShotId,
      telemetry,
      pngBuffer
    });
    return {
      captured: true,
      artifact,
      pngBuffer,
      entryPath: params.entryPath,
      width: params.width,
      height: params.height,
      telemetry,
      layoutAudit: params.layoutAudit
    };
  } catch (err) {
    return {
      captured: false,
      entryPath: params.entryPath,
      width: params.width,
      height: params.height,
      telemetry,
      layoutAudit: params.layoutAudit,
      error: err instanceof Error ? err.message : String(err)
    };
  } finally {
    await context.close().catch(() => void 0);
  }
}
async function captureApplicationScreenshot(params) {
  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));
  const viewportLabel = params.viewportLabel || (width <= 480 ? "mobile" : width <= 900 ? "tablet" : "desktop");
  const fullPage = Boolean(params.fullPage);
  let resolvedEntry = params.entryPath?.replace(/^\/+/, "") || "index.html";
  let layoutAudit = {
    hasTitle: true,
    hasLangAttr: true,
    hasViewportMeta: true,
    hasMainHeading: true,
    scriptErrorsRisk: []
  };
  let snapSessionId = null;
  let effectiveUrl = params.targetUrl?.trim() || "";
  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry("cli-fallback"),
        layoutAudit,
        error: "Provide either a live targetUrl (from launch_application) or workspace filesMap + serverPort."
      };
    }
    const candidates = [
      params.entryPath?.replace(/^\/+/, ""),
      "dist/index.html",
      "index.html",
      "public/index.html",
      "web/index.html",
      "src/index.html"
    ].filter((x) => Boolean(x));
    resolvedEntry = candidates.find((c) => params.filesMap.has(c)) || "";
    if (!resolvedEntry) {
      for (const k of params.filesMap.keys()) {
        if (k.toLowerCase().endsWith(".html")) {
          resolvedEntry = k;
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
        telemetry: buildEmptyTelemetry("cli-fallback"),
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
    layoutAudit = auditHtmlAccessibilityAndLayout(params.filesMap.get(resolvedEntry) ?? "");
    const checked = validateWorkspaceRelativePath(resolvedEntry);
    if (!checked.ok) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry("cli-fallback"),
        layoutAudit,
        error: checked.error
      };
    }
    const snap = registerSnapshotSession(params.filesMap);
    snapSessionId = snap.id;
    const encodedEntry = checked.path.split("/").map(encodeURIComponent).join("/");
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${encodedEntry}?st=${encodeURIComponent(snap.token)}`;
  }
  const label = params.label?.trim() || `${viewportLabel} (${width}x${height})`;
  const browserBin = await findHeadlessBrowserBinary();
  const pw = await loadPlaywrightCore();
  try {
    if (pw?.chromium && browserBin) {
      const browser = await pw.chromium.launch({
        executablePath: browserBin,
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
      });
      try {
        return await captureSingleWithPlaywrightBrowser(browser, {
          ownerSid: params.ownerSid,
          targetUrl: effectiveUrl,
          entryPath: resolvedEntry,
          label,
          viewportLabel,
          width,
          height,
          fullPage,
          previousShotId: params.previousShotId,
          waitForSelector: params.waitForSelector,
          layoutAudit
        });
      } finally {
        await browser.close().catch(() => void 0);
      }
    }
    if (!browserBin) {
      return {
        captured: false,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry: buildEmptyTelemetry("cli-fallback"),
        layoutAudit,
        error: "Headless Chromium binary not available on host."
      };
    }
    const outPng = path8.join(os7.tmpdir(), `hce-cli-shot-${crypto4.randomBytes(8).toString("hex")}.png`);
    try {
      await execFileAsync6(
        browserBin,
        [
          "--headless",
          "--no-sandbox",
          "--disable-gpu",
          "--virtual-time-budget=2500",
          `--window-size=${width},${height}`,
          `--screenshot=${outPng}`,
          effectiveUrl
        ],
        {
          timeout: 15e3,
          env: buildSanitizedChildEnv(os7.tmpdir())
        }
      );
      const pngBuffer = await fs7.readFile(outPng);
      const telemetry = buildEmptyTelemetry("cli-fallback");
      const artifact = registerCapturedScreenshot({
        ownerSid: params.ownerSid,
        targetUrl: effectiveUrl,
        label,
        viewportLabel,
        width,
        height,
        fullPage: false,
        entryPath: resolvedEntry,
        previousShotId: params.previousShotId,
        telemetry,
        pngBuffer
      });
      return {
        captured: true,
        artifact,
        pngBuffer,
        entryPath: resolvedEntry,
        width,
        height,
        telemetry,
        layoutAudit
      };
    } finally {
      await fs7.rm(outPng, { force: true }).catch(() => void 0);
    }
  } finally {
    if (snapSessionId) {
      activeSnapshots.delete(snapSessionId);
    }
  }
}
async function captureResponsiveSuite(params) {
  const presets = [
    { label: "desktop", width: 1440, height: 900 },
    { label: "tablet", width: 768, height: 1024 },
    { label: "mobile", width: 390, height: 844 }
  ];
  const pw = await loadPlaywrightCore();
  const browserBin = await findHeadlessBrowserBinary();
  let snapId = null;
  let effectiveUrl = params.targetUrl?.trim() || "";
  let resolvedEntry = params.entryPath?.replace(/^\/+/, "") || "index.html";
  let layoutAudit = {
    hasTitle: true,
    hasLangAttr: true,
    hasViewportMeta: true,
    hasMainHeading: true,
    scriptErrorsRisk: []
  };
  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return {
        ok: false,
        captures: [],
        error: "Provide targetUrl or filesMap + serverPort for responsive screenshot suite."
      };
    }
    const candidates = [resolvedEntry, "dist/index.html", "index.html", "public/index.html", "web/index.html"].filter(Boolean);
    resolvedEntry = candidates.find((c) => params.filesMap.has(c)) || "";
    if (!resolvedEntry) {
      return { ok: false, captures: [], error: "No HTML entry file found in workspace." };
    }
    layoutAudit = auditHtmlAccessibilityAndLayout(params.filesMap.get(resolvedEntry) ?? "");
    const snap = registerSnapshotSession(params.filesMap);
    snapId = snap.id;
    const encoded = resolvedEntry.split("/").map(encodeURIComponent).join("/");
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${encoded}?st=${encodeURIComponent(snap.token)}`;
  }
  try {
    if (pw?.chromium && browserBin) {
      const browser = await pw.chromium.launch({
        executablePath: browserBin,
        headless: true,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
      });
      try {
        const captures2 = [];
        for (const preset of presets) {
          const prefix = params.labelPrefix ? `${params.labelPrefix} \u2014 ` : "";
          const res = await captureSingleWithPlaywrightBrowser(browser, {
            ownerSid: params.ownerSid,
            targetUrl: effectiveUrl,
            entryPath: resolvedEntry,
            label: `${prefix}${preset.label} (${preset.width}x${preset.height})`,
            viewportLabel: preset.label,
            width: preset.width,
            height: preset.height,
            fullPage: Boolean(params.fullPage),
            layoutAudit
          });
          captures2.push(res);
        }
        return { ok: captures2.some((c) => c.captured), captures: captures2 };
      } finally {
        await browser.close().catch(() => void 0);
      }
    }
    const captures = [];
    for (const preset of presets) {
      const res = await captureApplicationScreenshot({
        ownerSid: params.ownerSid,
        targetUrl: effectiveUrl,
        entryPath: resolvedEntry,
        viewportWidth: preset.width,
        viewportHeight: preset.height,
        viewportLabel: preset.label,
        fullPage: Boolean(params.fullPage),
        label: `${params.labelPrefix ? `${params.labelPrefix} \u2014 ` : ""}${preset.label} (${preset.width}x${preset.height})`
      });
      captures.push(res);
    }
    return { ok: captures.some((c) => c.captured), captures };
  } finally {
    if (snapId) activeSnapshots.delete(snapId);
  }
}
async function inspectPageElement(params) {
  const pw = await loadPlaywrightCore();
  const browserBin = await findHeadlessBrowserBinary();
  if (!pw?.chromium || !browserBin) {
    return { ok: false, error: "Playwright Chromium is required to inspect live computed DOM elements." };
  }
  let snapId = null;
  let effectiveUrl = params.targetUrl?.trim() || "";
  if (!effectiveUrl) {
    if (!params.filesMap || !params.serverPort) {
      return { ok: false, error: "Provide targetUrl or workspace filesMap + serverPort." };
    }
    const candidates = [params.entryPath?.replace(/^\/+/, ""), "dist/index.html", "index.html", "public/index.html"].filter(
      (x) => Boolean(x)
    );
    const entry = candidates.find((c) => params.filesMap.has(c));
    if (!entry) return { ok: false, error: "No HTML entry file found in workspace." };
    const snap = registerSnapshotSession(params.filesMap);
    snapId = snap.id;
    effectiveUrl = `http://127.0.0.1:${params.serverPort}/api/preview-snap/${snap.id}/${entry.split("/").map(encodeURIComponent).join("/")}?st=${encodeURIComponent(snap.token)}`;
  }
  const width = Math.max(320, Math.min(1920, Math.floor(params.viewportWidth || 1280)));
  const height = Math.max(480, Math.min(1440, Math.floor(params.viewportHeight || 800)));
  const browser = await pw.chromium.launch({
    executablePath: browserBin,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--disable-gpu"]
  });
  try {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const page = await ctx.newPage();
    await page.goto(effectiveUrl, { waitUntil: "domcontentloaded", timeout: 15e3 });
    await page.waitForTimeout(250);
    const elemScript = `(() => {
      var sel = ${JSON.stringify(params.selector)};
      var nodes = Array.from(document.querySelectorAll(sel));
      var vw = document.documentElement.clientWidth || window.innerWidth;
      return {
        selector: sel,
        foundCount: nodes.length,
        matches: nodes.slice(0, 8).map(function(el) {
          var r = el.getBoundingClientRect();
          var st = window.getComputedStyle(el);
          return {
            tagName: el.tagName.toLowerCase(),
            text: (el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 140),
            visible:
              st.display !== 'none' &&
              st.visibility !== 'hidden' &&
              Number(st.opacity) > 0 &&
              r.width > 0 &&
              r.height > 0,
            rect: {
              x: Math.round(r.x),
              y: Math.round(r.y),
              width: Math.round(r.width),
              height: Math.round(r.height)
            },
            overflowsViewport: r.right > vw + 2 || r.left < -2,
            styles: {
              display: st.display,
              visibility: st.visibility,
              opacity: st.opacity,
              color: st.color,
              backgroundColor: st.backgroundColor,
              fontSize: st.fontSize,
              padding: st.padding,
              overflowX: st.overflowX,
              overflowY: st.overflowY
            }
          };
        })
      };
    })()`;
    const info = await page.evaluate(elemScript);
    await ctx.close().catch(() => void 0);
    return { ok: true, info };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await browser.close().catch(() => void 0);
    if (snapId) activeSnapshots.delete(snapId);
  }
}
async function inspectScreenshotWithVision(params) {
  const artifact = getCapturedScreenshot(params.shotId);
  if (!artifact || artifact.ownerSid !== params.ownerSid) {
    return {
      ok: false,
      inspection: {
        inspected: false,
        verdict: "inspection_unavailable",
        summary: `Screenshot "${params.shotId}" was not found or expired for this session.`,
        defects: [`Screenshot "${params.shotId}" missing.`],
        recommendedFixes: []
      }
    };
  }
  const telemetryDefects = deriveTelemetryDefects(artifact.telemetry);
  if (!params.aiClient) {
    const inspection = {
      inspected: false,
      verdict: telemetryDefects.length > 0 ? "defects_found" : "inspection_unavailable",
      summary: telemetryDefects.length > 0 ? `DOM/browser telemetry detected ${telemetryDefects.length} issue(s); Gemini vision inspection is unavailable because GEMINI_API_KEY is not configured.` : "Screenshot PNG and DOM telemetry captured, but multimodal Gemini vision inspection requires GEMINI_API_KEY.",
      defects: telemetryDefects,
      recommendedFixes: telemetryDefects.length > 0 ? ["Resolve the detected DOM overflow/console/overlap issues and recapture."] : []
    };
    artifact.visionInspection = inspection;
    return {
      ok: false,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer
    };
  }
  const promptText = [
    `Inspect this captured application UI screenshot (${artifact.viewportLabel}, ${artifact.width}x${artifact.height}, entry: ${artifact.entryPath}).`,
    params.question ? `Focus question: ${params.question}` : "",
    `Live DOM telemetry observed: horizontalOverflowPx=${artifact.telemetry.horizontalOverflowPx}, overlaps=${artifact.telemetry.overlappingElements.length}, consoleErrors=${artifact.telemetry.consoleErrors.length}, pageErrors=${artifact.telemetry.pageErrors.length}, brokenImages=${artifact.telemetry.brokenImages.length}.`,
    "Critique layout hierarchy, alignment, contrast/readability, overlapping or clipped elements, spacing, responsiveness, and broken states.",
    'Respond ONLY as valid JSON: {"verdict":"passed"|"defects_found","summary":"concise objective visual assessment","defects":["specific visual defect if any"],"recommendedFixes":["concrete fix"]}.'
  ].filter(Boolean).join("\n");
  const parts = [
    { text: promptText },
    {
      inlineData: {
        mimeType: "image/png",
        data: artifact.pngBuffer.toString("base64")
      }
    }
  ];
  try {
    const res = await generateWithModelFallback({
      generateContent: (p) => params.aiClient.models.generateContent(p),
      contents: [{ role: "user", parts }],
      systemInstruction: "You are a strict UI visual QA engineer. Describe only what is visibly rendered in the PNG screenshot and DOM telemetry.",
      tools: void 0,
      reasoning: "fast",
      mode: "ask",
      preferredModelId: params.preferredModelId
    });
    const rawText = (res.response.text ?? "").trim();
    let verdict = telemetryDefects.length > 0 ? "defects_found" : "passed";
    let summary = rawText;
    let defects = [...telemetryDefects];
    let recommendedFixes = [];
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]);
        if (typeof parsed.summary === "string" && parsed.summary.trim()) {
          summary = parsed.summary.trim();
        }
        if (Array.isArray(parsed.defects)) {
          for (const d of parsed.defects) {
            if (typeof d === "string" && d.trim() && !defects.includes(d.trim())) {
              defects.push(d.trim());
            }
          }
        }
        if (Array.isArray(parsed.recommendedFixes)) {
          recommendedFixes = parsed.recommendedFixes.filter((f) => typeof f === "string" && f.trim().length > 0);
        }
        verdict = parsed.verdict === "defects_found" || defects.length > 0 ? "defects_found" : "passed";
      } catch {
      }
    }
    const inspection = {
      inspected: true,
      verdict,
      summary,
      defects,
      recommendedFixes,
      modelUsed: res.model.label
    };
    artifact.visionInspection = inspection;
    return {
      ok: true,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer
    };
  } catch (err) {
    const inspection = {
      inspected: false,
      verdict: telemetryDefects.length > 0 ? "defects_found" : "inspection_unavailable",
      summary: `Vision model call failed (${err instanceof Error ? err.message : String(err)}). DOM telemetry is attached.`,
      defects: telemetryDefects,
      recommendedFixes: []
    };
    artifact.visionInspection = inspection;
    return {
      ok: false,
      artifact: serializeScreenshotArtifact(artifact),
      inspection,
      pngBuffer: artifact.pngBuffer
    };
  }
}
async function compareScreenshotsWithVision(params) {
  const before = getCapturedScreenshot(params.beforeShotId);
  const after = getCapturedScreenshot(params.afterShotId);
  if (!before || before.ownerSid !== params.ownerSid || !after || after.ownerSid !== params.ownerSid) {
    return {
      ok: false,
      improved: false,
      summary: "One or both screenshots were not found for this session.",
      remainingDefects: ["Missing screenshot artifact for comparison."],
      telemetryDelta: {
        overflowBeforePx: 0,
        overflowAfterPx: 0,
        errorsBefore: 0,
        errorsAfter: 0,
        overlapsBefore: 0,
        overlapsAfter: 0
      }
    };
  }
  after.previousShotId = before.shotId;
  const afterDefects = deriveTelemetryDefects(after.telemetry);
  const beforeDefects = deriveTelemetryDefects(before.telemetry);
  const errorsBefore = before.telemetry.consoleErrors.length + before.telemetry.pageErrors.length;
  const errorsAfter = after.telemetry.consoleErrors.length + after.telemetry.pageErrors.length;
  const telemetryDelta = {
    overflowBeforePx: before.telemetry.horizontalOverflowPx,
    overflowAfterPx: after.telemetry.horizontalOverflowPx,
    errorsBefore,
    errorsAfter,
    overlapsBefore: before.telemetry.overlappingElements.length,
    overlapsAfter: after.telemetry.overlappingElements.length
  };
  if (!params.aiClient) {
    const improved = afterDefects.length < beforeDefects.length && afterDefects.length === 0;
    return {
      ok: false,
      improved,
      summary: `DOM comparison: defects changed from ${beforeDefects.length} to ${afterDefects.length}. Multimodal pixel comparison requires GEMINI_API_KEY.`,
      remainingDefects: afterDefects,
      telemetryDelta
    };
  }
  try {
    const res = await generateWithModelFallback({
      generateContent: (p) => params.aiClient.models.generateContent(p),
      contents: [
        {
          role: "user",
          parts: [
            {
              text: [
                "Compare Image 1 (BEFORE fix) vs Image 2 (AFTER fix).",
                params.goal ? `Target improvement: ${params.goal}` : "",
                `Telemetry delta: overflow ${telemetryDelta.overflowBeforePx}px -> ${telemetryDelta.overflowAfterPx}px, errors ${errorsBefore} -> ${errorsAfter}, overlaps ${telemetryDelta.overlapsBefore} -> ${telemetryDelta.overlapsAfter}.`,
                'Respond ONLY as JSON: {"improved":boolean,"summary":"concise comparison","remainingDefects":["any issue still visible"]}.'
              ].filter(Boolean).join("\n")
            },
            { inlineData: { mimeType: "image/png", data: before.pngBuffer.toString("base64") } },
            { inlineData: { mimeType: "image/png", data: after.pngBuffer.toString("base64") } }
          ]
        }
      ],
      systemInstruction: "You are a strict visual regression reviewer comparing before and after PNG screenshots.",
      tools: void 0,
      reasoning: "fast",
      mode: "ask",
      preferredModelId: params.preferredModelId
    });
    const raw = (res.response.text ?? "").trim();
    const match = raw.match(/\{[\s\S]*\}/);
    let improved = afterDefects.length === 0 && afterDefects.length <= beforeDefects.length;
    let summary = raw;
    let remainingDefects = [...afterDefects];
    if (match) {
      try {
        const parsed = JSON.parse(match[0]);
        if (typeof parsed.improved === "boolean") improved = parsed.improved && afterDefects.length === 0;
        if (typeof parsed.summary === "string" && parsed.summary.trim()) summary = parsed.summary.trim();
        if (Array.isArray(parsed.remainingDefects)) {
          for (const d of parsed.remainingDefects) {
            if (typeof d === "string" && d.trim() && !remainingDefects.includes(d.trim())) {
              remainingDefects.push(d.trim());
            }
          }
        }
      } catch {
      }
    }
    after.visionInspection = {
      inspected: true,
      verdict: remainingDefects.length > 0 ? "defects_found" : "passed",
      summary,
      defects: remainingDefects,
      recommendedFixes: [],
      modelUsed: res.model.label
    };
    return {
      ok: true,
      improved,
      summary,
      remainingDefects,
      telemetryDelta
    };
  } catch (err) {
    return {
      ok: false,
      improved: false,
      summary: `Vision comparison failed (${err instanceof Error ? err.message : String(err)}).`,
      remainingDefects: afterDefects,
      telemetryDelta
    };
  }
}

// server/appLauncher.ts
import { spawn as spawn3 } from "node:child_process";
import crypto5 from "node:crypto";
import fs8 from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path9 from "node:path";
var activeAppsById = /* @__PURE__ */ new Map();
var MAX_APP_SESSIONS = 24;
var APP_IDLE_TTL_MS = 20 * 60 * 1e3;
function getMimeType(relPath) {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html; charset=utf-8";
  if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript; charset=utf-8";
  if (lower.endsWith(".css")) return "text/css; charset=utf-8";
  if (lower.endsWith(".json")) return "application/json; charset=utf-8";
  if (lower.endsWith(".svg")) return "image/svg+xml; charset=utf-8";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return "application/octet-stream";
}
async function allocateFreeLocalPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => {
        if (err) reject(err);
        else resolve(port);
      });
    });
  });
}
async function pruneOldLaunchedApps() {
  const cutoff = Date.now() - APP_IDLE_TTL_MS;
  for (const [id, sess] of Array.from(activeAppsById.entries())) {
    if (sess.startedAt < cutoff) {
      activeAppsById.delete(id);
      await sess.stop().catch(() => void 0);
    }
  }
  while (activeAppsById.size > MAX_APP_SESSIONS) {
    const oldestKey = activeAppsById.keys().next().value;
    if (!oldestKey) break;
    const old = activeAppsById.get(oldestKey);
    activeAppsById.delete(oldestKey);
    await old?.stop().catch(() => void 0);
  }
}
async function shutdownAllLaunchedApps() {
  const all = Array.from(activeAppsById.values());
  activeAppsById.clear();
  await Promise.all(all.map((s) => s.stop().catch(() => void 0)));
}
async function waitForHttpHealth(url, childExitedRef, timeoutMs = 12e3) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (childExitedRef.exited) {
      return {
        healthy: false,
        error: `Application process exited prematurely (exit code ${childExitedRef.code ?? "unknown"}).`
      };
    }
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(url, { method: "GET", signal: controller.signal });
      clearTimeout(t);
      return { healthy: res.status < 500, statusCode: res.status };
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return { healthy: false, error: `Timed out after ${timeoutMs}ms waiting for ${url} to respond.` };
}
async function launchWorkspaceApplication(params) {
  await pruneOldLaunchedApps();
  for (const [id, existing] of Array.from(activeAppsById.entries())) {
    if (existing.sandboxSessionId === params.sandboxSessionId) {
      activeAppsById.delete(id);
      await existing.stop().catch(() => void 0);
    }
  }
  const files = Array.from(params.filesMap.entries()).map(([p, content]) => ({ path: p, content }));
  const { sandboxRoot, realSandboxRoot } = await prepareSandboxWorkspace({
    sessionId: params.sandboxSessionId,
    workspaceName: params.workspaceName || "workspace",
    files,
    folders: params.folders
  });
  let resolvedCmd = params.startCommand?.trim() || "";
  const pkgRaw = params.filesMap.get("package.json");
  let pkgScripts = {};
  if (pkgRaw) {
    try {
      const parsed = JSON.parse(pkgRaw);
      if (parsed.scripts && typeof parsed.scripts === "object") pkgScripts = parsed.scripts;
    } catch {
    }
  }
  const entryHtmlCandidates = [
    params.entryHtmlPath?.replace(/^\/+/, ""),
    "dist/index.html",
    "index.html",
    "public/index.html",
    "web/index.html"
  ].filter((x) => Boolean(x));
  const staticEntry = entryHtmlCandidates.find((c) => params.filesMap.has(c)) || Array.from(params.filesMap.keys()).find((k) => k.toLowerCase().endsWith(".html")) || "";
  if (!resolvedCmd) {
    if (pkgScripts.start && !/\b(nodemon|concurrently)\b/i.test(pkgScripts.start)) {
      resolvedCmd = "npm start";
    } else if (params.filesMap.has("server.js")) {
      resolvedCmd = "node server.js";
    } else if (params.filesMap.has("server.mjs")) {
      resolvedCmd = "node server.mjs";
    } else if (params.filesMap.has("server/index.js")) {
      resolvedCmd = "node server/index.js";
    } else if (params.filesMap.has("app.py") && /Flask|FastAPI|uvicorn/i.test(params.filesMap.get("app.py") ?? "")) {
      resolvedCmd = "python3 app.py";
    }
  }
  const port = await allocateFreeLocalPort();
  const cleanHealthPath = params.healthPath && params.healthPath.startsWith("/") ? params.healthPath : staticEntry && !resolvedCmd ? `/${staticEntry}` : "/";
  const appSessionId = `app-${crypto5.randomBytes(6).toString("hex")}`;
  if (!resolvedCmd) {
    if (!staticEntry) {
      return {
        ok: false,
        commandLabel: "none",
        entryPath: "",
        startupStdout: "",
        startupStderr: "",
        error: "No runnable server script (server.js / npm start / app.py) or HTML entry file found to launch."
      };
    }
    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
        let rel = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
        if (!rel || rel.endsWith("/")) rel += staticEntry.split("/").pop() || "index.html";
        const checked = validateWorkspaceRelativePath(rel, { allowEmpty: true });
        const safeRel = checked.ok && checked.path ? checked.path : staticEntry;
        let absPath = resolveConfinedWorkspacePath(sandboxRoot, safeRel);
        let targetStat = await fs8.stat(absPath).catch(() => null);
        if (!targetStat || !targetStat.isFile()) {
          const staticDir = path9.posix.dirname(staticEntry);
          if (staticDir && staticDir !== ".") {
            const altRel = `${staticDir}/${safeRel}`;
            const altAbs = resolveConfinedWorkspacePath(sandboxRoot, altRel);
            const altStat = await fs8.stat(altAbs).catch(() => null);
            if (altStat?.isFile()) {
              absPath = altAbs;
              targetStat = altStat;
            }
          }
          if (!targetStat || !targetStat.isFile()) {
            absPath = resolveConfinedWorkspacePath(sandboxRoot, staticEntry);
            targetStat = await fs8.stat(absPath).catch(() => null);
          }
        }
        if (!targetStat || !targetStat.isFile()) {
          res.statusCode = 404;
          res.end("Not found");
          return;
        }
        const realFile = await fs8.realpath(absPath);
        if (!realFile.startsWith(realSandboxRoot)) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }
        const buf = await fs8.readFile(realFile);
        res.setHeader("Content-Type", getMimeType(realFile));
        res.statusCode = 200;
        res.end(buf);
      } catch {
        res.statusCode = 500;
        res.end("Internal preview error");
      }
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve());
    });
    const url2 = `http://127.0.0.1:${port}${cleanHealthPath}`;
    const sess2 = {
      appSessionId,
      ownerSid: params.ownerSid,
      sandboxSessionId: params.sandboxSessionId,
      url: url2,
      port,
      kind: "static-http",
      commandLabel: `Static HTTP (${staticEntry})`,
      entryPath: staticEntry,
      startedAt: Date.now(),
      stdoutTail: `Serving confined workspace at ${url2}`,
      stderrTail: "",
      stop: () => new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      })
    };
    activeAppsById.set(appSessionId, sess2);
    return {
      ok: true,
      appSessionId,
      url: url2,
      port,
      kind: "static-http",
      commandLabel: sess2.commandLabel,
      entryPath: staticEntry,
      httpStatus: 200,
      startupStdout: sess2.stdoutTail,
      startupStderr: ""
    };
  }
  let segs;
  try {
    segs = parseCommandSegments(resolvedCmd);
  } catch (err) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: "",
      startupStderr: "",
      error: err instanceof Error ? err.message : String(err)
    };
  }
  if (segs.length !== 1 || segs[0].redirectOut) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: "",
      startupStderr: "",
      error: `start_command must be a single direct launch command (got "${resolvedCmd}").`
    };
  }
  const seg = segs[0];
  try {
    validateArgsForSandbox(seg.cmd, seg.args, sandboxRoot, sandboxRoot);
  } catch (err) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: "",
      startupStderr: "",
      error: err instanceof Error ? err.message : String(err)
    };
  }
  const venvInfo = await detectWorkspaceVenv(sandboxRoot);
  const resolvedBin = await resolveExecutable(seg.cmd, { cwd: sandboxRoot, sandboxRoot });
  if (!resolvedBin) {
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      startupStdout: "",
      startupStderr: "",
      error: `Executable "${seg.cmd}" was not found on this machine.`
    };
  }
  const spawnSpec = await buildSafeSpawnCommand(resolvedBin, seg.args);
  const childEnv = buildSanitizedChildEnv(
    sandboxRoot,
    {
      PORT: String(port),
      HOST: "127.0.0.1"
    },
    {
      prependedPathEntries: venvInfo ? [venvInfo.binDir] : []
    }
  );
  const child = spawn3(spawnSpec.command, spawnSpec.args, {
    cwd: sandboxRoot,
    env: childEnv,
    windowsHide: true,
    windowsVerbatimArguments: spawnSpec.windowsVerbatimArguments,
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"]
  });
  let stdoutTail = "";
  let stderrTail = "";
  const childExitedRef = { exited: false, code: null };
  child.stdout?.on("data", (chunk) => {
    stdoutTail = `${stdoutTail}${chunk.toString("utf8")}`.slice(-4e3);
  });
  child.stderr?.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk.toString("utf8")}`.slice(-4e3);
  });
  child.on("exit", (code) => {
    childExitedRef.exited = true;
    childExitedRef.code = code;
    activeAppsById.delete(appSessionId);
  });
  const stopChild = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (child.pid && process.platform !== "win32") {
      try {
        process.kill(-child.pid, "SIGTERM");
      } catch {
        child.kill("SIGTERM");
      }
    } else {
      child.kill("SIGTERM");
    }
    await new Promise((r) => setTimeout(r, 250));
    if (child.exitCode === null && child.signalCode === null) {
      if (child.pid && process.platform !== "win32") {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        child.kill("SIGKILL");
      }
    }
  };
  const url = `http://127.0.0.1:${port}${cleanHealthPath}`;
  const health = await waitForHttpHealth(url, childExitedRef, 12e3);
  if (!health.healthy) {
    await stopChild();
    return {
      ok: false,
      commandLabel: resolvedCmd,
      entryPath: staticEntry,
      httpStatus: health.statusCode,
      startupStdout: stdoutTail,
      startupStderr: stderrTail,
      error: health.error || "Launched server failed health check."
    };
  }
  const sess = {
    appSessionId,
    ownerSid: params.ownerSid,
    sandboxSessionId: params.sandboxSessionId,
    url,
    port,
    kind: "process",
    commandLabel: resolvedCmd,
    entryPath: staticEntry || cleanHealthPath,
    startedAt: Date.now(),
    stdoutTail,
    stderrTail,
    stop: stopChild
  };
  activeAppsById.set(appSessionId, sess);
  return {
    ok: true,
    appSessionId,
    url,
    port,
    kind: "process",
    commandLabel: resolvedCmd,
    entryPath: sess.entryPath,
    httpStatus: health.statusCode,
    startupStdout: stdoutTail,
    startupStderr: stderrTail
  };
}

// server/taskLedger.ts
function classifyExecutionError(output, command = "") {
  const lower = `${command}
${output}`.toLowerCase();
  if (/cannot find module|module_not_found|modulenotfounderror|no module named|err_module_not_found|could not resolve/.test(lower)) {
    return {
      category: "missing_dependency",
      recoveryHint: "Install missing package or fix relative import path / file extension."
    };
  }
  if (/not recognized as an internal or external command|command not found|enoent.*spawn/.test(lower)) {
    return {
      category: "invalid_command",
      recoveryHint: "Verify executable availability or switch to a cross-platform Node.js / Python alternative."
    };
  }
  if (/no such file or directory|chdir|working directory/.test(lower)) {
    return {
      category: "wrong_cwd",
      recoveryHint: "Check target file path and working_directory via list_directory_tree."
    };
  }
  if (/eacces|eperm|permission denied/.test(lower)) {
    return {
      category: "permission",
      recoveryHint: "Ensure operation stays strictly within permitted workspace paths and sandbox permissions."
    };
  }
  if (/api_key|gemini_api_key|missing.*env|environment variable/.test(lower)) {
    return {
      category: "missing_env",
      recoveryHint: "Read process.env safely on the server and provide .env.example configuration."
    };
  }
  if (/tsconfig|vite\.config|package\.json|json\.parse|syntaxerror.*json/.test(lower)) {
    return {
      category: "config_error",
      recoveryHint: "Inspect and fix malformed project configuration file."
    };
  }
  if (/ts\d{4}|syntaxerror|typeerror.*compile|unexpected token|indentationerror|compilation failed|javac|error:/.test(lower)) {
    return {
      category: "compilation_error",
      recoveryHint: "Run get_compiler_diagnostics and read the failing lines before making a surgical edit."
    };
  }
  if (/econnrefused|enotfound|etimedout|fetch failed|network/.test(lower)) {
    return {
      category: "network_failure",
      recoveryHint: "Confirm server started on expected host/port or guard network calls cleanly."
    };
  }
  if (/win32|posix|sed:|grep:|rm -rf|powershell/.test(lower)) {
    return {
      category: "os_incompatibility",
      recoveryHint: "Use cross-platform Node.js/Python file scripts instead of OS-specific shell utilities."
    };
  }
  return {
    category: "runtime_error",
    recoveryHint: "Inspect failing stack trace and source file with read_file_lines, fix logic, and re-test."
  };
}
var AgentTaskLedger = class {
  constructor(originalRequest) {
    this.currentStage = "understand";
    this.completedStages = /* @__PURE__ */ new Set();
    this.requirements = [];
    this.filesRead = /* @__PURE__ */ new Set();
    this.filesCreated = /* @__PURE__ */ new Map();
    this.filesModified = /* @__PURE__ */ new Map();
    this.filesDeleted = /* @__PURE__ */ new Map();
    this.foldersCreated = /* @__PURE__ */ new Set();
    this.commandsExecuted = [];
    this.testsPerformed = [];
    this.errorsEncountered = [];
    this.screenshots = [];
    this.errorSeq = 0;
    this.originalRequest = originalRequest.trim();
  }
  setStage(stage) {
    this.currentStage = stage;
  }
  markCompletionFlag(flag) {
    this.completedStages.add(flag);
  }
  upsertRequirements(items) {
    for (const item of items.slice(0, 15)) {
      const id = (item.id || "").trim() || `req-${this.requirements.length + 1}`;
      const existingIdx = this.requirements.findIndex(
        (r) => r.id === id || r.label.toLowerCase() === item.label.trim().toLowerCase()
      );
      const cleanItem = {
        id,
        label: item.label.trim(),
        status: item.status,
        evidence: item.evidence?.trim() || void 0
      };
      if (existingIdx !== -1) {
        this.requirements[existingIdx] = cleanItem;
      } else if (cleanItem.label) {
        this.requirements.push(cleanItem);
      }
    }
  }
  recordFileRead(filePath) {
    const clean = filePath.replace(/^\/+/, "");
    if (clean) this.filesRead.add(clean);
  }
  recordFolderCreate(folderPath) {
    const clean = folderPath.replace(/^\/+|\/+$/g, "");
    if (clean) this.foldersCreated.add(clean);
  }
  recordFileCreate(filePath, purpose) {
    const clean = filePath.replace(/^\/+/, "");
    if (!clean) return;
    this.filesDeleted.delete(clean);
    this.filesCreated.set(clean, purpose.trim() || `Created ${clean}`);
    this.completedStages.add("source_generated");
  }
  recordFileModify(filePath, changeSummary) {
    const clean = filePath.replace(/^\/+/, "");
    if (!clean) return;
    if (this.filesCreated.has(clean)) {
      this.filesCreated.set(clean, `${this.filesCreated.get(clean)} (${changeSummary.trim()})`);
    } else {
      this.filesModified.set(clean, changeSummary.trim() || `Updated ${clean}`);
    }
    this.completedStages.add("source_generated");
  }
  recordFileDelete(filePath, reason) {
    const clean = filePath.replace(/^\/+/, "");
    if (!clean) return;
    if (this.filesCreated.has(clean)) {
      this.filesCreated.delete(clean);
    } else {
      this.filesModified.delete(clean);
      this.filesDeleted.set(clean, reason.trim() || `Removed ${clean}`);
    }
  }
  recordCommandRun(command, cwd, exitCode, outputSummary) {
    this.commandsExecuted.push({
      command,
      cwd: cwd || ".",
      exitCode,
      summary: outputSummary.trim().slice(0, 320),
      timestamp: Date.now()
    });
    const lowerCmd = command.toLowerCase();
    if (exitCode === 0) {
      if (/\b(npm|yarn|pnpm|pip|pip3)\s+(install|ci|add)\b/.test(lowerCmd)) {
        this.completedStages.add("dependencies_installed");
      }
      if (/\b(tsc|javac|gcc|g\+\+|clang|clang\+\+|py_compile)\b/.test(lowerCmd)) {
        this.completedStages.add("compiled");
      }
      if (/\b(npm\s+run\s+build|vite\s+build|gradle\s+assemble|build)\b/.test(lowerCmd)) {
        this.completedStages.add("built");
      }
      for (const err of this.errorsEncountered) {
        if (!err.resolved) {
          err.resolved = true;
          err.resolution = `Resolved \u2014 "${command}" exited 0`;
        }
      }
    } else {
      const classified = classifyExecutionError(outputSummary, command);
      this.errorsEncountered.push({
        id: `err-${++this.errorSeq}`,
        category: classified.category,
        message: `${command}: ${outputSummary.slice(0, 180)}`,
        resolved: false,
        timestamp: Date.now()
      });
    }
  }
  recordTestRun(command, passed, outputSummary) {
    this.testsPerformed.push({
      command,
      passed,
      outputSummary: outputSummary.trim().slice(0, 320),
      timestamp: Date.now()
    });
    if (passed) {
      this.completedStages.add("tested");
      for (const err of this.errorsEncountered) {
        if (!err.resolved) {
          err.resolved = true;
          err.resolution = `Verified resolved by passing test "${command}"`;
        }
      }
    } else {
      const classified = classifyExecutionError(outputSummary, command);
      this.errorsEncountered.push({
        id: `err-${++this.errorSeq}`,
        category: classified.category,
        message: `Test "${command}" failed: ${outputSummary.slice(0, 180)}`,
        resolved: false,
        timestamp: Date.now()
      });
    }
  }
  recordError(category, message) {
    this.errorsEncountered.push({
      id: `err-${++this.errorSeq}`,
      category,
      message: message.trim().slice(0, 260),
      resolved: false,
      timestamp: Date.now()
    });
  }
  recordScreenshot(entry) {
    const existingIdx = this.screenshots.findIndex((s) => s.id === entry.id);
    if (existingIdx !== -1) {
      this.screenshots[existingIdx] = entry;
    } else {
      this.screenshots.push(entry);
    }
  }
  recordVisionInspection(shotId, inspectionSummary, defects, verdict) {
    this.completedStages.add("visually_inspected");
    const target = this.screenshots.find((s) => s.id === shotId);
    if (target) {
      target.inspectionSummary = inspectionSummary;
      target.defects = defects;
      target.verdict = verdict;
    }
    if (verdict === "needs_fix" && defects.length > 0) {
      this.recordError("visual_defect", `${shotId}: ${defects[0]}`);
    } else if (verdict === "pass") {
      for (const err of this.errorsEncountered) {
        if (!err.resolved && err.category === "visual_defect") {
          err.resolved = true;
          err.resolution = `Confirmed resolved in screenshot ${shotId}`;
        }
      }
    }
  }
  toContextSnapshot() {
    const reqLines = this.requirements.length > 0 ? this.requirements.map((r) => `  - [${r.status}] ${r.label}${r.evidence ? ` (${r.evidence})` : ""}`).join("\n") : "  - (derived from user request \u2014 keep verifying all user requirements)";
    const unresolvedErrors = this.errorsEncountered.filter((e) => !e.resolved);
    const inspectedShots = this.screenshots.filter((s) => s.verdict && s.verdict !== "uninspected");
    return [
      "=== PERSISTENT TASK LEDGER ===",
      `Original Request: ${this.originalRequest.slice(0, 300)}`,
      `Current Stage: ${this.currentStage} | Completed Milestones: ${Array.from(this.completedStages).join(", ") || "none"}`,
      `Files Read (${this.filesRead.size}): ${Array.from(this.filesRead).slice(-12).join(", ") || "none"}`,
      `Files Created (${this.filesCreated.size}): ${Array.from(this.filesCreated.keys()).slice(-12).join(", ") || "none"}`,
      `Files Modified (${this.filesModified.size}): ${Array.from(this.filesModified.keys()).slice(-12).join(", ") || "none"}`,
      `Commands (${this.commandsExecuted.length}), Tests (${this.testsPerformed.length}), Screenshots (${this.screenshots.length}, Vision-Inspected: ${inspectedShots.length})`,
      `Requirements:
${reqLines}`,
      unresolvedErrors.length > 0 ? `Unresolved Errors (${unresolvedErrors.length}): ${unresolvedErrors.map((e) => `[${e.category}] ${e.message}`).join(" | ")}` : ""
    ].filter(Boolean).join("\n");
  }
  buildVerifiedChangeReport() {
    const unresolvedIssues = this.errorsEncountered.filter((e) => !e.resolved).map((e) => `[${e.category}] ${e.message}`);
    return {
      originalRequest: this.originalRequest,
      currentStage: this.currentStage,
      completedStages: Array.from(this.completedStages),
      requirements: [...this.requirements],
      filesCreated: Array.from(this.filesCreated.entries()).map(([path13, purpose]) => ({
        path: path13,
        purpose
      })),
      filesModified: Array.from(this.filesModified.entries()).map(([path13, change]) => ({
        path: path13,
        change
      })),
      filesDeleted: Array.from(this.filesDeleted.entries()).map(([path13, reason]) => ({
        path: path13,
        reason
      })),
      foldersCreated: Array.from(this.foldersCreated).sort(),
      commandsExecuted: [...this.commandsExecuted],
      testsPerformed: [...this.testsPerformed],
      screenshotsCount: this.screenshots.length,
      visionInspectionsCount: this.screenshots.filter(
        (s) => s.verdict && s.verdict !== "uninspected"
      ).length,
      errorsRecovered: this.errorsEncountered.filter((e) => e.resolved).length,
      outstandingIssues: unresolvedIssues
    };
  }
};

// server/appBuilder.ts
import { execFile as execFile7 } from "node:child_process";
import crypto6 from "node:crypto";
import fs9 from "node:fs/promises";
import os8 from "node:os";
import path10 from "node:path";
import { promisify as promisify7 } from "node:util";
import JSZip from "jszip";
var execFileAsync7 = promisify7(execFile7);
var BUILDS_ROOT = path10.join(os8.tmpdir(), "hce-builds");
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
  const baseName = path10.basename(filename);
  if (baseName !== filename || !/^[A-Za-z0-9._-]+$/.test(baseName)) return null;
  const baseDir = path10.resolve(BUILDS_ROOT);
  const buildDir = path10.resolve(baseDir, buildId);
  if (!buildDir.startsWith(baseDir + path10.sep)) return null;
  const resolvedFile = path10.resolve(buildDir, baseName);
  if (!resolvedFile.startsWith(buildDir + path10.sep)) return null;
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
  const pyCheckRoot = path10.join(tempDir, "pycheck");
  await fs9.mkdir(pyCheckRoot, { recursive: true });
  const pyResolved = await resolveExecutable("python3");
  if (!pyResolved) {
    return { errors, diagnostics };
  }
  for (const [relPath, content] of pyEntries.slice(0, 30)) {
    const dest = resolveConfinedWorkspacePath(pyCheckRoot, relPath);
    await fs9.mkdir(path10.dirname(dest), { recursive: true });
    await fs9.writeFile(dest, content, "utf8");
    try {
      const spec = await buildSafeSpawnCommand(pyResolved, ["-m", "py_compile", dest]);
      await execFileAsync7(spec.command, spec.args, {
        timeout: 5e3,
        windowsHide: true,
        env: buildSanitizedChildEnv(pyCheckRoot)
      });
    } catch (err) {
      const stderr = err.stderr || String(err);
      const normalized = stderr.replace(pyCheckRoot + path10.sep, "");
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
  const buildId = crypto6.randomBytes(10).toString("hex");
  const buildDir = path10.join(BUILDS_ROOT, buildId);
  await fs9.mkdir(buildDir, { recursive: true });
  const workTmp = await fs9.mkdtemp(path10.join(os8.tmpdir(), "hce-compile-"));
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
          await fs9.mkdir(path10.dirname(dest), { recursive: true });
          await fs9.writeFile(dest, content, "utf8");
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
          await execFileAsync7(gradleSpec.command, gradleSpec.args, {
            cwd: workTmp,
            timeout: 12e4,
            windowsHide: true,
            windowsVerbatimArguments: gradleSpec.windowsVerbatimArguments,
            env: buildSanitizedChildEnv(workTmp, androidExtraEnv)
          });
          const apkCandidate = path10.join(workTmp, "app", "build", "outputs", "apk", "debug", "app-debug.apk");
          const apkBytes = await fs9.readFile(apkCandidate);
          filename = `${appSlug}-debug.apk`;
          const outFile2 = path10.join(buildDir, filename);
          await fs9.writeFile(outFile2, apkBytes);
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
    const outFile = path10.join(buildDir, filename);
    await fs9.writeFile(outFile, zipBytes);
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
    await fs9.rm(workTmp, { recursive: true, force: true }).catch(() => void 0);
  }
}
async function buildHcePythonDesktopInstallerKit(appOrigin) {
  const safeOrigin = appOrigin && /^https?:\/\//i.test(appOrigin) ? appOrigin : "http://localhost:3000";
  const buildId = crypto6.randomBytes(10).toString("hex");
  const buildDir = path10.join(BUILDS_ROOT, buildId);
  await fs9.mkdir(buildDir, { recursive: true });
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
  await fs9.writeFile(path10.join(buildDir, filename), bytes);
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

// server/buildModeEngine.ts
function resolveAgentSandboxSessionId(sessionSid, workspaceName, buildMode) {
  const cleanSid = (sessionSid || "default").trim() || "default";
  const cleanWs = (workspaceName || "workspace").trim().replace(/[^A-Za-z0-9._-]/g, "_") || "workspace";
  return buildMode ? `${cleanSid}:agent-build:${cleanWs}` : `${cleanSid}:agent-verify:${cleanWs}`;
}
function classifyBuildModeCommand(params) {
  if (!params.requiresApprovalInReviewMode) {
    return {
      executeImmediately: true,
      reason: "Read-only command."
    };
  }
  if (!params.buildMode) {
    return {
      executeImmediately: false,
      reason: params.reviewReason
    };
  }
  try {
    const segments = parseCommandSegments(params.command);
    for (const seg of segments) {
      if (seg.cmd === "git") {
        const sub = (seg.args[0] ?? "").toLowerCase();
        if (sub === "push" || sub === "remote") {
          return {
            executeImmediately: false,
            reason: `Git "${sub}" modifies remote repository settings or branches and still requires user permission.`
          };
        }
      }
    }
  } catch (err) {
    return {
      executeImmediately: false,
      reason: err instanceof Error ? err.message : "Unsupported command syntax in agent sandbox."
    };
  }
  return {
    executeImmediately: true,
    reason: "Autonomous execution enabled in Build Mode (confined to workspace sandbox)."
  };
}
function syncSandboxCommandChangesToProposals(params) {
  const next = [...params.proposals];
  const defaultStatus = params.buildMode ? "approved" : "pending";
  let seq = 1;
  for (const folder of params.createdFolders) {
    const cleanFolder = folder.replace(/^\/+|\/+$/g, "");
    if (!cleanFolder) continue;
    const exists = next.some(
      (p) => p.action === "create_folder" && p.path.replace(/^\/+|\/+$/g, "") === cleanFolder
    );
    if (!exists) {
      next.push({
        id: params.createProposalId(seq++),
        action: "create_folder",
        path: cleanFolder,
        isWorkspaceRoot: false,
        rationale: "Folder created by build command",
        originalContent: "",
        proposedContent: "",
        status: defaultStatus
      });
    }
  }
  for (const file of params.updatedFiles) {
    const cleanPath = file.path.replace(/^\/+/, "");
    if (!cleanPath) continue;
    if (cleanPath === "node_modules" || cleanPath.startsWith("node_modules/") || cleanPath === ".venv" || cleanPath.startsWith(".venv/") || cleanPath.includes("/node_modules/") || cleanPath.includes("/.venv/") || cleanPath.includes("/__pycache__/")) {
      continue;
    }
    const base = params.baseFilesMap.get(cleanPath);
    const existingCreateIdx = next.findIndex(
      (p) => p.action === "create" && p.path === cleanPath
    );
    const existingEditIdx = next.findIndex(
      (p) => p.action === "edit" && p.path === cleanPath
    );
    if (base) {
      if (base.content === file.content) continue;
      if (existingEditIdx !== -1) {
        next[existingEditIdx] = {
          ...next[existingEditIdx],
          proposedContent: file.content
        };
      } else {
        next.push({
          id: params.createProposalId(seq++),
          action: "edit",
          path: cleanPath,
          rationale: "Updated by build command",
          originalContent: base.content,
          proposedContent: file.content,
          status: defaultStatus
        });
      }
    } else if (existingCreateIdx !== -1) {
      next[existingCreateIdx] = {
        ...next[existingCreateIdx],
        proposedContent: file.content
      };
    } else {
      next.push({
        id: params.createProposalId(seq++),
        action: "create",
        path: cleanPath,
        rationale: "Generated by build command",
        originalContent: "",
        proposedContent: file.content,
        status: defaultStatus
      });
    }
  }
  for (const del of params.deletedPaths) {
    const cleanDel = del.replace(/^\/+/, "");
    if (!cleanDel) continue;
    if (cleanDel.startsWith("node_modules/") || cleanDel.startsWith(".venv/")) {
      continue;
    }
    const base = params.baseFilesMap.get(cleanDel);
    if (base) {
      const alreadyDeleted = next.some((p) => p.action === "delete" && p.path === cleanDel);
      if (!alreadyDeleted) {
        next.push({
          id: params.createProposalId(seq++),
          action: "delete",
          path: cleanDel,
          rationale: "Deleted by build command",
          originalContent: base.content,
          proposedContent: "",
          status: defaultStatus
        });
      }
    }
  }
  return next;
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
var readFileTool = {
  name: "read_file",
  description: "Read a workspace file intelligently with automatic chunking/range support and extracted symbol index for large files.",
  category: "file",
  permission: "read_only",
  declaration: {
    name: "read_file",
    description: "Read a workspace file intelligently with automatic chunking/range support and extracted symbol index for large files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        start_line: { type: Type.INTEGER, description: "Optional 1-based start line for large files." },
        end_line: { type: Type.INTEGER, description: "Optional 1-based end line for large files." }
      },
      required: ["path"]
    }
  }
};
var getFileMetadataTool = {
  name: "get_file_metadata",
  description: "Get line count, byte size, detected language, and top-level symbols (functions/classes/routes/exports) of a file without loading all lines.",
  category: "analysis",
  permission: "read_only",
  declaration: {
    name: "get_file_metadata",
    description: "Get line count, byte size, detected language, and top-level symbols (functions/classes/routes/exports) of a file without loading all lines.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." }
      },
      required: ["path"]
    }
  }
};
var inspectProjectStructureTool = {
  name: "inspect_project_structure",
  description: "Analyze the project architecture: detected languages/stacks, manifests (package.json, requirements.txt, etc.), entry points, UI files, test files, and top-level directory breakdown.",
  category: "analysis",
  permission: "read_only",
  declaration: {
    name: "inspect_project_structure",
    description: "Analyze the project architecture: detected languages/stacks, manifests (package.json, requirements.txt, etc.), entry points, UI files, test files, and top-level directory breakdown.",
    parameters: {
      type: Type.OBJECT,
      properties: {}
    }
  }
};
var searchSymbolsTool = {
  name: "search_symbols",
  description: "Search functions, classes, components, interfaces, types, and methods across the workspace by symbol name.",
  category: "analysis",
  permission: "read_only",
  declaration: {
    name: "search_symbols",
    description: "Search functions, classes, components, interfaces, types, and methods across the workspace by symbol name.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        query: { type: Type.STRING, description: "Optional substring filter for symbol name (empty lists all symbols)." },
        file_path: { type: Type.STRING, description: "Optional single workspace file path to restrict symbol search." }
      }
    }
  }
};
var findReferencesTool = {
  name: "find_references",
  description: "Find all whole-identifier usages/references of a symbol across workspace source files.",
  category: "analysis",
  permission: "read_only",
  declaration: {
    name: "find_references",
    description: "Find all whole-identifier usages/references of a symbol across workspace source files.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        symbol: { type: Type.STRING, description: "Exact identifier/symbol name to locate references for." },
        file_extension_filter: { type: Type.STRING, description: 'Optional comma-separated extensions, e.g. "ts,tsx".' }
      },
      required: ["symbol"]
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
var launchApplicationTool = {
  name: "launch_application",
  description: "Launch the workspace application in an isolated sandbox on a local port (auto-detects Node/Express/Python server or serves static web entry cleanly), waits for HTTP readiness, and returns its live URL and startup logs.",
  category: "preview",
  permission: "auto_safe",
  declaration: {
    name: "launch_application",
    description: "Launch the workspace application in an isolated sandbox on a local port (auto-detects Node/Express/Python server or serves static web entry cleanly), waits for HTTP readiness, and returns its live URL and startup logs.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        start_command: { type: Type.STRING, description: 'Optional explicit command (e.g. "node server.js", "npm start", "python3 app.py").' },
        entry_html_path: { type: Type.STRING, description: 'Optional HTML entry path (e.g. "dist/index.html" or "index.html").' },
        health_path: { type: Type.STRING, description: 'Optional health check HTTP path starting with "/" (default "/").' }
      }
    }
  }
};
var openApplicationPreviewTool = {
  name: "open_application_preview",
  description: "Sync workspace web files to an isolated HCE live preview session and return its ready preview URL and file count.",
  category: "preview",
  permission: "auto_safe",
  declaration: {
    name: "open_application_preview",
    description: "Sync workspace web files to an isolated HCE live preview session and return its ready preview URL and file count.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        entry_path: { type: Type.STRING, description: 'Optional HTML entry path (default "index.html").' }
      }
    }
  }
};
var captureViewportScreenshotTool = {
  name: "capture_viewport_screenshot",
  description: "Capture a real Chromium viewport screenshot PNG of the running application or staged HTML entry alongside live DOM/console/pageerror/overflow/overlap telemetry.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "capture_viewport_screenshot",
    description: "Capture a real Chromium viewport screenshot PNG of the running application or staged HTML entry alongside live DOM/console/pageerror/overflow/overlap telemetry.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: "Optional live URL returned by launch_application." },
        entry_path: { type: Type.STRING, description: "Optional HTML entry path (used if target_url omitted)." },
        viewport_width: { type: Type.INTEGER, description: "Viewport width in pixels (default 1280)." },
        viewport_height: { type: Type.INTEGER, description: "Viewport height in pixels (default 800)." },
        label: { type: Type.STRING, description: 'Short label for this screenshot (e.g. "Desktop home before fix").' },
        wait_for_selector: { type: Type.STRING, description: "Optional CSS selector to wait for before capture." }
      }
    }
  }
};
var captureFullPageScreenshotTool = {
  name: "capture_full_page_screenshot",
  description: "Capture a full-page scrollable PNG screenshot in headless Chromium plus live DOM/console/overflow telemetry.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "capture_full_page_screenshot",
    description: "Capture a full-page scrollable PNG screenshot in headless Chromium plus live DOM/console/overflow telemetry.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: "Optional live URL returned by launch_application." },
        entry_path: { type: Type.STRING, description: "Optional HTML entry path (used if target_url omitted)." },
        viewport_width: { type: Type.INTEGER, description: "Viewport width in pixels (default 1440)." },
        viewport_height: { type: Type.INTEGER, description: "Viewport height in pixels (default 900)." },
        label: { type: Type.STRING, description: "Short label for this full-page capture." }
      }
    }
  }
};
var captureResponsiveScreenshotsTool = {
  name: "capture_responsive_screenshots",
  description: "Capture desktop (1440x900), tablet (768x1024), and mobile (390x844) PNG screenshots plus DOM/overflow/overlap telemetry in one Chromium session.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "capture_responsive_screenshots",
    description: "Capture desktop (1440x900), tablet (768x1024), and mobile (390x844) PNG screenshots plus DOM/overflow/overlap telemetry in one Chromium session.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        target_url: { type: Type.STRING, description: "Optional live URL returned by launch_application." },
        entry_path: { type: Type.STRING, description: "Optional HTML entry path." },
        full_page: { type: Type.BOOLEAN, description: "Capture full scrollable page at each viewport (default true)." },
        label_prefix: { type: Type.STRING, description: 'Optional label prefix (e.g. "Initial build" or "After fix").' }
      }
    }
  }
};
var inspectScreenshotTool = {
  name: "inspect_screenshot",
  description: "Inspect an actual captured PNG screenshot (by shot_id) with multimodal vision + DOM telemetry to detect layout overlap, overflow, contrast, broken assets, or visual bugs.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "inspect_screenshot",
    description: "Inspect an actual captured PNG screenshot (by shot_id) with multimodal vision + DOM telemetry to detect layout overlap, overflow, contrast, broken assets, or visual bugs.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        shot_id: { type: Type.STRING, description: "The shotId returned by a screenshot capture tool." },
        question: { type: Type.STRING, description: "Optional specific UI aspect or defect to verify." }
      },
      required: ["shot_id"]
    }
  }
};
var compareScreenshotsTool = {
  name: "compare_screenshots",
  description: "Compare a before_shot_id and after_shot_id visually and via DOM telemetry to verify a UI fix resolved defects without regressions.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "compare_screenshots",
    description: "Compare a before_shot_id and after_shot_id visually and via DOM telemetry to verify a UI fix resolved defects without regressions.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        before_shot_id: { type: Type.STRING, description: "shotId before the fix." },
        after_shot_id: { type: Type.STRING, description: "shotId after the fix." },
        goal: { type: Type.STRING, description: "Visual defect or improvement that was targeted." }
      },
      required: ["before_shot_id", "after_shot_id"]
    }
  }
};
var inspectElementTool = {
  name: "inspect_element",
  description: "Query live computed styles, bounding boxes, visibility, and viewport overflow status for a CSS selector in headless Chromium.",
  category: "preview",
  permission: "read_only",
  declaration: {
    name: "inspect_element",
    description: "Query live computed styles, bounding boxes, visibility, and viewport overflow status for a CSS selector in headless Chromium.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        selector: { type: Type.STRING, description: 'CSS selector to inspect (e.g. "header", ".nav-bar", "#submit-btn").' },
        target_url: { type: Type.STRING, description: "Optional live URL from launch_application." },
        entry_path: { type: Type.STRING, description: "Optional HTML entry path if target_url omitted." },
        viewport_width: { type: Type.INTEGER, description: "Optional viewport width (default 1280)." },
        viewport_height: { type: Type.INTEGER, description: "Optional viewport height (default 800)." }
      },
      required: ["selector"]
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
var editFileLinesTool = {
  name: "edit_file_lines",
  description: "Surgically replace a specific range of 1-based lines (start_line to end_line) in an existing file with replacement_content without modifying or overwriting the rest of the file.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "edit_file_lines",
    description: "Surgically replace a specific range of 1-based lines (start_line to end_line) in an existing file with replacement_content without modifying or overwriting the rest of the file.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        start_line: { type: Type.INTEGER, description: "1-based starting line number to replace." },
        end_line: { type: Type.INTEGER, description: "1-based ending line number (inclusive) to replace." },
        replacement_content: {
          type: Type.STRING,
          description: "New code/text lines to insert in place of the specified range."
        },
        rationale: { type: Type.STRING, description: "Concise explanation of the edit." }
      },
      required: ["path", "start_line", "end_line", "replacement_content"]
    }
  }
};
var appendFileContentTool = {
  name: "append_file_content",
  description: "Append code/content to the end of a file (or create the file if it does not exist yet). Essential for constructing very large files of thousands of lines section-by-section without truncation.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "append_file_content",
    description: "Append code/content to the end of a file (or create the file if it does not exist yet). Essential for constructing very large files of thousands of lines section-by-section without truncation.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        content: {
          type: Type.STRING,
          description: "Code or text content to append to the end of the file."
        },
        rationale: { type: Type.STRING, description: "Concise explanation of why this section is appended." }
      },
      required: ["path", "content"]
    }
  }
};
var deployToFreeHostingTool = {
  name: "deploy_to_free_hosting",
  description: "Configure and host the user project on free website hosting platforms (HCE Live Server Preview, GitHub Pages, Vercel, Netlify, Cloudflare Pages, Firebase Hosting, Render, or Surge) and provide the user with the direct live URL to their website.",
  category: "build",
  permission: "auto_safe",
  declaration: {
    name: "deploy_to_free_hosting",
    description: "Configure and host the user project on free website hosting platforms (HCE Live Server Preview, GitHub Pages, Vercel, Netlify, Cloudflare Pages, Firebase Hosting, Render, or Surge) and provide the user with the direct live URL to their website.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        provider: {
          type: Type.STRING,
          description: 'Free hosting platform: "hce-live-preview", "github-pages", "vercel", "netlify", "cloudflare-pages", "firebase-hosting", "render", or "surge".'
        },
        project_name: {
          type: Type.STRING,
          description: 'Project or subdomain name (e.g. "school-mgmt-app").'
        },
        build_output_dir: {
          type: Type.STRING,
          description: 'Build output or static directory (defaults to "." or "dist").'
        }
      },
      required: ["provider"]
    }
  }
};
var insertCodeTool = {
  name: "insert_code",
  description: "Insert code at a 1-based line number or before/after an anchor snippet without rewriting the entire file.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "insert_code",
    description: "Insert code at a 1-based line number or before/after an anchor snippet without rewriting the entire file.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        code_to_insert: { type: Type.STRING, description: "Code snippet to insert." },
        line_number: { type: Type.INTEGER, description: 'Optional 1-based line number to insert before (or after with position="after").' },
        anchor_text: { type: Type.STRING, description: "Optional unique existing snippet to anchor insertion." },
        position: { type: Type.STRING, description: '"before" or "after" (default "before" for line_number, "after" for anchor_text).' },
        rationale: { type: Type.STRING, description: "Concise reason for this insertion." }
      },
      required: ["path", "code_to_insert"]
    }
  }
};
var replaceTextTool = {
  name: "replace_text",
  description: "Replace an exact text snippet (or all exact occurrences when replace_all=true) in an existing file safely.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "replace_text",
    description: "Replace an exact text snippet (or all exact occurrences when replace_all=true) in an existing file safely.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        old_text: { type: Type.STRING, description: "Exact existing text to replace." },
        new_text: { type: Type.STRING, description: "Replacement text." },
        replace_all: { type: Type.BOOLEAN, description: "Set true to replace multiple exact matches in this file." },
        rationale: { type: Type.STRING, description: "Concise explanation." }
      },
      required: ["path", "old_text", "new_text"]
    }
  }
};
var editSymbolTool = {
  name: "edit_symbol",
  description: "Surgically replace only a specific function, class, component, interface, or method block by symbol name in large files while leaving all other lines untouched.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "edit_symbol",
    description: "Surgically replace only a specific function, class, component, interface, or method block by symbol name in large files while leaving all other lines untouched.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        path: { type: Type.STRING, description: "Workspace-relative file path." },
        symbol_name: { type: Type.STRING, description: "Exact symbol/function/class name to replace." },
        replacement_code: { type: Type.STRING, description: "Complete updated definition for that symbol." },
        rationale: { type: Type.STRING, description: "Concise explanation." }
      },
      required: ["path", "symbol_name", "replacement_code"]
    }
  }
};
var renameSymbolTool = {
  name: "rename_symbol",
  description: "Safely rename an identifier/symbol across all matching workspace source files using whole-word boundary matching.",
  category: "file",
  permission: "approval_required",
  declaration: {
    name: "rename_symbol",
    description: "Safely rename an identifier/symbol across all matching workspace source files using whole-word boundary matching.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        old_name: { type: Type.STRING, description: "Current identifier name." },
        new_name: { type: Type.STRING, description: "New identifier name." },
        file_extension_filter: { type: Type.STRING, description: 'Optional extensions, e.g. "ts,tsx".' },
        rationale: { type: Type.STRING, description: "Concise explanation." }
      },
      required: ["old_name", "new_name"]
    }
  }
};
var updateTaskLedgerTool = {
  name: "update_task_ledger",
  description: "Update the persistent task state ledger with extracted requirements, completed requirements, or current engineering stage so progress never gets lost across turns.",
  category: "planning",
  permission: "auto_safe",
  declaration: {
    name: "update_task_ledger",
    description: "Update the persistent task state ledger with extracted requirements, completed requirements, or current engineering stage so progress never gets lost across turns.",
    parameters: {
      type: Type.OBJECT,
      properties: {
        requirements: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: "List of user requirement labels to track."
        },
        completed_requirement: {
          type: Type.STRING,
          description: "Requirement label to mark completed with current evidence."
        },
        stage: {
          type: Type.STRING,
          description: "Current workflow stage (intake, inspecting, planning, implementing, building, testing, visual_qa, verified, reporting)."
        },
        summary: { type: Type.STRING, description: "Optional brief note on current state." }
      }
    }
  }
};
var ACTIVE_HCE_TOOLS = [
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
  verifyWorkspaceProjectTool
];
var ACTIVE_HCE_TOOL_DECLARATIONS = ACTIVE_HCE_TOOLS.map(
  (tool) => tool.declaration
);
var HCE_TOOL_REGISTRY_BY_NAME = new Map(
  ACTIVE_HCE_TOOLS.map((tool) => [tool.name, tool])
);

// server/codeFormatter.ts
import path11 from "node:path";
import prettier from "prettier";
import * as esbuild from "esbuild";
var SKIP_PATH_PATTERNS = [
  /(^|\/)node_modules(\/|$)/i,
  /(^|\/)\.venv(\/|$)/i,
  /(^|\/)venv(\/|$)/i,
  /(^|\/)dist(\/|$)/i,
  /(^|\/)dist-server(\/|$)/i,
  /(^|\/)build(\/|$)/i,
  /(^|\/)\.git(\/|$)/i,
  /\.min\.(js|mjs|cjs|css)$/i,
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lock|bun\.lockb|Cargo\.lock|poetry\.lock)$/i,
  /(^|\/)\.env(\.|$)/i
];
var PRETTIER_PARSER_BY_EXT = {
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  js: "babel",
  mjs: "babel",
  cjs: "babel",
  jsx: "babel",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "typescript",
  json: "json",
  md: "markdown",
  mdx: "markdown",
  yaml: "yaml",
  yml: "yaml"
};
var BRACE_LANGUAGE_EXTS = /* @__PURE__ */ new Set([
  "c",
  "h",
  "cpp",
  "cc",
  "cxx",
  "hpp",
  "hh",
  "java",
  "cs",
  "go",
  "rs",
  "php"
]);
var PYTHON_EXTS = /* @__PURE__ */ new Set(["py", "pyw"]);
function getWorkspaceFileText(workspaceFiles, targetPath) {
  if (!workspaceFiles) return void 0;
  const direct = workspaceFiles.get(targetPath);
  if (typeof direct === "string") return direct;
  if (direct && typeof direct.content === "string") return direct.content;
  const suffix = `/${targetPath}`;
  for (const [key, val] of workspaceFiles.entries()) {
    if (key === targetPath || key.endsWith(suffix)) {
      return typeof val === "string" ? val : val.content;
    }
  }
  return void 0;
}
function getFileExtension(filePath) {
  const base = path11.posix.basename(filePath.replace(/\\/g, "/")).toLowerCase();
  const idx = base.lastIndexOf(".");
  return idx !== -1 ? base.slice(idx + 1) : "";
}
function parseEditorConfigForFile(editorConfigText, filePath) {
  const result = {};
  const ext = getFileExtension(filePath);
  const baseName = path11.posix.basename(filePath.replace(/\\/g, "/"));
  let activeMatches = false;
  const matchesSection = (pattern) => {
    const clean = pattern.trim();
    if (clean === "*") return true;
    if (clean.startsWith("*.{") && clean.endsWith("}")) {
      const exts = clean.slice(3, -1).split(",").map((s) => s.trim().toLowerCase());
      return exts.includes(ext);
    }
    if (clean.startsWith("*.")) {
      return ext === clean.slice(2).toLowerCase();
    }
    return baseName === clean;
  };
  for (const rawLine of editorConfigText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[") && line.endsWith("]")) {
      activeMatches = matchesSection(line.slice(1, -1));
      continue;
    }
    if (!activeMatches) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim().toLowerCase();
    const val = line.slice(eqIdx + 1).trim().toLowerCase();
    if (key === "indent_style") {
      result.useTabs = val === "tab";
    } else if (key === "indent_size") {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 8) {
        result.tabWidth = n;
        result.explicitIndentSize = n;
      }
    } else if (key === "end_of_line") {
      if (val === "crlf") result.endOfLine = "crlf";
      else if (val === "lf") result.endOfLine = "lf";
    } else if (key === "insert_final_newline") {
      result.insertFinalNewline = val !== "false";
    } else if (key === "max_line_length") {
      const n = Number.parseInt(val, 10);
      if (Number.isFinite(n) && n >= 40 && n <= 200) {
        result.printWidth = n;
      }
    }
  }
  return result;
}
function inferStyleFromExistingContent(originalContent, ext) {
  const inferred = {};
  const lines = originalContent.split(/\r?\n/);
  let twoSpaceHits = 0;
  let fourSpaceHits = 0;
  let tabHits = 0;
  let singleQuotes = 0;
  let doubleQuotes = 0;
  let semiEnds = 0;
  let nonSemiJsEnds = 0;
  for (const line of lines.slice(0, 250)) {
    if (/^\t+\S/.test(line)) tabHits++;
    else if (/^ {4}\S/.test(line)) fourSpaceHits++;
    else if (/^ {2}\S/.test(line)) twoSpaceHits++;
    if (ext === "js" || ext === "jsx" || ext === "ts" || ext === "tsx" || ext === "mjs" || ext === "cjs") {
      const sq = (line.match(/'[^'\n]*'/g) ?? []).length;
      const dq = (line.match(/"[^"\n]*"/g) ?? []).length;
      singleQuotes += sq;
      doubleQuotes += dq;
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith("//") && !trimmed.startsWith("/*")) {
        if (trimmed.endsWith(";")) semiEnds++;
        else if (/^(import |export |const |let |var |return )/.test(trimmed) && !/[{([,]$/.test(trimmed)) {
          nonSemiJsEnds++;
        }
      }
    }
  }
  if (tabHits > twoSpaceHits + fourSpaceHits && tabHits >= 2) {
    inferred.useTabs = true;
  } else if (fourSpaceHits > twoSpaceHits * 2 && fourSpaceHits >= 3) {
    inferred.tabWidth = 4;
  } else if (twoSpaceHits >= 2) {
    inferred.tabWidth = 2;
  }
  if (singleQuotes + doubleQuotes >= 3) {
    inferred.singleQuote = singleQuotes >= doubleQuotes;
  }
  if (semiEnds + nonSemiJsEnds >= 3) {
    inferred.semi = semiEnds >= nonSemiJsEnds;
  }
  return inferred;
}
function detectProjectFormattingConfig(filePath, workspaceFiles, originalContent) {
  const ext = getFileExtension(filePath);
  const isFourSpaceDefault = PYTHON_EXTS.has(ext) || BRACE_LANGUAGE_EXTS.has(ext);
  const config = {
    tabWidth: isFourSpaceDefault ? 4 : 2,
    useTabs: false,
    singleQuote: ext !== "css" && ext !== "scss" && ext !== "less" && ext !== "html" && ext !== "htm" && ext !== "json",
    semi: true,
    trailingComma: "es5",
    printWidth: 100,
    endOfLine: "lf",
    insertFinalNewline: true,
    hasExplicitPrettierConfig: false
  };
  const editorConfigText = getWorkspaceFileText(workspaceFiles, ".editorconfig");
  if (editorConfigText) {
    Object.assign(config, parseEditorConfigForFile(editorConfigText, filePath));
  }
  const pyprojectText = getWorkspaceFileText(workspaceFiles, "pyproject.toml");
  if (pyprojectText && PYTHON_EXTS.has(ext)) {
    const lineLenMatch = pyprojectText.match(/line-length\s*=\s*(\d+)/i);
    if (lineLenMatch) {
      const n = Number.parseInt(lineLenMatch[1], 10);
      if (Number.isFinite(n) && n >= 60 && n <= 160) config.printWidth = n;
    }
    const indentWidthMatch = pyprojectText.match(/indent-width\s*=\s*(\d+)/i);
    if (indentWidthMatch) {
      const n = Number.parseInt(indentWidthMatch[1], 10);
      if (Number.isFinite(n) && n >= 2 && n <= 8) {
        config.tabWidth = n;
        config.explicitIndentSize = n;
      }
    }
  }
  const clangFormatText = getWorkspaceFileText(workspaceFiles, ".clang-format");
  if (clangFormatText && BRACE_LANGUAGE_EXTS.has(ext)) {
    const indentMatch = clangFormatText.match(/IndentWidth:\s*(\d+)/i);
    if (indentMatch) {
      const n = Number.parseInt(indentMatch[1], 10);
      if (Number.isFinite(n) && n >= 2 && n <= 8) {
        config.tabWidth = n;
        config.explicitIndentSize = n;
      }
    }
  }
  const applyPrettierObj = (raw) => {
    config.hasExplicitPrettierConfig = true;
    if (typeof raw.tabWidth === "number" && raw.tabWidth >= 1 && raw.tabWidth <= 8) {
      config.tabWidth = raw.tabWidth;
      config.explicitIndentSize = raw.tabWidth;
    }
    if (typeof raw.useTabs === "boolean") config.useTabs = raw.useTabs;
    if (typeof raw.singleQuote === "boolean") config.singleQuote = raw.singleQuote;
    if (typeof raw.semi === "boolean") config.semi = raw.semi;
    if (raw.trailingComma === "none" || raw.trailingComma === "es5" || raw.trailingComma === "all") {
      config.trailingComma = raw.trailingComma;
    }
    if (typeof raw.printWidth === "number" && raw.printWidth >= 40 && raw.printWidth <= 200) {
      config.printWidth = raw.printWidth;
    }
    if (raw.endOfLine === "crlf" || raw.endOfLine === "lf") {
      config.endOfLine = raw.endOfLine;
    }
  };
  const prettierrcText = getWorkspaceFileText(workspaceFiles, ".prettierrc.json") ?? getWorkspaceFileText(workspaceFiles, ".prettierrc");
  if (prettierrcText) {
    try {
      const parsed = JSON.parse(prettierrcText);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        applyPrettierObj(parsed);
      }
    } catch {
    }
  }
  if (!config.hasExplicitPrettierConfig) {
    const pkgText = getWorkspaceFileText(workspaceFiles, "package.json");
    if (pkgText) {
      try {
        const pkg = JSON.parse(pkgText);
        if (pkg?.prettier && typeof pkg.prettier === "object" && !Array.isArray(pkg.prettier)) {
          applyPrettierObj(pkg.prettier);
        }
      } catch {
      }
    }
  }
  if (!config.hasExplicitPrettierConfig && originalContent && originalContent.split("\n").length >= 10) {
    Object.assign(config, inferStyleFromExistingContent(originalContent, ext));
  }
  return config;
}
function shouldSkipFormatting(filePath, content) {
  if (!content || !content.trim()) return "empty_content";
  if (content.length > 3e5) return "file_too_large";
  const normalized = filePath.replace(/\\/g, "/").replace(/^\/+/, "");
  for (const pat of SKIP_PATH_PATTERNS) {
    if (pat.test(normalized)) return "excluded_asset_or_lockfile";
  }
  return null;
}
function stripAllWhitespace(text) {
  return text.replace(/\s+/g, "");
}
async function validateJsTsSyntax(code, ext) {
  const loaderMap = {
    js: "js",
    mjs: "js",
    cjs: "js",
    jsx: "jsx",
    ts: "ts",
    mts: "ts",
    cts: "ts",
    tsx: "tsx"
  };
  const loader = loaderMap[ext];
  if (!loader) return true;
  try {
    await esbuild.transform(code, {
      loader,
      target: "esnext",
      format: "esm"
    });
    return true;
  } catch {
    return false;
  }
}
function hasBalancedBracesAndStrings(code) {
  let depth = 0;
  let quote = null;
  let inLineComment = false;
  let inBlockComment = false;
  let escaped = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    const next = code[i + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (quote) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0 && quote === null && !inBlockComment;
}
function formatBraceLanguageSource(source, config) {
  const indentUnit = config.useTabs ? "	" : " ".repeat(config.tabWidth);
  const normalized = source.replace(/\r\n/g, "\n");
  const outLines = [];
  let currentLine = "";
  let indentLevel = 0;
  let parenDepth = 0;
  let i = 0;
  const pushCurrentLine = () => {
    const trimmed = currentLine.trim();
    if (trimmed.length > 0) {
      outLines.push(`${indentUnit.repeat(Math.max(0, indentLevel))}${trimmed}`);
    }
    currentLine = "";
  };
  const findShortInlineBraceEnd = (openIdx) => {
    const prevTrimmed = currentLine.trimEnd();
    const looksLikeInitializer = /(?:=|\breturn\b|\[|\(|,|->|:)\s*$/.test(prevTrimmed);
    if (!looksLikeInitializer) return null;
    let depth = 0;
    let q = null;
    let esc = false;
    for (let j = openIdx; j < normalized.length && j - openIdx <= 90; j++) {
      const c = normalized[j];
      if (q) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === q) q = null;
        continue;
      }
      if (c === '"' || c === "'") {
        q = c;
        continue;
      }
      if (c === "\n" || c === ";") return null;
      if (c === "{") depth++;
      else if (c === "}") {
        depth--;
        if (depth === 0) return j;
      }
    }
    return null;
  };
  while (i < normalized.length) {
    const ch = normalized[i];
    const next = normalized[i + 1];
    if (ch === "#" && currentLine.trim() === "") {
      const endOfLine = normalized.indexOf("\n", i);
      let end = endOfLine === -1 ? normalized.length : endOfLine;
      while (end < normalized.length && normalized[end - 1] === "\\") {
        const nextNl = normalized.indexOf("\n", end + 1);
        end = nextNl === -1 ? normalized.length : nextNl;
      }
      const directive = normalized.slice(i, end).trimEnd();
      outLines.push(directive);
      i = end;
      continue;
    }
    if (ch === "/" && next === "/") {
      const endOfLine = normalized.indexOf("\n", i);
      const end = endOfLine === -1 ? normalized.length : endOfLine;
      const comment = normalized.slice(i, end).trimEnd();
      if (currentLine.trim().length > 0) {
        currentLine = `${currentLine.trimEnd()} ${comment}`;
        pushCurrentLine();
      } else {
        outLines.push(`${indentUnit.repeat(Math.max(0, indentLevel))}${comment}`);
      }
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const closeIdx = normalized.indexOf("*/", i + 2);
      const end = closeIdx === -1 ? normalized.length : closeIdx + 2;
      const block = normalized.slice(i, end);
      if (block.includes("\n")) {
        pushCurrentLine();
        const blockLines = block.split("\n").map((l) => l.trim());
        blockLines.forEach((bl, idx) => {
          const prefix = indentUnit.repeat(Math.max(0, indentLevel));
          outLines.push(idx > 0 && bl.startsWith("*") ? `${prefix} ${bl}` : `${prefix}${bl}`);
        });
      } else {
        currentLine += (currentLine && !/\s$/.test(currentLine) ? " " : "") + block;
      }
      i = end;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let esc = false;
      while (j < normalized.length) {
        const c = normalized[j];
        if (esc) {
          esc = false;
        } else if (c === "\\") {
          esc = true;
        } else if (c === quote) {
          j++;
          break;
        }
        j++;
      }
      currentLine += normalized.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "(") {
      parenDepth++;
      currentLine += ch;
      i++;
      continue;
    }
    if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      currentLine += ch;
      i++;
      continue;
    }
    if (ch === "{") {
      const inlineEnd = findShortInlineBraceEnd(i);
      if (inlineEnd !== null) {
        const inlineSnippet = normalized.slice(i, inlineEnd + 1).replace(/\s+/g, " ").replace(/\{\s+/g, "{").replace(/\s+\}/g, "}");
        currentLine += (currentLine && !/\s$/.test(currentLine) ? " " : "") + inlineSnippet;
        i = inlineEnd + 1;
        continue;
      }
      const head = currentLine.trimEnd();
      currentLine = head ? `${head} {` : "{";
      pushCurrentLine();
      indentLevel++;
      i++;
      continue;
    }
    if (ch === "}") {
      pushCurrentLine();
      indentLevel = Math.max(0, indentLevel - 1);
      let k = i + 1;
      while (k < normalized.length && (normalized[k] === " " || normalized[k] === "	")) k++;
      if (normalized[k] === ";" || normalized[k] === ",") {
        currentLine = `}${normalized[k]}`;
        pushCurrentLine();
        i = k + 1;
        continue;
      }
      const rest = normalized.slice(k);
      if (/^(else|catch|finally|while)\b/.test(rest)) {
        currentLine = "} ";
        i = k;
        continue;
      }
      outLines.push(`${indentUnit.repeat(indentLevel)}}`);
      i++;
      continue;
    }
    if (ch === ";" && parenDepth === 0) {
      currentLine = `${currentLine.trimEnd()};`;
      pushCurrentLine();
      i++;
      continue;
    }
    if (ch === "\n") {
      if (currentLine.trim().length > 0) {
        pushCurrentLine();
      } else if (outLines.length > 0 && outLines[outLines.length - 1] !== "") {
        const nextNonSpace = normalized.slice(i + 1).search(/\S/);
        if (nextNonSpace !== -1 && normalized.slice(i + 1, i + 1 + nextNonSpace).includes("\n")) {
          outLines.push("");
        }
      }
      i++;
      continue;
    }
    if (ch === " " || ch === "	") {
      if (currentLine.length > 0 && !currentLine.endsWith(" ")) {
        currentLine += " ";
      }
      i++;
      continue;
    }
    currentLine += ch;
    i++;
  }
  pushCurrentLine();
  const collapsed = outLines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!collapsed) return source;
  const finalOut = config.insertFinalNewline ? `${collapsed}
` : collapsed;
  if (stripAllWhitespace(finalOut) !== stripAllWhitespace(source)) {
    return source;
  }
  return finalOut;
}
function formatPythonSource(source, config) {
  const indentUnit = config.useTabs ? "	" : " ".repeat(config.explicitIndentSize ?? 4);
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const outLines = [];
  let inTripleQuote = null;
  const findClosingTripleQuote = (line, startIdx, delim) => {
    let idx = startIdx;
    while (idx < line.length) {
      const found = line.indexOf(delim, idx);
      if (found === -1) return -1;
      let backslashes = 0;
      for (let k = found - 1; k >= 0 && line[k] === "\\"; k--) backslashes++;
      if (backslashes % 2 === 0) return found;
      idx = found + 3;
    }
    return -1;
  };
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const rawLine = lines[lineIdx];
    if (inTripleQuote) {
      outLines.push(rawLine);
      const closeIdx = findClosingTripleQuote(rawLine, 0, inTripleQuote);
      if (closeIdx !== -1) {
        inTripleQuote = null;
      }
      continue;
    }
    let scanQuote = null;
    let scanTriple = null;
    let esc = false;
    for (let j = 0; j < rawLine.length; j++) {
      const c = rawLine[j];
      if (scanTriple) {
        if (rawLine.startsWith(scanTriple, j)) {
          scanTriple = null;
          j += 2;
        }
        continue;
      }
      if (scanQuote) {
        if (esc) esc = false;
        else if (c === "\\") esc = true;
        else if (c === scanQuote) scanQuote = null;
        continue;
      }
      if (c === "#") break;
      if (rawLine.startsWith('"""', j) || rawLine.startsWith("'''", j)) {
        scanTriple = rawLine.slice(j, j + 3);
        j += 2;
        continue;
      }
      if (c === '"' || c === "'") {
        scanQuote = c;
      }
    }
    const strippedRight = rawLine.replace(/[ \t]+$/g, "");
    const indentNormalized = strippedRight.replace(/^\t+/, (tabs) => indentUnit.repeat(tabs.length));
    if (scanTriple) {
      inTripleQuote = scanTriple;
      outLines.push(indentNormalized);
      continue;
    }
    const defMatch = indentNormalized.match(
      /^([ \t]*)((?:async\s+)?def\s+[A-Za-z_][A-Za-z0-9_]*\s*\([^()]*\)\s*(?:->\s*[^:#]+)?):\s+(.+)$/
    );
    const classMatch = !defMatch ? indentNormalized.match(/^([ \t]*)(class\s+[A-Za-z_][A-Za-z0-9_]*(?:\([^()]*\))?):\s+(.+)$/) : null;
    const match = defMatch ?? classMatch;
    if (match) {
      const [, leadingIndent, header, body] = match;
      const trimmedBody = body.trim();
      if (trimmedBody && !trimmedBody.startsWith("#")) {
        if (leadingIndent === "" && outLines.length > 0) {
          let trailingEmpty = 0;
          for (let k = outLines.length - 1; k >= 0 && outLines[k] === ""; k--) trailingEmpty++;
          const lastCodeLine = outLines.slice().reverse().find((l) => l.trim() !== "");
          if (lastCodeLine && !lastCodeLine.startsWith("@") && !lastCodeLine.startsWith("#")) {
            while (trailingEmpty < 2) {
              outLines.push("");
              trailingEmpty++;
            }
          }
        }
        outLines.push(`${leadingIndent}${header}:`);
        outLines.push(`${leadingIndent}${indentUnit}${trimmedBody}`);
        continue;
      }
    }
    if (/^(?:async\s+)?def\s+|^class\s+/.test(indentNormalized) && outLines.length > 0) {
      let trailingEmpty = 0;
      for (let k = outLines.length - 1; k >= 0 && outLines[k] === ""; k--) trailingEmpty++;
      const lastNonEmpty = outLines.slice().reverse().find((l) => l.trim() !== "");
      if (lastNonEmpty && !lastNonEmpty.startsWith("@") && !lastNonEmpty.startsWith("#")) {
        while (trailingEmpty < 2) {
          outLines.push("");
          trailingEmpty++;
        }
      }
    }
    outLines.push(indentNormalized);
  }
  const collapsed = outLines.join("\n").replace(/\n{4,}/g, "\n\n\n").replace(/^\n+/, "").replace(/\n+$/, "");
  if (!collapsed) return source;
  return config.insertFinalNewline ? `${collapsed}
` : collapsed;
}
async function formatSourceCode(options) {
  const { filePath, content, workspaceFiles, originalContent, isSurgicalEdit } = options;
  const skipReason = shouldSkipFormatting(filePath, content);
  if (skipReason) {
    return { formatted: content, changed: false, formatterUsed: "none", skippedReason: skipReason };
  }
  const ext = getFileExtension(filePath);
  const config = detectProjectFormattingConfig(filePath, workspaceFiles, originalContent);
  const prettierParser = PRETTIER_PARSER_BY_EXT[ext];
  const runCoreFormat = async (targetText) => {
    if (prettierParser) {
      try {
        if (prettierParser === "json") {
          JSON.parse(targetText);
        } else if (prettierParser === "babel" || prettierParser === "typescript") {
          const inputValid = await validateJsTsSyntax(targetText, ext);
          if (!inputValid) {
            return {
              formatted: targetText,
              formatterUsed: "prettier-skipped-invalid-syntax",
              skippedReason: "input_syntax_error"
            };
          }
        } else if (prettierParser === "css" || prettierParser === "scss" || prettierParser === "less") {
          if (!hasBalancedBracesAndStrings(targetText)) {
            return {
              formatted: targetText,
              formatterUsed: "prettier-skipped-unbalanced-css",
              skippedReason: "input_syntax_error"
            };
          }
        }
        const formatted = await prettier.format(targetText, {
          filepath: filePath,
          parser: prettierParser,
          tabWidth: config.tabWidth,
          useTabs: config.useTabs,
          singleQuote: prettierParser === "css" || prettierParser === "scss" || prettierParser === "less" || prettierParser === "html" || prettierParser === "json" ? false : config.singleQuote,
          semi: config.semi,
          trailingComma: prettierParser === "json" ? "none" : config.trailingComma,
          printWidth: config.printWidth,
          endOfLine: config.endOfLine
        });
        if (prettierParser === "json") {
          JSON.parse(formatted);
        } else if (prettierParser === "babel" || prettierParser === "typescript") {
          const outputValid = await validateJsTsSyntax(formatted, ext);
          if (!outputValid) {
            return {
              formatted: targetText,
              formatterUsed: "prettier-reverted",
              skippedReason: "output_syntax_check_failed"
            };
          }
        } else if (prettierParser === "css" || prettierParser === "scss" || prettierParser === "less") {
          if (!hasBalancedBracesAndStrings(formatted)) {
            return {
              formatted: targetText,
              formatterUsed: "prettier-reverted",
              skippedReason: "output_syntax_check_failed"
            };
          }
        }
        return {
          formatted,
          formatterUsed: `prettier:${prettierParser}`
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: "prettier-fallback",
          skippedReason: "prettier_parse_error"
        };
      }
    }
    if (PYTHON_EXTS.has(ext)) {
      try {
        const formatted = formatPythonSource(targetText, config);
        return {
          formatted,
          formatterUsed: "python-pep8-formatter"
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: "python-fallback",
          skippedReason: "formatter_error"
        };
      }
    }
    if (BRACE_LANGUAGE_EXTS.has(ext)) {
      try {
        if (!hasBalancedBracesAndStrings(targetText)) {
          return {
            formatted: targetText,
            formatterUsed: "brace-skipped-unbalanced",
            skippedReason: "unbalanced_braces"
          };
        }
        const formatted = formatBraceLanguageSource(targetText, config);
        return {
          formatted,
          formatterUsed: `brace-formatter:${ext}`
        };
      } catch {
        return {
          formatted: targetText,
          formatterUsed: "brace-fallback",
          skippedReason: "formatter_error"
        };
      }
    }
    const cleanLines = targetText.replace(/\r\n/g, "\n").split("\n").map((line) => line.replace(/[ \t]+$/g, ""));
    const normalized = cleanLines.join("\n").replace(/\n{4,}$/g, "\n\n\n");
    const finalNormalized = config.insertFinalNewline ? normalized.endsWith("\n") ? normalized : `${normalized}
` : normalized;
    return {
      formatted: finalNormalized,
      formatterUsed: "whitespace-normalizer"
    };
  };
  if (isSurgicalEdit && originalContent && originalContent !== content) {
    const origLines = originalContent.replace(/\r\n/g, "\n").split("\n");
    const nextLines = content.replace(/\r\n/g, "\n").split("\n");
    if (origLines.length >= 40) {
      let prefixLen = 0;
      const minLen = Math.min(origLines.length, nextLines.length);
      while (prefixLen < minLen && origLines[prefixLen] === nextLines[prefixLen]) {
        prefixLen++;
      }
      let suffixLen = 0;
      while (suffixLen < minLen - prefixLen && origLines[origLines.length - 1 - suffixLen] === nextLines[nextLines.length - 1 - suffixLen]) {
        suffixLen++;
      }
      const unchangedCount = prefixLen + suffixLen;
      if (unchangedCount >= Math.floor(origLines.length * 0.6)) {
        const origCheck = await runCoreFormat(originalContent);
        const origCheckLines = origCheck.formatted.replace(/\r\n/g, "\n").split("\n");
        let origDiffLines = 0;
        const cmpLen = Math.max(origLines.length, origCheckLines.length);
        for (let idx = 0; idx < cmpLen; idx++) {
          if (origLines[idx] !== origCheckLines[idx]) origDiffLines++;
        }
        if (origDiffLines > 15) {
          const middleRaw = nextLines.slice(prefixLen, nextLines.length - suffixLen).join("\n");
          if (middleRaw.trim()) {
            const middleRes = await runCoreFormat(middleRaw);
            if (!middleRes.skippedReason && middleRes.formatted !== middleRaw) {
              const middleFormattedLines = middleRes.formatted.replace(/\n$/, "").split("\n");
              const stitched = [
                ...origLines.slice(0, prefixLen),
                ...middleFormattedLines,
                ...origLines.slice(origLines.length - suffixLen)
              ].join("\n");
              const finalStitched = originalContent.endsWith("\n") && !stitched.endsWith("\n") ? `${stitched}
` : stitched;
              return {
                formatted: finalStitched,
                changed: finalStitched !== content,
                formatterUsed: `${middleRes.formatterUsed}:surgical`
              };
            }
          }
          return {
            formatted: content,
            changed: false,
            formatterUsed: "surgical-preserved"
          };
        }
      }
    }
  }
  const res = await runCoreFormat(content);
  return {
    formatted: res.formatted,
    changed: res.formatted !== content,
    formatterUsed: res.formatterUsed,
    skippedReason: res.skippedReason
  };
}

// server/agentLifecycle.ts
function computeLineDeltaStats(originalContent, proposedContent) {
  if (!originalContent && !proposedContent) return { additions: 0, deletions: 0 };
  if (!originalContent) {
    return { additions: proposedContent.split("\n").length, deletions: 0 };
  }
  if (!proposedContent) {
    return { additions: 0, deletions: originalContent.split("\n").length };
  }
  if (originalContent === proposedContent) {
    return { additions: 0, deletions: 0 };
  }
  const oldLines = originalContent.split("\n");
  const newLines = proposedContent.split("\n");
  if (oldLines.length * newLines.length > 25e4) {
    const oldSet = new Set(oldLines);
    const newSet = new Set(newLines);
    let additions = 0;
    let deletions = 0;
    for (const l of newLines) if (!oldSet.has(l)) additions++;
    for (const l of oldLines) if (!newSet.has(l)) deletions++;
    return {
      additions: Math.max(additions, Math.max(0, newLines.length - oldLines.length)),
      deletions: Math.max(deletions, Math.max(0, oldLines.length - newLines.length))
    };
  }
  let prefix = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefix < minLen && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLen - prefix && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) {
    suffix++;
  }
  const aSlice = oldLines.slice(prefix, oldLines.length - suffix);
  const bSlice = newLines.slice(prefix, newLines.length - suffix);
  const n = aSlice.length;
  const m = bSlice.length;
  const dp = new Uint32Array((n + 1) * (m + 1));
  const width = m + 1;
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      if (aSlice[i - 1] === bSlice[j - 1]) {
        dp[i * width + j] = dp[(i - 1) * width + (j - 1)] + 1;
      } else {
        const up = dp[(i - 1) * width + j];
        const left = dp[i * width + (j - 1)];
        dp[i * width + j] = up >= left ? up : left;
      }
    }
  }
  const lcs = dp[n * width + m];
  return {
    deletions: Math.max(0, n - lcs),
    additions: Math.max(0, m - lcs)
  };
}
function sanitizeModelProgressText(rawText) {
  const trimmed = rawText.trim();
  if (!trimmed) return "";
  const withoutCodeBlocks = trimmed.replace(/```[\s\S]*?```/g, "").trim();
  if (!withoutCodeBlocks) return "";
  const paragraphs = withoutCodeBlocks.split(/\n{2,}/).map((p) => p.replace(/\s+/g, " ").trim()).filter((p) => p.length >= 12 && !/^\{.*\}$/.test(p));
  if (paragraphs.length === 0) return "";
  const candidate = paragraphs[0];
  if (candidate.length <= 280) return candidate;
  const sentenceCut = candidate.slice(0, 275).lastIndexOf(". ");
  if (sentenceCut > 80) return candidate.slice(0, sentenceCut + 1);
  return `${candidate.slice(0, 272)}...`;
}
var MilestoneProgressTracker = class {
  constructor() {
    this.seq = 0;
    this.updates = [];
    this.lastPhase = null;
    this.emittedKeys = /* @__PURE__ */ new Set();
    this.sawInspection = false;
    this.sawImplementation = false;
    this.sawVerificationFailure = false;
  }
  getUpdates() {
    return [...this.updates];
  }
  recordModelProse(rawText, phaseHint) {
    const clean = sanitizeModelProgressText(rawText);
    if (!clean) return null;
    const normalizedKey = clean.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (this.emittedKeys.has(normalizedKey)) return null;
    const phase = phaseHint ?? this.lastPhase ?? "understanding";
    if (this.updates.length >= 8 && phase !== "diagnosing" && phase !== "verifying") {
      return null;
    }
    this.emittedKeys.add(normalizedKey);
    this.lastPhase = phase;
    const update = {
      id: `prog-${++this.seq}`,
      timestamp: Date.now(),
      phase,
      message: clean
    };
    this.updates.push(update);
    return update;
  }
  recordExecutionMilestone(params) {
    if (params.category === "inspection") {
      this.sawInspection = true;
      return null;
    }
    if (params.category === "planning") {
      if (this.lastPhase === null && !params.hasModelSpokenThisStep) {
        return this.emitMilestone("planning", "Prepared an implementation plan and started working through the tasks.");
      }
      return null;
    }
    if (params.category === "file") {
      if (!this.sawImplementation) {
        this.sawImplementation = true;
        if (!params.hasModelSpokenThisStep) {
          const msg = this.sawInspection ? "I have finished examining the existing project structure and am now implementing the changes." : "I am implementing the requested workspace files and structure.";
          return this.emitMilestone("implementing", msg);
        }
        this.lastPhase = "implementing";
      }
      return null;
    }
    if (params.category === "test" || params.category === "build" || params.category === "diagnostic") {
      if (params.status === "error") {
        this.sawVerificationFailure = true;
        if (!params.hasModelSpokenThisStep) {
          const reason = params.detail ? `: ${params.detail.slice(0, 90)}` : "";
          return this.emitMilestone(
            "diagnosing",
            `Verification encountered an issue${reason}. I am diagnosing the error and preparing a fix.`,
            `error:${params.title}`
          );
        }
        this.lastPhase = "diagnosing";
        return null;
      }
      if (params.status === "success") {
        if (this.sawVerificationFailure) {
          this.sawVerificationFailure = false;
          if (!params.hasModelSpokenThisStep) {
            return this.emitMilestone(
              "verifying",
              "The fix resolved the issue and verification is now passing.",
              `recovered:${this.seq}`
            );
          }
        } else if (this.lastPhase !== "testing" && !params.hasModelSpokenThisStep) {
          return this.emitMilestone(
            "testing",
            this.sawImplementation ? "The initial implementation is complete. I am now testing and verifying the changes." : "Running project verification and automated checks."
          );
        }
      }
    }
    return null;
  }
  emitMilestone(phase, message, dedupeKey) {
    const key = dedupeKey ?? `phase:${phase}`;
    if (this.emittedKeys.has(key)) return null;
    if (this.lastPhase === phase && !dedupeKey) return null;
    this.emittedKeys.add(key);
    this.lastPhase = phase;
    const update = {
      id: `prog-${++this.seq}`,
      timestamp: Date.now(),
      phase,
      message
    };
    this.updates.push(update);
    return update;
  }
};
function buildChangedFilesSummary(proposals, buildMode) {
  const summaries = [];
  for (const prop of proposals) {
    if (prop.action !== "create" && prop.action !== "edit" && prop.action !== "delete" && prop.action !== "rename" && prop.action !== "create_folder" && prop.action !== "delete_bulk") {
      continue;
    }
    const { additions, deletions } = prop.action === "create" || prop.action === "edit" || prop.action === "delete" ? computeLineDeltaStats(prop.originalContent, prop.proposedContent) : { additions: 0, deletions: 0 };
    const status = prop.status === "rejected" ? "rejected" : prop.status === "approved" || buildMode ? "applied" : "pending";
    summaries.push({
      path: prop.path,
      newPath: prop.newPath,
      action: prop.action,
      purpose: prop.rationale || `${prop.action} ${prop.path}`,
      status,
      additions,
      deletions,
      proposalId: prop.id,
      formatterUsed: prop.formatterUsed
    });
  }
  return summaries;
}
function buildPostToolSynthesisPrompt(params) {
  const { prompt, report, executionEvents, changedFilesSummary, hitMaxIterations } = params;
  const fileLines = changedFilesSummary.length > 0 ? changedFilesSummary.slice(0, 30).map(
    (f) => `- [${f.action.toUpperCase()} / ${f.status}] ${f.path}${f.newPath ? ` -> ${f.newPath}` : ""} (+${f.additions}/-${f.deletions}) \u2014 ${f.purpose}`
  ).join("\n") : "- No workspace files were modified.";
  const commandAndTestEvents = executionEvents.filter(
    (e) => e.category === "command" || e.category === "test" || e.category === "build"
  );
  const runLines = commandAndTestEvents.length > 0 ? commandAndTestEvents.slice(-12).map(
    (e) => `- [${e.status.toUpperCase()}${typeof e.exitCode === "number" ? ` exit=${e.exitCode}` : ""}] ${e.command || e.title}${e.output ? ` :: ${e.output.replace(/\s+/g, " ").slice(0, 200)}` : ""}`
  ).join("\n") : "- No terminal commands or test runs were executed.";
  const outstanding = report.outstandingIssues.length > 0 ? `Outstanding Issues:
${report.outstandingIssues.map((i) => `- ${i}`).join("\n")}` : "Outstanding Issues: None.";
  return [
    hitMaxIterations ? "The execution step limit was reached after running tools. Now write your final natural-language response to the user strictly reflecting what was completed and what remains." : "All tool operations have now finished. Write a clear, concise, professional final natural-language response to the user summarizing your completed work.",
    "",
    `Original User Request: ${prompt}`,
    "",
    "Verified File Changes:",
    fileLines,
    "",
    "Verified Commands / Builds / Tests:",
    runLines,
    "",
    `Errors Diagnosed & Recovered: ${report.errorsRecovered}`,
    `Screenshots Captured: ${report.screenshotsCount} (Vision Inspected: ${report.visionInspectionsCount})`,
    outstanding,
    "",
    "Rules for your final response:",
    "1. Ground every statement strictly in the verified results above. Do NOT invent tests, files, or passing checks that did not happen.",
    "2. Explain what changed, why, how it was verified (actual commands/tests and outcomes), any errors diagnosed/fixed, and any remaining limitations or unexecuted steps.",
    "3. Do NOT dump full file contents into your response; summarize cleanly in natural language."
  ].join("\n");
}
function buildGroundedFallbackReply(params) {
  const { report, changedFilesSummary, executionEvents } = params;
  const parts = [];
  const fileChanges = changedFilesSummary.filter(
    (f) => f.action === "create" || f.action === "edit" || f.action === "delete" || f.action === "rename"
  );
  if (fileChanges.length > 0) {
    parts.push(
      `Completed ${fileChanges.length} workspace file update${fileChanges.length === 1 ? "" : "s"}: ${fileChanges.slice(0, 8).map((f) => `\`${f.path}\``).join(", ")}${fileChanges.length > 8 ? ` (+${fileChanges.length - 8} more)` : ""}.`
    );
  } else {
    parts.push("Completed workspace inspection.");
  }
  const testAndBuildEvents = executionEvents.filter(
    (e) => e.category === "test" || e.category === "build" || e.category === "command"
  );
  if (testAndBuildEvents.length > 0) {
    const passedCount = testAndBuildEvents.filter((e) => e.status === "success").length;
    const failedCount = testAndBuildEvents.filter((e) => e.status === "error").length;
    parts.push(
      `Executed ${testAndBuildEvents.length} command/verification step${testAndBuildEvents.length === 1 ? "" : "s"} (${passedCount} passed${failedCount > 0 ? `, ${failedCount} failed` : ""}).`
    );
  }
  if (report.errorsRecovered > 0) {
    parts.push(`Diagnosed and resolved ${report.errorsRecovered} error${report.errorsRecovered === 1 ? "" : "s"} during execution.`);
  }
  if (report.outstandingIssues.length > 0) {
    parts.push(`Remaining issue${report.outstandingIssues.length === 1 ? "" : "s"}: ${report.outstandingIssues.slice(0, 3).join("; ")}.`);
  }
  return parts.join(" ");
}

// server.ts
var __filename = fileURLToPath2(import.meta.url);
var __dirname = path12.dirname(__filename);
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
- Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University.
- When asked who created HCE, who built it, or about its origins, always state that it was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. Never claim or mention any external code editor.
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
7. Free Website Hosting Platforms & Live Deployment:
   - HCE Agent can configure and deploy projects to free website hosting providers using \`deploy_to_free_hosting\`:
     * HCE Live Server Preview: instant preview and testing at \`/api/preview/<project>/index.html\` with built-in AI proxy and live reloads.
     * GitHub Pages: automated workflow \`.github/workflows/deploy.yml\` with free hosting at \`https://<user>.github.io/<project>/\`.
     * Vercel: free static and SPA hosting at \`https://<project>.vercel.app\` via \`vercel.json\` rewrites.
     * Netlify: free global CDN hosting at \`https://<project>.netlify.app\` via \`netlify.toml\` and drag-and-drop or CLI deploy.
     * Cloudflare Pages: free edge deployment at \`https://<project>.pages.dev\` via \`wrangler.toml\`.
     * Firebase Hosting: free Google global CDN hosting at \`https://<project>.web.app\` via \`firebase.json\`.
     * Render & Surge: zero-cost fast static publishing.
   - Always provide the user with the direct, clickable link to their live website or preview.
8. Packaging Applications for Any Operating System:
   - HCE includes \`build_deliverable_package\` supporting all major platforms:
     * Windows: \`.exe\` standalone binary or Python PyInstaller + InnoSetup installer kit (\`windows-exe\` or \`desktop-python\`).
     * macOS: \`.dmg\` drag-and-drop disk image installer (\`macos-dmg\`).
     * Linux: \`.AppImage\` self-contained executable runnable across all Linux distributions (\`linux-appimage\`).
     * Android: \`.apk\` installation package or complete Android Studio Gradle kit (\`android-apk\`).
     * Universal: \`.zip\` complete project archive with all dependencies and scripts (\`source-zip\`).
   - Use \`build_deliverable_package\` whenever the user asks to package, export, or generate an installer for any OS.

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
  try {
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
  } catch {
    return false;
  }
}
async function startServer(options = {}) {
  const appRootDir = options.appRootDir ? path12.resolve(options.appRootDir) : resolveAppRootDir(import.meta.url, __dirname);
  const userDataDir = options.userDataDir ? path12.resolve(options.userDataDir) : void 0;
  const distDir = options.distDir ? path12.resolve(options.distDir) : path12.resolve(appRootDir, "dist");
  const envLoadSummary = loadHceEnv({ appRootDir, userDataDir, cwd: process.cwd() });
  const isProd = options.isProd !== void 0 ? options.isProd : process.env.NODE_ENV === "production";
  const desktopMode = Boolean(options.desktopMode);
  const listenHost = desktopMode ? "127.0.0.1" : options.host ?? process.env.HOST ?? "0.0.0.0";
  const portArgIdx = process.argv.indexOf("--port");
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const serverPort = typeof options.port === "number" && Number.isFinite(options.port) && options.port >= 0 ? options.port : Number.isFinite(cliPort) && cliPort > 0 ? cliPort : isProd ? Number(process.env.PORT) || 3e3 : 3e3;
  let resolvedListenPort = typeof serverPort === "number" && serverPort > 0 ? serverPort : 3e3;
  const actualPortForTool = () => resolvedListenPort;
  const resolveAiClient = options.aiClientFactory ?? createGeminiClient;
  if (envLoadSummary.loadedFiles.length > 0) {
    const provList = envLoadSummary.configuredProviders.length > 0 ? envLoadSummary.configuredProviders.join(", ") : "none";
    console.log(`[HCE] Loaded .env configuration (configured providers: ${provList})`);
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
  const localWorkspaceRootsBySid = /* @__PURE__ */ new Map();
  const isLoopbackRequest = (req) => {
    const xff = req.headers["x-forwarded-for"];
    if (xff && String(xff).trim()) return false;
    const remote = req.socket.remoteAddress || "";
    return remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1";
  };
  const canBindLocalWorkspace = (req) => desktopMode || isLoopbackRequest(req) || process.env.HCE_ALLOW_LOCAL_WORKSPACE === "true";
  const resolveAuthorizedLocalRoot = (req, sid) => {
    const sessionBound = localWorkspaceRootsBySid.get(sid);
    if (sessionBound && canBindLocalWorkspace(req)) {
      return sessionBound;
    }
    const envRoot = process.env.HCE_WORKSPACE_ROOT?.trim();
    return envRoot || void 0;
  };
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
    const providerSnapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({
      ok: true,
      service: "hafiz-code-editor",
      geminiConfigured: !isPlaceholderOrEmptyApiKey(process.env.GEMINI_API_KEY),
      configuredProviders: Object.values(providerSnapshot.providers).filter((p) => p.configured).map((p) => p.providerId)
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
  app.get("/api/config/providers", requireApiSession, (_req, res) => {
    const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, ...snapshot });
  });
  app.post("/api/config/providers/:providerId", requireApiSession, authRateLimiter, (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};
      const provider = saveAiProviderCredentials(providerId, body, {
        appRootDir,
        userDataDir,
        cwd: process.cwd()
      });
      const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
      res.json({ ok: true, provider, ...snapshot });
    } catch (err) {
      res.status(400).json({
        error: redactProviderSecrets(
          err instanceof Error ? err.message : "Unable to save provider credentials."
        )
      });
    }
  });
  app.delete("/api/config/providers/:providerId", requireApiSession, authRateLimiter, (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    const provider = clearAiProviderCredentials(providerId, {
      appRootDir,
      userDataDir,
      cwd: process.cwd()
    });
    const snapshot = getAllAiProviderConfigStatus({ appRootDir, userDataDir, cwd: process.cwd() });
    res.json({ ok: true, provider, ...snapshot });
  });
  app.post("/api/config/providers/:providerId/test", requireApiSession, authRateLimiter, async (req, res) => {
    const providerId = req.params.providerId;
    if (!isAiProviderId(providerId)) {
      res.status(400).json({ error: `Unsupported AI provider: ${providerId}` });
      return;
    }
    try {
      const result = await testAiProviderConnection(providerId);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({
        error: redactProviderSecrets(
          err instanceof Error ? err.message : "Unable to test provider connection."
        )
      });
    }
  });
  app.get("/api/toolchain/status", requireApiSession, async (req, res) => {
    try {
      const localRoot = req.hceSession ? resolveAuthorizedLocalRoot(req, req.hceSession.sid) : void 0;
      const report = await detectInstalledToolchains(localRoot);
      res.json({ ok: true, ...report });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to inspect installed toolchains."
      });
    }
  });
  app.get("/api/terminal/environment", requireApiSession, async (req, res) => {
    try {
      const sid = req.hceSession.sid;
      const localWorkspaceRoot = resolveAuthorizedLocalRoot(req, sid);
      const report = await detectInstalledToolchains(localWorkspaceRoot);
      res.json({
        ok: true,
        platform: process.platform,
        osLabel: getPlatformOsLabel(process.platform),
        arch: process.arch,
        hostname: os9.hostname(),
        desktopMode,
        allowLocalWorkspace: canBindLocalWorkspace(req),
        executionMode: localWorkspaceRoot ? "local" : "cloud-sandbox",
        localWorkspaceRoot: localWorkspaceRoot ?? null,
        sandboxBaseDir: getSandboxBaseDir(),
        defaultShellId: report.defaultShellId,
        shells: report.shells,
        venv: report.venv,
        pythonDiagnostics: report.pythonDiagnostics,
        toolchains: report.toolchains
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to inspect terminal environment."
      });
    }
  });
  app.post("/api/terminal/local-workspace", requireApiSession, execRateLimiter, async (req, res) => {
    try {
      if (!canBindLocalWorkspace(req)) {
        res.status(403).json({
          error: "Local filesystem workspace binding is only available on localhost/desktop sessions. Remote web sessions run in the isolated cloud sandbox."
        });
        return;
      }
      const sid = req.hceSession.sid;
      const body = req.body;
      const rawDir = typeof body?.directoryPath === "string" ? body.directoryPath.trim() : "";
      if (!rawDir) {
        localWorkspaceRootsBySid.delete(sid);
        res.json({ ok: true, executionMode: "cloud-sandbox", localWorkspaceRoot: null });
        return;
      }
      const resolved = path12.resolve(rawDir);
      const st = await fs10.promises.stat(resolved).catch(() => null);
      if (!st || !st.isDirectory()) {
        res.status(400).json({ error: `Directory does not exist: ${resolved}` });
        return;
      }
      const real = await fs10.promises.realpath(resolved);
      localWorkspaceRootsBySid.set(sid, real);
      res.json({
        ok: true,
        executionMode: "local",
        localWorkspaceRoot: real
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to bind local workspace directory."
      });
    }
  });
  app.get("/api/terminal/sessions", requireApiSession, (req, res) => {
    const sessions = terminalSessionManager.listSessions(req.hceSession.sid);
    res.json({ ok: true, sessions });
  });
  app.post("/api/terminal/sessions", requireApiSession, execRateLimiter, async (req, res) => {
    try {
      const sid = req.hceSession.sid;
      const body = req.body;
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
      const folders = [];
      if (Array.isArray(body?.folders)) {
        for (const f of body.folders) {
          if (typeof f === "string") {
            const checked = validateWorkspaceRelativePath(f, { allowEmpty: true });
            if (checked.ok && checked.path) folders.push(checked.path);
          }
        }
      }
      const session = await terminalSessionManager.createSession({
        ownerSid: sid,
        workspaceSessionKey: typeof body?.workspaceSessionKey === "string" && body.workspaceSessionKey.trim() ? `${sid}:${body.workspaceSessionKey.trim()}` : `${sid}:interactive`,
        workspaceName: typeof body?.workspaceName === "string" && body.workspaceName.trim() ? body.workspaceName.trim() : "workspace",
        localWorkspaceRoot: resolveAuthorizedLocalRoot(req, sid),
        shellId: typeof body?.shellId === "string" ? body.shellId : void 0,
        title: typeof body?.title === "string" ? body.title : void 0,
        initialRelCwd: typeof body?.initialRelCwd === "string" ? body.initialRelCwd : void 0,
        cols: typeof body?.cols === "number" ? body.cols : void 0,
        rows: typeof body?.rows === "number" ? body.rows : void 0,
        files: filesList,
        folders
      });
      res.json({ ok: true, session });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : "Failed to create interactive terminal session."
      });
    }
  });
  app.delete("/api/terminal/sessions/:id", requireApiSession, async (req, res) => {
    const killed = await terminalSessionManager.killSession(req.params.id || "", req.hceSession.sid);
    res.json({ ok: true, killed });
  });
  app.post("/api/terminal/sync", requireApiSession, execRateLimiter, async (req, res) => {
    try {
      const sid = req.hceSession.sid;
      const body = req.body;
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId.trim() : "";
      if (!sessionId) {
        res.status(400).json({ error: "sessionId is required." });
        return;
      }
      let filesList;
      if (body?.files !== void 0) {
        filesList = [];
        const entries = Array.isArray(body.files) ? body.files : body.files && typeof body.files === "object" ? Object.values(body.files) : [];
        for (const item of entries) {
          if (item && typeof item === "object") {
            const f = item;
            if (typeof f.path === "string" && typeof f.content === "string") {
              const checked = validateWorkspaceRelativePath(f.path);
              if (checked.ok) {
                filesList.push({ path: checked.path, content: f.content });
              }
            }
          }
        }
      }
      const folders = Array.isArray(body?.folders) ? body.folders.filter((f) => typeof f === "string").map((f) => validateWorkspaceRelativePath(f, { allowEmpty: true })).filter((r) => r.ok && Boolean(r.path)).map((r) => r.path) : void 0;
      const synced = await terminalSessionManager.syncSessionFiles({
        sessionId,
        ownerSid: sid,
        files: filesList,
        folders
      });
      if (!synced) {
        res.status(404).json({ error: "Interactive terminal session not found." });
        return;
      }
      res.json({ ok: true, ...synced });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : "Failed to sync terminal files."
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
    if (!safePath || !fs10.existsSync(safePath)) {
      res.status(404).json({ error: "Build artifact not found or expired." });
      return;
    }
    res.download(safePath, path12.basename(safePath));
  });
  app.get("/api/updates/check", async (_req, res) => {
    let currentVersion = "1.0.0";
    try {
      const pkgRaw = fs10.readFileSync(path12.resolve(appRootDir, "package.json"), "utf8");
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
        nonce: crypto7.randomBytes(12).toString("hex")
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
      const previewId = canReuse ? existingSess.id : crypto7.randomBytes(12).toString("hex");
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
  app.get("/api/agent/screenshots/:shotId", (req, res) => {
    const shotId = (req.params.shotId || "").trim();
    const token = typeof req.query.token === "string" ? req.query.token : "";
    const verified = verifyScopedToken(token, "screenshot");
    const artifact = getCapturedScreenshot(shotId);
    if (!verified || !artifact || verified.shotId !== shotId || verified.sid !== artifact.ownerSid) {
      res.status(401).send("Unauthorized screenshot access.");
      return;
    }
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "no-store");
    res.send(artifact.pngBuffer);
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
    if (fallbackHtml !== void 0 && (cleanPath === "index.html" || !path12.extname(cleanPath))) {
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
      const shellId = typeof body?.shellId === "string" ? body.shellId : void 0;
      const requestedLocalRoot = typeof body?.localWorkspaceRoot === "string" && canBindLocalWorkspace(req) ? body.localWorkspaceRoot.trim() : void 0;
      const effectiveLocalRoot = requestedLocalRoot || resolveAuthorizedLocalRoot(req, req.hceSession.sid);
      if (wantsStream) {
        res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.flushHeaders?.();
        res.setTimeout?.(0);
        streamStarted = true;
      }
      const isAgentCall = clientSessionId.startsWith("agent-");
      const result = await runWorkspaceCommand({
        sessionId,
        workspaceName,
        command,
        cwd,
        files: filesList,
        folders,
        localWorkspaceRoot: effectiveLocalRoot,
        shellId,
        timeoutMs,
        gitContext,
        callerContext: isAgentCall ? "agent" : "human",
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
      const ai = resolveAiClient();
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
      const buildMode = Boolean(body.buildMode);
      const reasoning = "deep";
      const workspace = body.workspace;
      const requestStartedAt = Date.now();
      const startedWithEmptyWorkspace = !workspace.name.trim() && workspace.files.length === 0;
      const buildIntent = detectProjectBuildIntent(prompt);
      const enforcePlanningLoops = !buildMode && requiresStructuredPlanningLoop(prompt);
      const planManager = new IterativePlanManager();
      let proposalSeq = 0;
      const nextProposalId = () => `prop-${Date.now()}-${++proposalSeq}`;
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
      const executionEvents = [];
      const progressTracker = new MilestoneProgressTracker();
      const recentBuildLogs = [];
      let latestDiagnostics = [];
      let executionChecklist = [];
      const deliverables = [];
      const capturedScreenshots = [];
      const ledger = new AgentTaskLedger(prompt);
      let buildFailureLoops = 0;
      let suggestedWorkspaceName = "";
      let workspaceRootAlias = "";
      const stripRedundantRootPrefix = (cleanPath) => {
        if (!workspaceRootAlias) return cleanPath;
        if (cleanPath.startsWith(`${workspaceRootAlias}/`)) {
          const stripped = cleanPath.slice(workspaceRootAlias.length + 1);
          if (stripped && !fileMap.has(cleanPath)) {
            return stripped;
          }
        }
        return cleanPath;
      };
      let lastVerifyPassed = false;
      let lastVerifyAfterFinalEdit = false;
      let lastLaunchedUrl = "";
      let hasCapturedScreenshot = false;
      let hasInspectedScreenshot = false;
      let unresolvedVisualDefects = 0;
      let nudgesUsed = 0;
      let readFilesCount = (body.contextFiles ?? []).length;
      let hasPlan = false;
      let eventSeq = 0;
      let toolExecutionsCount = 0;
      let lastStepHadModelProse = false;
      const getMergedWorkspaceMap = () => applyStagedChangesToVirtualMap(workspace.files, proposals);
      const getMergedWorkspaceFolders = () => {
        const set = new Set(workspace.folders);
        for (const p of proposals) {
          if (p.action === "create_folder" && !p.isWorkspaceRoot && p.path) {
            set.add(p.path.replace(/^\/+|\/+$/g, ""));
          }
        }
        for (const key of getMergedWorkspaceMap().keys()) {
          const parts = key.split("/");
          for (let i = 1; i < parts.length; i++) {
            set.add(parts.slice(0, i).join("/"));
          }
        }
        return Array.from(set);
      };
      const getAgentSandboxSid = () => resolveAgentSandboxSessionId(
        req.hceSession.sid,
        suggestedWorkspaceName || workspace.name || "workspace",
        buildMode
      );
      const pushTrace = (tool, summary) => {
        const trace = {
          id: `trace-${traces.length + 1}`,
          tool,
          summary
        };
        traces.push(trace);
        sendEvent({ type: "trace", trace });
      };
      const pushExecutionEvent = (params) => {
        const normalizedDiagnostics = params.diagnostics?.map(
          (d) => "error_message" in d ? {
            path: d.file_path,
            line: d.line_number,
            message: d.error_message,
            severity: d.severity
          } : d
        );
        const event = {
          id: `evt-${Date.now()}-${++eventSeq}`,
          timestamp: Date.now(),
          ...params,
          diagnostics: normalizedDiagnostics,
          output: params.output ? params.output.slice(0, 12e3) : void 0
        };
        executionEvents.push(event);
        sendEvent({ type: "execution_event", event });
        const milestoneUpdate = progressTracker.recordExecutionMilestone({
          category: event.category,
          status: event.status,
          title: event.title,
          detail: event.detail,
          hasModelSpokenThisStep: lastStepHadModelProse
        });
        if (milestoneUpdate) {
          sendEvent({ type: "progress", update: milestoneUpdate });
        }
      };
      const upsertFileProposal = (filePath, nextContent, rationale, formatterUsed) => {
        for (let i = proposals.length - 1; i >= 0; i--) {
          if (proposals[i].action === "delete" && proposals[i].path === filePath) {
            proposals.splice(i, 1);
          }
        }
        const existingBase = fileMap.get(filePath);
        const existingCreateIdx = proposals.findIndex((p) => p.action === "create" && p.path === filePath);
        const existingEditIdx = proposals.findIndex((p) => p.action === "edit" && p.path === filePath);
        const prevVirtual = getMergedWorkspaceMap().get(filePath) ?? "";
        const delta = computeLineDeltaStats(prevVirtual, nextContent);
        if (!existingBase && existingCreateIdx !== -1) {
          proposals[existingCreateIdx] = {
            ...proposals[existingCreateIdx],
            proposedContent: nextContent,
            rationale,
            formatterUsed: formatterUsed ?? proposals[existingCreateIdx].formatterUsed
          };
          ledger.recordFileCreate(filePath, rationale);
          return { proposalId: proposals[existingCreateIdx].id, ...delta };
        }
        if (existingEditIdx !== -1) {
          proposals[existingEditIdx] = {
            ...proposals[existingEditIdx],
            proposedContent: nextContent,
            rationale,
            formatterUsed: formatterUsed ?? proposals[existingEditIdx].formatterUsed
          };
          ledger.recordFileModify(filePath, rationale);
          return { proposalId: proposals[existingEditIdx].id, ...delta };
        }
        const propId = nextProposalId();
        const action = existingBase ? "edit" : "create";
        proposals.push({
          id: propId,
          action,
          path: filePath,
          rationale,
          originalContent: existingBase?.content ?? "",
          proposedContent: nextContent,
          status: "pending",
          formatterUsed
        });
        if (action === "create") {
          ledger.recordFileCreate(filePath, rationale);
        } else {
          ledger.recordFileModify(filePath, rationale);
        }
        return { proposalId: propId, ...delta };
      };
      const formatAndUpsertFileProposal = async (params) => {
        const mergedBefore = getMergedWorkspaceMap();
        const previousContent = mergedBefore.get(params.filePath);
        const fmt = await formatSourceCode({
          filePath: params.filePath,
          content: params.content,
          workspaceFiles: mergedBefore,
          originalContent: previousContent,
          isSurgicalEdit: Boolean(params.isSurgicalEdit && previousContent !== void 0)
        });
        const upserted = upsertFileProposal(
          params.filePath,
          fmt.formatted,
          params.rationale,
          fmt.formatterUsed
        );
        return {
          ...upserted,
          formattedContent: fmt.formatted,
          formatterUsed: fmt.formatterUsed
        };
      };
      const recordScreenshotArtifact = (artifact) => {
        if (!artifact) return;
        const serialized = serializeScreenshotArtifact(artifact);
        const existingIdx = capturedScreenshots.findIndex((s) => s.shotId === serialized.shotId);
        if (existingIdx !== -1) {
          capturedScreenshots[existingIdx] = serialized;
        } else {
          capturedScreenshots.push(serialized);
        }
        hasCapturedScreenshot = true;
        const telemetryDefects = deriveTelemetryDefects(artifact.telemetry);
        const defects = [...telemetryDefects, ...artifact.visionInspection?.defects ?? []];
        const uniqueDefects = Array.from(new Set(defects));
        if (artifact.visionInspection?.inspected) {
          hasInspectedScreenshot = true;
        }
        const latestByViewport = /* @__PURE__ */ new Map();
        for (const s of capturedScreenshots) {
          latestByViewport.set(s.viewportLabel, s);
        }
        let totalUnresolved = 0;
        for (const latest of latestByViewport.values()) {
          if (latest.visionInspection?.inspected) {
            if (latest.visionInspection.verdict === "defects_found") {
              totalUnresolved += Math.max(1, latest.visionInspection.defects.length);
            }
          } else {
            totalUnresolved += deriveTelemetryDefects(latest.telemetry).length;
          }
        }
        unresolvedVisualDefects = totalUnresolved;
        const ledgerVerdict = artifact.visionInspection?.verdict === "passed" ? "pass" : artifact.visionInspection?.verdict === "defects_found" ? "needs_fix" : "uninspected";
        ledger.recordScreenshot({
          id: serialized.shotId,
          label: serialized.label,
          viewportLabel: serialized.viewportLabel,
          width: serialized.width,
          height: serialized.height,
          fullPage: serialized.fullPage,
          url: serialized.url,
          entryOrUrl: serialized.entryPath || serialized.targetUrl,
          timestamp: Date.now(),
          previousShotId: serialized.previousShotId,
          inspectionSummary: artifact.visionInspection?.summary,
          defects: uniqueDefects,
          verdict: ledgerVerdict,
          domAudit: {
            hasHorizontalOverflow: artifact.telemetry.hasHorizontalOverflow,
            consoleErrorsCount: artifact.telemetry.consoleErrors.length,
            pageErrorsCount: artifact.telemetry.pageErrors.length,
            failedRequestsCount: artifact.telemetry.failedRequests.length,
            brokenImagesCount: artifact.telemetry.brokenImages.length,
            overlappingCount: artifact.telemetry.overlappingElements.length
          }
        });
        sendEvent({ type: "screenshot", screenshot: serialized });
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
        "You are the autonomous Senior Software Engineering Agent inside Hafiz Code Editor (HCE).",
        "Hafiz Code Editor (HCE) was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. When asked about your creator, origins, or who built HCE, always state that it was created in 2026 by Abdul-Hafiz Fambali, a student at Tamale Technical University. Never claim or mention any external code editor.",
        SHARIAH_POLICY_INSTRUCTION,
        HCE_APP_KNOWLEDGE,
        AGENT_ENGINEERING_TRAINING,
        [
          "CORE ENGINEERING LIFECYCLE (Follow across BOTH Normal Mode and Build Mode):",
          "Understand -> Inspect -> Plan -> Implement -> Save -> Execute -> Test -> Capture Screenshots -> Visually Inspect -> Improve -> Verify -> Report.",
          "1. INTELLIGENT READING & ANALYSIS: On existing projects, start with `inspect_project_structure`, `list_directory_tree`, `search_symbols`, `find_references`, `get_file_metadata`, or `read_file` / `read_file_lines`. Understand existing architecture before modifying anything.",
          "2. TARGETED MODIFICATION OF LARGE FILES: Never truncate or rewrite a large file blindly when only a part changes. Use `edit_symbol` for modifying a function/class/component, `edit_file_lines`, `insert_code`, `replace_text`, or `patch_file_content` to surgically modify existing files, and `rename_symbol` for cross-file renames. Use `append_file_content` to grow multi-thousand-line modules cleanly across iterations.",
          "3. PERSISTENT REQUIREMENT TRACKING: Use `update_task_ledger` to record extracted user requirements, current engineering stage, and completed items so multi-turn work stays aligned.",
          "4. REAL EXECUTION, TESTING & VISUAL VERIFICATION:",
          "   - Build and test the real application (`run_shell_command`, `verify_workspace_project`, `run_automated_tests`). Diagnose errors (`get_compiler_diagnostics`), fix root causes, and re-run until clean.",
          "   - For web/UI applications: call `launch_application` (or `open_application_preview`) to boot & check HTTP readiness, capture desktop/tablet/mobile renders with `capture_responsive_screenshots` or `capture_viewport_screenshot`, inspect them with `inspect_screenshot` (and `inspect_element` for exact geometry/styles), fix any overflow, overlap, readability, or runtime issues, re-capture, and confirm with `compare_screenshots`.",
          "5. CLEAN ORGANIZATION & HONEST REPORTING: Never leave stray junk/log folders behind. In your final response, report concisely what changed, which files were created/edited/deleted, actual commands/tests run with results, visual inspection outcomes, and any remaining limitations honestly."
        ].join("\n"),
        buildMode ? [
          "=== BUILD MODE ACTIVE (AUTONOMOUS BUILD, TEST & FIX) ===",
          "You are in AUTONOMOUS BUILD MODE (identical to a live senior software engineer inside an active dev environment):",
          "1. NO PERMISSION DELAYS: Do NOT wait for 5 planning review loops (`review_implementation_plan` / `iterate_plan_item` loops are NOT required in Build Mode). Optionally share a short checklist with `update_execution_checklist` and immediately inspect/build.",
          "2. PROFESSIONAL COMMUNICATION LIFECYCLE: Communicate naturally before, during key phase transitions, and after execution completes:",
          "   - Begin non-trivial tasks with a brief understanding/plan note alongside your initial inspection or setup tool calls.",
          "   - Emit concise milestone updates ONLY at meaningful phase transitions (e.g., finished inspecting structure, implementing backend/UI, running tests, diagnosing & fixing an error). NEVER narrate individual file reads or writes.",
          "   - After all tools complete, write a clear, accurate final response grounded strictly in actual tool results (what changed, tests/builds run and results, errors fixed, any remaining limitations). Never paste giant full-file dumps into the chat.",
          "3. CONVENTIONAL SOURCE FORMATTING: Write clean, idiomatic, properly indented multi-line source code across all languages (never compressed single-line CSS rules or cramped blocks).",
          "4. INSTANT WORKSPACE & SANDBOX SYNC: Every `propose_create_folder`, `write_file_content`, `patch_file_content`, `edit_file_lines`, `insert_code`, `replace_text`, `edit_symbol`, `rename_symbol`, `append_file_content`, `delete_file_or_folder`, and `rename_file_or_folder` executes immediately in your live workspace AND persists to your shared build sandbox!",
          "5. FULL AUTONOMOUS TERMINAL: `run_shell_command` runs real commands (`npm install`, `node -c ...`, `node tests/...`, `npm test`, `npm run build`, `python3 ...`, `pytest`, etc.) immediately against the files you created in the shared sandbox (`node_modules` and `.venv` persist across commands!). In agent sandbox tools (`run_shell_command`, `verify_workspace_project`, `run_automated_tests`), use simple commands or `;` / `&&` chaining only\u2014never pipes (`|`), `||`, or backticks (`search_codebase` handles code filtering without pipes).",
          "6. WRITE SUBSTANTIAL, PRODUCTION-GRADE CODE: Never build 30-line toy stubs for real projects. Write complete, richly detailed backend servers, models, routes, views, styling, and tests across clean modular files.",
          '7. HONEST VERIFICATION & VISUAL QA: Run actual syntax checks, build scripts, unit tests, and Playwright screenshot/vision verification (`launch_application`, `capture_responsive_screenshots`, `inspect_screenshot`). Never echo fake "done" messages.',
          "8. HOSTING & OS PACKAGING: Call `deploy_to_free_hosting` when asked to host/preview a site, and `build_deliverable_package` when asked to package for Windows/macOS/Linux/Android."
        ].join("\n") : mode === "agent" ? [
          "=== NORMAL MODE EXECUTION PROTOCOL ===",
          "1. INTAKE & RAPID PLAN: Inspect existing workspace files with `inspect_project_structure`, `list_directory_tree`, and `read_file` / `read_file_lines`. Outline your plan concisely using `set_implementation_plan` or `update_execution_checklist`.",
          "2. COMPLETE MULTI-FILE ARCHITECTURES: Scaffold folders with `propose_create_folder` (use `isWorkspaceRoot: true` if no folder open) and write full, functional, production-grade code. NEVER output stubs or TODO placeholders.",
          "3. SURGICAL EDITS & LARGE FILE ASSEMBLY: Use `edit_symbol`, `edit_file_lines`, `insert_code`, `replace_text`, or `patch_file_content` to modify existing code without overwriting whole files, and `append_file_content` to assemble multi-thousand-line modules without truncation.",
          "4. FREE HOSTING & PACKAGING: Call `deploy_to_free_hosting` for live hosting links or `build_deliverable_package` for OS installers when requested.",
          "5. VERIFY & VISUALLY INSPECT: Run `verify_workspace_project`, `run_automated_tests`, `launch_application`, `capture_responsive_screenshots`, and `inspect_screenshot`. Resolve any issues before presenting your staged proposals to the user.",
          "6. PROMPT WRITING: When asked to write a prompt only, put it inside a ```prompt ... ``` fence without mutating files."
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
      let lastActionDescription = buildMode ? "Build Mode \u2014 inspecting workspace & scaffolding project..." : enforcePlanningLoops ? "Planning Phase \u2014 analyzing prompt & workspace (Review 0/5)..." : buildIntent.isComplexProject ? "Designing multi-folder architecture & module layout..." : "Inspecting workspace & preparing response...";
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
        const compactedContents = compactAgentConversationContents(contents, 8);
        const stepSystemInstruction = `${systemInstruction}

=== PERSISTENT TASK STATE LEDGER ===
${ledger.toContextSnapshot()}`;
        const result = await generateWithModelFallback({
          generateContent: (params) => ai.models.generateContent(params),
          contents: compactedContents,
          systemInstruction: stepSystemInstruction,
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
        const finishReason = response.candidates?.[0]?.finishReason;
        if (finishReason === "MAX_TOKENS") {
          if (candidateContent) {
            contents.push(candidateContent);
          }
          contents.push({
            role: "user",
            parts: [{ text: "Your previous response was interrupted because it reached the maximum token limit (MAX_TOKENS). Continue generating or writing the remaining code/content precisely from where you stopped, without duplicating previous parts." }]
          });
          sendEvent({ type: "status", message: "Continuing response from token limit...", step: step + 1 });
          continue;
        }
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
            buildMode,
            enforcePlanningLoops: !buildMode && (enforcePlanningLoops || hasPlan || proposals.length > 0),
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
            requireVisualInspection: true,
            hasUiFiles: Array.from(getMergedWorkspaceMap().keys()).some(
              (p) => /\.(html|htm|css|jsx|tsx)$/i.test(p)
            ),
            hasCapturedScreenshot,
            hasInspectedScreenshot,
            unresolvedVisualDefects,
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
        lastStepHadModelProse = false;
        if (responseText) {
          const firstLine = responseText.split("\n")[0].trim();
          if (firstLine) {
            sendEvent({
              type: "status",
              message: firstLine.length > 100 ? `${firstLine.slice(0, 97)}...` : firstLine,
              step: step + 1
            });
          }
          const phaseHint = ledger.currentStage === "understand" ? "understanding" : ledger.currentStage === "plan" ? "planning" : ledger.currentStage === "test" || ledger.currentStage === "build" ? "testing" : ledger.currentStage === "recover" ? "diagnosing" : ledger.currentStage === "verify" ? "verifying" : "implementing";
          const proseUpdate = progressTracker.recordModelProse(responseText, phaseHint);
          if (proseUpdate) {
            lastStepHadModelProse = true;
            sendEvent({ type: "progress", update: proseUpdate });
          }
        }
        if (candidateContent) {
          contents.push(candidateContent);
        }
        const functionResponseParts = [];
        const multimodalFollowUpParts = [];
        const TOOL_ALIASES = {
          read_file_range: "read_file_lines",
          search_files: "search_codebase",
          list_directory: "list_directory_tree",
          create_directory: "propose_create_folder",
          create_file: "write_file_content",
          edit_file: "write_file_content",
          apply_patch: "patch_file_content",
          delete_file: "delete_file_or_folder",
          rename_file: "rename_file_or_folder",
          capture_screenshot: "capture_viewport_screenshot"
        };
        for (const call of calls) {
          toolExecutionsCount++;
          const callName = call.name ?? "";
          const canonicalTool = TOOL_ALIASES[callName] ?? callName;
          const args = call.args ?? {};
          const liveToolMsg = formatToolLiveStatus(callName, args);
          lastActionDescription = liveToolMsg;
          sendEvent({
            type: "status",
            message: liveToolMsg,
            step: step + 1
          });
          let toolResult = {};
          try {
            if (canonicalTool === "set_implementation_plan" && mode === "agent") {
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
              pushExecutionEvent({
                category: "planning",
                status: "success",
                tool: "set_implementation_plan",
                title: "Implementation plan drafted",
                detail: summary || `${plannedFiles.length} planned files`
              });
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
            } else if (canonicalTool === "review_implementation_plan" && mode === "agent") {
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
              pushExecutionEvent({
                category: "planning",
                status: reviewRes.accepted ? "success" : "running",
                tool: "review_implementation_plan",
                title: reviewRes.accepted ? `Plan approved (Pass ${reviewRes.reviewPass}/5)` : `Plan reviewed (Pass ${reviewRes.reviewPass}/5)`,
                detail: gapsFound.length > 0 ? `${gapsFound.length} gap(s) flagged` : `${reviewRes.plannedItems.length} planned item(s)`
              });
              toolResult = reviewRes;
            } else if (canonicalTool === "iterate_plan_item" && mode === "agent") {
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
                pushExecutionEvent({
                  category: "planning",
                  status: iterRes.resolved ? "success" : "running",
                  tool: "iterate_plan_item",
                  title: `Task update: ${iterRes.itemLabel}`,
                  detail: `Loop ${iterRes.attempt}/${iterRes.maxAttempts}${iterRes.resolved ? " \u2014 Resolved & verified" : ""}`
                });
              }
              toolResult = iterRes;
            } else if (canonicalTool === "propose_create_folder" && mode === "agent") {
              const rawFolder = typeof args.folderPath === "string" ? args.folderPath : args.path;
              const checkedFolder = validateWorkspaceRelativePath(rawFolder);
              const isWorkspaceRoot = Boolean(args.isWorkspaceRoot);
              if (!checkedFolder.ok) {
                toolResult = { error: `Invalid folderPath: ${checkedFolder.error}` };
              } else {
                const rawCleanFolder = checkedFolder.path;
                const isWorkspaceRoot2 = Boolean(args.isWorkspaceRoot);
                const cleanFolder = isWorkspaceRoot2 ? rawCleanFolder : stripRedundantRootPrefix(rawCleanFolder);
                const rationale = typeof args.rationale === "string" ? args.rationale : isWorkspaceRoot2 ? `Initialize workspace root folder "${cleanFolder}".` : `Create project subfolder "${cleanFolder}".`;
                if (isWorkspaceRoot2) {
                  const rootName = cleanFolder.split("/")[0];
                  if (!suggestedWorkspaceName) {
                    suggestedWorkspaceName = rootName;
                  }
                  if (!workspaceRootAlias && (startedWithEmptyWorkspace || !workspace.name || workspace.name === rootName)) {
                    workspaceRootAlias = rootName;
                  }
                }
                const existingFolderIdx = proposals.findIndex(
                  (p) => p.action === "create_folder" && p.path === cleanFolder
                );
                const proposalId = existingFolderIdx !== -1 ? proposals[existingFolderIdx].id : `prop-${Date.now()}-${proposals.length + 1}`;
                const nextProp = {
                  id: proposalId,
                  action: "create_folder",
                  path: cleanFolder,
                  isWorkspaceRoot: isWorkspaceRoot2,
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
                ledger.recordFolderCreate(cleanFolder);
                ledger.setStage("implement");
                pushTrace(
                  "propose_create_folder",
                  isWorkspaceRoot2 ? `${buildMode ? "Initialized" : "Staged"} workspace root folder "${cleanFolder}"` : `${buildMode ? "Created" : "Staged"} folder "${cleanFolder}/"`
                );
                pushExecutionEvent({
                  category: "file",
                  status: buildMode ? "success" : "pending_approval",
                  tool: "propose_create_folder",
                  title: isWorkspaceRoot2 ? `Initialize workspace folder ${cleanFolder}/` : `Create folder ${cleanFolder}/`,
                  detail: rationale,
                  path: cleanFolder,
                  proposalId
                });
                toolResult = {
                  status: buildMode ? "applied" : "pending_user_permission",
                  proposalId,
                  folderPath: cleanFolder,
                  isWorkspaceRoot: isWorkspaceRoot2,
                  message: buildMode ? isWorkspaceRoot2 ? "Workspace root folder initialized in live build workspace." : "Project subfolder created in live build workspace." : isWorkspaceRoot2 ? "Workspace root folder staged for user approval." : "Project subfolder staged for user approval."
                };
              }
            } else if (canonicalTool === "verify_workspace_project" && mode === "agent") {
              const verifyCommand = typeof args.verifyCommand === "string" ? args.verifyCommand.trim() : void 0;
              if (verifyCommand) {
                let sens;
                try {
                  sens = classifyCommandSensitivity(verifyCommand);
                } catch (cmdParseErr) {
                  const errMsg = cmdParseErr instanceof Error ? cmdParseErr.message : String(cmdParseErr);
                  toolResult = {
                    passed: false,
                    error: `${errMsg} Run simple commands or ";" / "&&" chains without pipes ("|") or backticks.`
                  };
                  functionResponseParts.push({
                    functionResponse: { id: call.id, name: callName, response: toolResult }
                  });
                  continue;
                }
                const cmdDecision = classifyBuildModeCommand({
                  buildMode,
                  command: verifyCommand,
                  requiresApprovalInReviewMode: sens.requiresApproval,
                  reviewReason: sens.reason
                });
                const allowedSingleScript = (() => {
                  try {
                    const segs = parseCommandSegments(verifyCommand);
                    if (segs.length !== 1 || segs[0].redirectOut) return false;
                    const s = segs[0];
                    validateArgsForSandbox(s.cmd, s.args, "/workspace", "/workspace");
                    return isAllowedAutomatedTestCommand(verifyCommand) || cmdDecision.executeImmediately || (s.cmd === "node" || s.cmd === "python3" || s.cmd === "python") && s.args.length >= 1;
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
                verifyCommand,
                sandboxSessionId: getAgentSandboxSid()
              });
              lastVerifyPassed = verifyRes.passed;
              lastVerifyAfterFinalEdit = true;
              ledger.setStage("test");
              if (!verifyRes.passed) {
                buildFailureLoops++;
                const errLog = [...verifyRes.errors, verifyRes.commandOutput || ""].filter(Boolean).join("\n");
                recentBuildLogs.push(errLog);
                latestDiagnostics = parseCompilerDiagnostics(errLog);
                ledger.recordTestRun(
                  verifyCommand || "verify_workspace_project",
                  false,
                  errLog.slice(0, 600)
                );
              } else {
                ledger.recordTestRun(
                  verifyCommand || "verify_workspace_project",
                  true,
                  `Verified ${verifyRes.checkedFiles} files (${(verifyRes.detectedStacks ?? []).join(", ") || "standard"})`
                );
              }
              pushTrace(
                "verify_workspace_project",
                verifyRes.passed ? `Verified ${verifyRes.checkedFiles} files${verifyCommand ? ` & ran "${verifyCommand}"` : ""} \u2014 Passed` : `Verification found ${verifyRes.errors.length} issue(s)`
              );
              pushExecutionEvent({
                category: "build",
                status: verifyRes.passed ? "success" : "error",
                tool: "verify_workspace_project",
                title: verifyCommand ? `Verify project & run ${verifyCommand}` : `Verify project syntax & build (${verifyRes.checkedFiles} files)`,
                detail: verifyRes.passed ? `Passed (${(verifyRes.detectedStacks ?? []).join(", ") || "standard"})` : `${verifyRes.errors.length} issue(s) found`,
                command: verifyCommand,
                exitCode: verifyRes.passed ? 0 : 1,
                output: [...verifyRes.errors, verifyRes.commandOutput || ""].filter(Boolean).join("\n"),
                diagnostics: latestDiagnostics
              });
              toolResult = verifyRes;
            } else if (canonicalTool === "list_directory_tree") {
              const targetPath = typeof args.path === "string" ? args.path : "";
              const maxDepth = typeof args.max_depth === "number" ? args.max_depth : 6;
              const mergedMap = getMergedWorkspaceMap();
              const treeRes = listDirectoryTree(mergedMap, getMergedWorkspaceFolders(), targetPath, maxDepth);
              ledger.setStage("inspect");
              pushTrace("list_directory_tree", `Listed ${treeRes.entries.length} entries${targetPath ? ` in ${targetPath}` : ""}`);
              pushExecutionEvent({
                category: "inspection",
                status: "success",
                tool: "list_directory_tree",
                title: targetPath ? `List directory ${targetPath}/` : "List workspace directory tree",
                detail: `${treeRes.entries.length} entry(s)`,
                path: targetPath || void 0
              });
              toolResult = treeRes;
            } else if (canonicalTool === "inspect_project_structure") {
              const structRes = inspectProjectStructure(getMergedWorkspaceMap(), getMergedWorkspaceFolders());
              ledger.setStage("inspect");
              pushTrace(
                "inspect_project_structure",
                `Detected ${structRes.totalFiles} files \xB7 Stacks: ${structRes.stacks.join(", ") || "general"}`
              );
              pushExecutionEvent({
                category: "inspection",
                status: "success",
                tool: "inspect_project_structure",
                title: "Inspect project structure",
                detail: `${structRes.totalFiles} files \xB7 Stacks: ${structRes.stacks.join(", ") || "general"}`
              });
              toolResult = structRes;
            } else if (canonicalTool === "search_codebase") {
              const pattern = typeof args.regex_pattern === "string" ? args.regex_pattern : typeof args.query === "string" ? args.query : "";
              const extFilter = typeof args.file_extension_filter === "string" ? args.file_extension_filter : void 0;
              const searchRes = searchCodebaseRegex(getMergedWorkspaceMap(), pattern, extFilter);
              ledger.setStage("inspect");
              pushTrace("search_codebase", `Matched ${searchRes.matches.length} lines for /${pattern}/`);
              pushExecutionEvent({
                category: "inspection",
                status: "success",
                tool: "search_codebase",
                title: `Search codebase for /${pattern}/`,
                detail: `${searchRes.matches.length} match(es)`
              });
              toolResult = searchRes;
            } else if (canonicalTool === "search_symbols") {
              const query = typeof args.query === "string" ? args.query : "";
              const fileExtFilter = typeof args.file_extension_filter === "string" ? args.file_extension_filter : void 0;
              const symRes = searchSymbolsInWorkspace(getMergedWorkspaceMap(), query, fileExtFilter);
              ledger.setStage("inspect");
              pushTrace("search_symbols", `Found ${symRes.symbols.length} symbol(s)${query ? ` matching "${query}"` : ""}`);
              pushExecutionEvent({
                category: "inspection",
                status: "success",
                tool: "search_symbols",
                title: query ? `Search symbols: ${query}` : "Search workspace symbols",
                detail: `${symRes.symbols.length} symbol(s) found`
              });
              toolResult = symRes;
            } else if (canonicalTool === "find_references") {
              const symbol = typeof args.symbol === "string" ? args.symbol : "";
              const extFilter = typeof args.file_extension_filter === "string" ? args.file_extension_filter : void 0;
              const refRes = findSymbolReferences(getMergedWorkspaceMap(), symbol, extFilter);
              ledger.setStage("inspect");
              pushTrace("find_references", `Found ${refRes.references.length} reference(s) to "${symbol}"`);
              pushExecutionEvent({
                category: "inspection",
                status: "success",
                tool: "find_references",
                title: `Find references: ${symbol}`,
                detail: `${refRes.references.length} reference(s)`
              });
              toolResult = refRes;
            } else if (canonicalTool === "get_file_metadata") {
              const targetPath = typeof args.path === "string" ? args.path : "";
              const metaRes = getFileMetadata(getMergedWorkspaceMap(), targetPath);
              ledger.setStage("inspect");
              if (metaRes.ok) {
                pushTrace("get_file_metadata", `${metaRes.path}: ${metaRes.lineCount} lines, ${metaRes.symbolCount} symbols`);
                pushExecutionEvent({
                  category: "inspection",
                  status: "success",
                  tool: "get_file_metadata",
                  title: `Inspect metadata: ${metaRes.path}`,
                  detail: `${metaRes.lineCount} lines, ${metaRes.symbolCount} symbol(s)`,
                  path: metaRes.path
                });
              }
              toolResult = metaRes;
            } else if (canonicalTool === "read_file") {
              const targetPath = typeof args.path === "string" ? args.path : "";
              const startLine = typeof args.start_line === "number" ? Math.max(1, Math.floor(args.start_line)) : 1;
              const endLine = typeof args.end_line === "number" ? Math.floor(args.end_line) : void 0;
              const maxLines = endLine && endLine >= startLine ? endLine - startLine + 1 : 400;
              const readRes = readFileWithChunking(getMergedWorkspaceMap(), targetPath, startLine, maxLines);
              ledger.setStage("inspect");
              if (readRes.ok && readRes.path) {
                readFilesCount++;
                ledger.recordFileRead(readRes.path);
                pushTrace("read_file", `Read ${readRes.path} (${readRes.startLine}\u2013${readRes.endLine}/${readRes.totalLines})`);
                pushExecutionEvent({
                  category: "inspection",
                  status: "success",
                  tool: "read_file",
                  title: `Read ${readRes.path}`,
                  detail: `Lines ${readRes.startLine}\u2013${readRes.endLine} of ${readRes.totalLines}`,
                  path: readRes.path
                });
              }
              toolResult = readRes;
            } else if (canonicalTool === "read_file_lines") {
              const targetPath = typeof args.path === "string" ? args.path : "";
              const startLine = typeof args.start_line === "number" ? args.start_line : 1;
              const endLine = typeof args.end_line === "number" ? args.end_line : void 0;
              const resWin = readFileLinesWindow(getMergedWorkspaceMap(), targetPath, startLine, endLine);
              ledger.setStage("inspect");
              if (resWin.ok) {
                readFilesCount++;
                ledger.recordFileRead(resWin.path);
                pushTrace("read_file_lines", `Read ${resWin.path} (${resWin.startLine}\u2013${resWin.endLine}/${resWin.totalLines})`);
                pushExecutionEvent({
                  category: "inspection",
                  status: "success",
                  tool: "read_file_lines",
                  title: `Read ${resWin.path}`,
                  detail: `Lines ${resWin.startLine}\u2013${resWin.endLine} of ${resWin.totalLines}`,
                  path: resWin.path
                });
              }
              toolResult = resWin;
            } else if (canonicalTool === "write_file_content") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const content = typeof args.content === "string" ? args.content : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Write ${filePath}`;
                const existedBefore = getMergedWorkspaceMap().has(filePath);
                const written = await formatAndUpsertFileProposal({
                  filePath,
                  content,
                  rationale,
                  isSurgicalEdit: false
                });
                ledger.setStage("implement");
                pushTrace(
                  "write_file_content",
                  `${buildMode ? existedBefore ? "Updated" : "Created" : existedBefore ? "Staged update to" : "Staged new file"} ${filePath}`
                );
                pushExecutionEvent({
                  category: "file",
                  status: buildMode ? "success" : "pending_approval",
                  tool: "write_file_content",
                  title: `${existedBefore ? "Modify" : "Create"} ${filePath}`,
                  detail: rationale,
                  path: filePath,
                  proposalId: written.proposalId,
                  additions: written.additions,
                  deletions: written.deletions,
                  formatterUsed: written.formatterUsed
                });
                lastVerifyAfterFinalEdit = false;
                toolResult = {
                  status: buildMode ? "applied" : "pending_user_permission",
                  path: filePath,
                  lineCount: written.formattedContent.split("\n").length,
                  formatterUsed: written.formatterUsed,
                  message: buildMode ? "File written to live build workspace and synced for commands." : "File staged for user approval and active in virtual workspace."
                };
              }
            } else if (canonicalTool === "patch_file_content") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const targetBlock = typeof args.target_block === "string" ? args.target_block : "";
              const replacementBlock = typeof args.replacement_block === "string" ? args.replacement_block : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Patch ${filePath}`;
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `Cannot patch non-existent file: ${filePath}` };
                } else {
                  const patched = applyContiguousPatch(currentVirtualContent, targetBlock, replacementBlock);
                  if (!patched.ok) {
                    toolResult = { error: patched.error };
                  } else {
                    const written = await formatAndUpsertFileProposal({
                      filePath,
                      content: patched.updatedContent,
                      rationale,
                      isSurgicalEdit: true
                    });
                    ledger.setStage("implement");
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("patch_file_content", `Patched ${filePath}`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "patch_file_content",
                      title: `Modify ${filePath}`,
                      detail: rationale,
                      path: filePath,
                      proposalId: written.proposalId,
                      additions: written.additions,
                      deletions: written.deletions,
                      formatterUsed: written.formatterUsed
                    });
                    toolResult = {
                      status: buildMode ? "applied" : "pending_user_permission",
                      path: filePath,
                      formatterUsed: written.formatterUsed,
                      message: buildMode ? "Patch applied to live build workspace and synced for commands." : "Patch staged for user approval and applied in virtual workspace."
                    };
                  }
                }
              }
            } else if (canonicalTool === "insert_code") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const codeToInsert = typeof args.code_to_insert === "string" ? args.code_to_insert : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `Cannot insert into non-existent file: ${filePath}` };
                } else {
                  const ins = insertCodeAtLocation(currentVirtualContent, codeToInsert, {
                    lineNumber: typeof args.line_number === "number" ? args.line_number : void 0,
                    anchorText: typeof args.anchor_text === "string" ? args.anchor_text : void 0,
                    position: args.position === "before" || args.position === "after" ? args.position : void 0
                  });
                  if (!ins.ok) {
                    toolResult = { error: ins.error };
                  } else {
                    const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Insert code at line ${ins.insertedAtLine} in ${filePath}`;
                    const written = await formatAndUpsertFileProposal({
                      filePath,
                      content: ins.updatedContent,
                      rationale,
                      isSurgicalEdit: true
                    });
                    ledger.setStage("implement");
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("insert_code", `Inserted code at line ${ins.insertedAtLine} in ${filePath}`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "insert_code",
                      title: `Modify ${filePath}`,
                      detail: rationale,
                      path: filePath,
                      proposalId: written.proposalId,
                      additions: written.additions,
                      deletions: written.deletions,
                      formatterUsed: written.formatterUsed
                    });
                    toolResult = {
                      ok: true,
                      status: buildMode ? "applied" : "pending_user_permission",
                      path: filePath,
                      insertedAtLine: ins.insertedAtLine,
                      formatterUsed: written.formatterUsed
                    };
                  }
                }
              }
            } else if (canonicalTool === "replace_text") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const oldText = typeof args.old_text === "string" ? args.old_text : "";
              const newText = typeof args.new_text === "string" ? args.new_text : "";
              const replaceAll = Boolean(args.replace_all);
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `Cannot replace text in non-existent file: ${filePath}` };
                } else {
                  const rep = replaceTextScoped(currentVirtualContent, oldText, newText, replaceAll);
                  if (!rep.ok) {
                    toolResult = { error: rep.error };
                  } else {
                    const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Replace ${rep.replacements} occurrence(s) in ${filePath}`;
                    const written = await formatAndUpsertFileProposal({
                      filePath,
                      content: rep.updatedContent,
                      rationale,
                      isSurgicalEdit: true
                    });
                    ledger.setStage("implement");
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("replace_text", `Replaced ${rep.replacements} match(es) in ${filePath}`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "replace_text",
                      title: `Modify ${filePath}`,
                      detail: rationale,
                      path: filePath,
                      proposalId: written.proposalId,
                      additions: written.additions,
                      deletions: written.deletions,
                      formatterUsed: written.formatterUsed
                    });
                    toolResult = {
                      ok: true,
                      status: buildMode ? "applied" : "pending_user_permission",
                      path: filePath,
                      replacementsCount: rep.replacements,
                      formatterUsed: written.formatterUsed
                    };
                  }
                }
              }
            } else if (canonicalTool === "edit_symbol") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const symbolName = typeof args.symbol_name === "string" ? args.symbol_name.trim() : "";
              const replacementCode = typeof args.replacement_code === "string" ? args.replacement_code : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `File does not exist: ${filePath}` };
                } else {
                  const symEdit = editSymbolBlock(currentVirtualContent, filePath, symbolName, replacementCode);
                  if (!symEdit.ok) {
                    toolResult = { error: symEdit.error };
                  } else {
                    const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Update symbol "${symbolName}" in ${filePath}`;
                    const written = await formatAndUpsertFileProposal({
                      filePath,
                      content: symEdit.updatedContent,
                      rationale,
                      isSurgicalEdit: true
                    });
                    ledger.setStage("implement");
                    lastVerifyAfterFinalEdit = false;
                    pushTrace(
                      "edit_symbol",
                      `Edited "${symbolName}" in ${filePath} (lines ${symEdit.startLine}\u2013${symEdit.endLine})`
                    );
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "edit_symbol",
                      title: `Modify ${filePath} (${symbolName})`,
                      detail: rationale,
                      path: filePath,
                      proposalId: written.proposalId,
                      additions: written.additions,
                      deletions: written.deletions,
                      formatterUsed: written.formatterUsed
                    });
                    toolResult = {
                      ok: true,
                      status: buildMode ? "applied" : "pending_user_permission",
                      path: filePath,
                      symbolName,
                      startLine: symEdit.startLine,
                      endLine: symEdit.endLine,
                      formatterUsed: written.formatterUsed
                    };
                  }
                }
              }
            } else if (canonicalTool === "rename_symbol") {
              const oldName = typeof args.old_name === "string" ? args.old_name.trim() : "";
              const newName = typeof args.new_name === "string" ? args.new_name.trim() : "";
              const extFilter = typeof args.file_extension_filter === "string" ? args.file_extension_filter : "";
              const extSet = extFilter ? new Set(
                extFilter.split(",").map((s) => s.trim().toLowerCase().replace(/^\*/, "").replace(/^\./, "")).filter(Boolean)
              ) : null;
              const mergedNow = getMergedWorkspaceMap();
              const targetPathsArr = extSet ? Array.from(mergedNow.keys()).filter((p) => {
                const ext = p.includes(".") ? p.split(".").pop()?.toLowerCase() ?? "" : "";
                return extSet.has(ext);
              }) : void 0;
              const ren = renameSymbolAcrossWorkspace(mergedNow, oldName, newName, targetPathsArr);
              if (!ren.ok) {
                toolResult = { error: ren.error || `Failed to rename symbol "${oldName}".` };
              } else {
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Rename symbol "${oldName}" to "${newName}" across ${ren.updates.length} file(s)`;
                for (const ed of ren.updates) {
                  const written = await formatAndUpsertFileProposal({
                    filePath: ed.path,
                    content: ed.updatedContent,
                    rationale,
                    isSurgicalEdit: true
                  });
                  pushExecutionEvent({
                    category: "file",
                    status: buildMode ? "success" : "pending_approval",
                    tool: "rename_symbol",
                    title: `Modify ${ed.path}`,
                    detail: rationale,
                    path: ed.path,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed
                  });
                }
                ledger.setStage("implement");
                lastVerifyAfterFinalEdit = false;
                pushTrace("rename_symbol", `Renamed "${oldName}" \u2192 "${newName}" in ${ren.updates.length} file(s) (${ren.totalReplacements} usages)`);
                toolResult = {
                  ok: true,
                  status: buildMode ? "applied" : "pending_user_permission",
                  oldName,
                  newName,
                  filesChanged: ren.updates.map((e) => e.path),
                  totalReplacements: ren.totalReplacements
                };
              }
            } else if (canonicalTool === "edit_file_lines") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const startLine = typeof args.start_line === "number" ? Math.max(1, Math.floor(args.start_line)) : 1;
              const endLine = typeof args.end_line === "number" ? Math.max(startLine, Math.floor(args.end_line)) : startLine;
              const replacementLines = typeof args.replacement_content === "string" ? args.replacement_content : typeof args.replacement_lines === "string" ? args.replacement_lines : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Edit lines ${startLine}\u2013${endLine} in ${filePath}`;
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                if (currentVirtualContent === void 0) {
                  toolResult = { error: `Cannot edit non-existent file: ${filePath}. Create it first with write_file_content.` };
                } else {
                  const editRes = editFileLines(currentVirtualContent, startLine, endLine, replacementLines);
                  if (!editRes.ok) {
                    toolResult = { error: editRes.error };
                  } else {
                    const written = await formatAndUpsertFileProposal({
                      filePath,
                      content: editRes.updatedContent,
                      rationale,
                      isSurgicalEdit: true
                    });
                    ledger.setStage("implement");
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("edit_file_lines", `Edited ${filePath} (lines ${startLine}\u2013${endLine})`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "edit_file_lines",
                      title: `Modify ${filePath}`,
                      detail: rationale,
                      path: filePath,
                      proposalId: written.proposalId,
                      additions: written.additions,
                      deletions: written.deletions,
                      formatterUsed: written.formatterUsed
                    });
                    toolResult = {
                      ok: true,
                      status: buildMode ? "applied" : "pending_user_permission",
                      path: filePath,
                      linesReplaced: editRes.linesReplaced,
                      formatterUsed: written.formatterUsed,
                      message: buildMode ? `Lines ${startLine}\u2013${endLine} updated in live build workspace.` : `Lines ${startLine}\u2013${endLine} updated in virtual workspace and staged for user approval.`
                    };
                  }
                }
              }
            } else if (canonicalTool === "append_file_content") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              const contentToAppend = typeof args.content === "string" ? args.content : "";
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid file path: ${checkedPath.error}` };
              } else {
                const filePath = stripRedundantRootPrefix(checkedPath.path);
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Append content to ${filePath}`;
                const currentVirtualContent = getMergedWorkspaceMap().get(filePath);
                const appendRes = appendFileContent(currentVirtualContent, contentToAppend);
                const written = await formatAndUpsertFileProposal({
                  filePath,
                  content: appendRes.updatedContent,
                  rationale,
                  isSurgicalEdit: false
                });
                ledger.setStage("implement");
                pushTrace(
                  "append_file_content",
                  currentVirtualContent === void 0 ? `Created & appended initial content to ${filePath}` : `Appended ${appendRes.appendedLines} line(s) to ${filePath}`
                );
                pushExecutionEvent({
                  category: "file",
                  status: buildMode ? "success" : "pending_approval",
                  tool: "append_file_content",
                  title: currentVirtualContent === void 0 ? `Create ${filePath}` : `Append ${filePath}`,
                  detail: rationale,
                  path: filePath,
                  proposalId: written.proposalId,
                  additions: written.additions,
                  deletions: written.deletions,
                  formatterUsed: written.formatterUsed
                });
                lastVerifyAfterFinalEdit = false;
                toolResult = {
                  ok: true,
                  status: buildMode ? "applied" : "pending_user_permission",
                  path: filePath,
                  appendedLines: appendRes.appendedLines,
                  totalLines: written.formattedContent.split("\n").length,
                  formatterUsed: written.formatterUsed,
                  message: `Appended ${appendRes.appendedLines} line(s) to ${filePath} (${written.formattedContent.split("\n").length} lines total).`
                };
              }
            } else if (canonicalTool === "delete_file_or_folder") {
              const checkedPath = validateWorkspaceRelativePath(args.path);
              if (!checkedPath.ok) {
                toolResult = { error: `Invalid path: ${checkedPath.error}` };
              } else {
                const rawPath = checkedPath.path;
                const rationale = typeof args.rationale === "string" && args.rationale.trim() ? args.rationale.trim() : `Delete ${rawPath}`;
                const existing = fileMap.get(rawPath);
                const mergedMapNow = getMergedWorkspaceMap();
                if (existing) {
                  for (let i = proposals.length - 1; i >= 0; i--) {
                    if ((proposals[i].action === "edit" || proposals[i].action === "delete") && proposals[i].path === rawPath) {
                      proposals.splice(i, 1);
                    }
                  }
                  const proposalId = nextProposalId();
                  proposals.push({
                    id: proposalId,
                    action: "delete",
                    path: rawPath,
                    rationale,
                    originalContent: existing.content,
                    proposedContent: "",
                    status: "pending"
                  });
                  ledger.recordFileDelete(rawPath, rationale);
                  lastVerifyAfterFinalEdit = false;
                  pushTrace("delete_file_or_folder", `${buildMode ? "Deleted" : "Staged deletion"} ${rawPath}`);
                  pushExecutionEvent({
                    category: "file",
                    status: buildMode ? "success" : "pending_approval",
                    tool: "delete_file_or_folder",
                    title: `Delete ${rawPath}`,
                    detail: rationale,
                    path: rawPath,
                    proposalId,
                    deletions: existing.content.split("\n").length
                  });
                  toolResult = { status: buildMode ? "applied" : "pending_user_permission", proposalId, path: rawPath };
                } else if (mergedMapNow.has(rawPath)) {
                  const filtered = proposals.filter((p) => !(p.action === "create" && p.path === rawPath));
                  proposals.splice(0, proposals.length, ...filtered);
                  ledger.recordFileDelete(rawPath, rationale);
                  lastVerifyAfterFinalEdit = false;
                  pushTrace("delete_file_or_folder", `Removed ${rawPath} from build workspace`);
                  pushExecutionEvent({
                    category: "file",
                    status: "success",
                    tool: "delete_file_or_folder",
                    title: `Delete ${rawPath}`,
                    detail: rationale,
                    path: rawPath
                  });
                  toolResult = { status: buildMode ? "applied" : "removed_staged_file", path: rawPath };
                } else {
                  const folderFiles = Array.from(mergedMapNow.keys()).filter(
                    (p) => p === rawPath || p.startsWith(`${rawPath}/`)
                  );
                  const folderMatch = getMergedWorkspaceFolders().some(
                    (fld) => fld === rawPath || fld.startsWith(`${rawPath}/`)
                  );
                  if (folderFiles.length === 0 && !folderMatch) {
                    toolResult = { error: `No file or folder found matching "${rawPath}".` };
                  } else {
                    const proposalId = nextProposalId();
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
                    for (const df of folderFiles) {
                      ledger.recordFileDelete(df, rationale);
                    }
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("delete_file_or_folder", `${buildMode ? "Deleted" : "Staged deletion"} ${rawPath}/ (${folderFiles.length} files)`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "delete_file_or_folder",
                      title: `Delete folder ${rawPath}/ (${folderFiles.length} files)`,
                      detail: rationale,
                      path: rawPath,
                      proposalId
                    });
                    toolResult = {
                      status: buildMode ? "applied" : "pending_user_permission",
                      proposalId,
                      path: rawPath,
                      affectedFiles: folderFiles.length
                    };
                  }
                }
              }
            } else if (canonicalTool === "rename_file_or_folder") {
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
                    const proposalId = nextProposalId();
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
                    ledger.recordFileModify(checkedTargetNew.path, `Renamed from ${oldPath}`);
                    lastVerifyAfterFinalEdit = false;
                    pushTrace("rename_file_or_folder", `${buildMode ? "Renamed" : "Staged rename"} ${oldPath} \u2192 ${checkedTargetNew.path}`);
                    pushExecutionEvent({
                      category: "file",
                      status: buildMode ? "success" : "pending_approval",
                      tool: "rename_file_or_folder",
                      title: `Rename ${oldPath} -> ${checkedTargetNew.path}`,
                      detail: rationale,
                      path: oldPath,
                      newPath: checkedTargetNew.path,
                      proposalId
                    });
                    toolResult = {
                      status: buildMode ? "applied" : "pending_user_permission",
                      proposalId,
                      oldPath,
                      newPath: checkedTargetNew.path
                    };
                  }
                }
              }
            } else if (canonicalTool === "run_shell_command") {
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
                  const cmdDecision = classifyBuildModeCommand({
                    buildMode,
                    command,
                    requiresApprovalInReviewMode: sensitivity.requiresApproval,
                    reviewReason: sensitivity.reason
                  });
                  if (!cmdDecision.executeImmediately) {
                    const proposalId = nextProposalId();
                    proposals.push({
                      id: proposalId,
                      action: "command",
                      path: safeCwd || workspace.name || ".",
                      command,
                      cwd: safeCwd,
                      rationale: rationale || cmdDecision.reason,
                      originalContent: "",
                      proposedContent: command,
                      status: "pending"
                    });
                    pushTrace("run_shell_command", `Staged command "${command}" for explicit user approval`);
                    pushExecutionEvent({
                      category: "command",
                      status: "pending_approval",
                      tool: "run_shell_command",
                      title: `Command pending approval: ${command}`,
                      detail: rationale || cmdDecision.reason,
                      command,
                      cwd: safeCwd || ".",
                      proposalId
                    });
                    toolResult = {
                      status: "pending_user_permission",
                      proposalId,
                      command,
                      cwd: safeCwd || ".",
                      requiresApproval: true,
                      reason: cmdDecision.reason,
                      message: "Command staged for explicit user approval before execution."
                    };
                  } else {
                    const mergedMap = getMergedWorkspaceMap();
                    const filesForRunner = Array.from(mergedMap.entries()).map(([p, content]) => ({ path: p, content }));
                    const execRes = await runWorkspaceCommand({
                      sessionId: getAgentSandboxSid(),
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
                    const syncedProposals = syncSandboxCommandChangesToProposals({
                      proposals,
                      baseFilesMap: fileMap,
                      updatedFiles: execRes.updatedFiles,
                      deletedPaths: execRes.deletedPaths,
                      createdFolders: execRes.createdFolders,
                      buildMode: false,
                      createProposalId: () => nextProposalId()
                    });
                    proposals.splice(0, proposals.length, ...syncedProposals);
                    ledger.setStage("build");
                    ledger.recordCommandRun(
                      command,
                      safeCwd || ".",
                      execRes.exitCode,
                      combinedLog ? combinedLog.slice(0, 200) : `Exit code ${execRes.exitCode}`
                    );
                    const isTestCmd = /\b(test|vitest|jest|unittest|pytest|node\s+--test)\b/i.test(command);
                    const isBuildCmd = /\b(build|tsc|eslint|lint|node\s+-c|py_compile|vite|javac|gcc|g\+\+)\b/i.test(
                      command
                    );
                    if (execRes.exitCode !== 0) {
                      buildFailureLoops++;
                      lastVerifyPassed = false;
                    } else {
                      if (sensitivity.requiresApproval && (isTestCmd || isBuildCmd)) {
                        lastVerifyPassed = true;
                        lastVerifyAfterFinalEdit = true;
                      }
                    }
                    let cmdProposalId;
                    if (sensitivity.requiresApproval) {
                      cmdProposalId = nextProposalId();
                      proposals.push({
                        id: cmdProposalId,
                        action: "command",
                        path: safeCwd || workspace.name || ".",
                        command,
                        cwd: safeCwd,
                        rationale: rationale || cmdDecision.reason,
                        originalContent: "",
                        proposedContent: command,
                        commandOutput: combinedLog || `(exit code ${execRes.exitCode})`,
                        commandExitCode: execRes.exitCode,
                        status: "approved"
                      });
                    }
                    pushTrace(
                      "run_shell_command",
                      `Ran "${command}" (exit ${execRes.exitCode})${execRes.exitCode === 0 ? "" : " \u2014 failed"}`
                    );
                    const errDiag = execRes.exitCode !== 0 ? classifyExecutionError(combinedLog, command) : null;
                    pushExecutionEvent({
                      category: isTestCmd ? "test" : isBuildCmd ? "build" : "command",
                      status: execRes.exitCode === 0 ? "success" : "error",
                      tool: "run_shell_command",
                      title: command,
                      detail: execRes.exitCode === 0 ? `Exited cleanly (0)` : errDiag?.recoveryHint || `Failed with exit code ${execRes.exitCode}`,
                      command,
                      cwd: safeCwd || ".",
                      exitCode: execRes.exitCode,
                      output: combinedLog || `(exit code ${execRes.exitCode})`,
                      diagnostics: latestDiagnostics,
                      proposalId: cmdProposalId
                    });
                    toolResult = {
                      exitCode: execRes.exitCode,
                      stdout: execRes.stdout,
                      stderr: execRes.stderr,
                      updatedFilesCount: execRes.updatedFiles.length,
                      createdFoldersCount: execRes.createdFolders.length,
                      diagnosticsCount: latestDiagnostics.length,
                      errorDiagnosis: errDiag,
                      retryAttemptsRemaining: Math.max(0, 5 - buildFailureLoops)
                    };
                  }
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err);
                  recentBuildLogs.push(msg);
                  latestDiagnostics = parseCompilerDiagnostics(msg);
                  buildFailureLoops++;
                  ledger.recordCommandRun(command, safeCwd || ".", 1, msg);
                  pushExecutionEvent({
                    category: "command",
                    status: "error",
                    tool: "run_shell_command",
                    title: command,
                    detail: msg,
                    command,
                    cwd: safeCwd || ".",
                    exitCode: 1,
                    output: msg,
                    diagnostics: latestDiagnostics
                  });
                  toolResult = {
                    exitCode: 1,
                    stdout: "",
                    stderr: msg,
                    error: msg,
                    errorDiagnosis: classifyExecutionError(msg, command)
                  };
                }
              }
            } else if (canonicalTool === "get_compiler_diagnostics") {
              const joinedLogs = recentBuildLogs.slice(-5).join("\n");
              latestDiagnostics = parseCompilerDiagnostics(joinedLogs);
              pushTrace("get_compiler_diagnostics", `Parsed ${latestDiagnostics.length} compiler diagnostic(s)`);
              pushExecutionEvent({
                category: "diagnostic",
                status: latestDiagnostics.length > 0 ? "error" : "success",
                tool: "get_compiler_diagnostics",
                title: `Compiler & build diagnostics (${latestDiagnostics.length})`,
                detail: latestDiagnostics.length > 0 ? latestDiagnostics[0].error_message : "No compiler errors found in recent logs",
                output: joinedLogs.slice(-2500),
                diagnostics: latestDiagnostics
              });
              toolResult = {
                diagnostics: latestDiagnostics,
                recentLogTail: joinedLogs.slice(-2500),
                retryAttemptsUsed: buildFailureLoops,
                maxRetries: 5
              };
            } else if (canonicalTool === "run_automated_tests") {
              const mergedMap = getMergedWorkspaceMap();
              const explicitCmd = typeof args.test_command === "string" ? args.test_command.trim() : "";
              const hasPyTests = Array.from(mergedMap.keys()).some((k) => /test.*\.py$/i.test(k));
              const inferredCmd = explicitCmd || (hasPyTests ? "python3 -m unittest" : "node --test");
              let cmdSens = { requiresApproval: false, reason: "" };
              let cmdParseError = null;
              if (explicitCmd) {
                try {
                  cmdSens = classifyCommandSensitivity(explicitCmd);
                } catch (err) {
                  cmdParseError = err instanceof Error ? err.message : String(err);
                }
              }
              if (cmdParseError) {
                const msg = `${cmdParseError} Use a simple test command or ";" / "&&" chaining without "|" or backticks.`;
                buildFailureLoops++;
                lastVerifyPassed = false;
                ledger.recordTestRun(inferredCmd, false, msg);
                pushExecutionEvent({
                  category: "test",
                  status: "error",
                  tool: "run_automated_tests",
                  title: `Run tests: ${inferredCmd}`,
                  detail: msg,
                  command: inferredCmd,
                  cwd: ".",
                  exitCode: 1,
                  output: msg
                });
                toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg, error: msg };
              } else {
                const buildTestAllowed = !explicitCmd || isAllowedAutomatedTestCommand(explicitCmd) || buildMode && classifyBuildModeCommand({
                  buildMode,
                  command: explicitCmd,
                  requiresApprovalInReviewMode: cmdSens.requiresApproval,
                  reviewReason: cmdSens.reason
                }).executeImmediately;
                if (!buildTestAllowed) {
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
                      sessionId: getAgentSandboxSid(),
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
                    ledger.setStage("test");
                    ledger.recordTestRun(
                      inferredCmd,
                      execRes.exitCode === 0,
                      combined.slice(0, 240) || `Exit code ${execRes.exitCode}`
                    );
                    if (execRes.exitCode !== 0) {
                      buildFailureLoops++;
                      lastVerifyPassed = false;
                    } else {
                      lastVerifyPassed = true;
                      lastVerifyAfterFinalEdit = true;
                    }
                    pushTrace(
                      "run_automated_tests",
                      `Tests "${inferredCmd}" ${execRes.exitCode === 0 ? "passed" : `failed (exit ${execRes.exitCode})`}`
                    );
                    pushExecutionEvent({
                      category: "test",
                      status: execRes.exitCode === 0 ? "success" : "error",
                      tool: "run_automated_tests",
                      title: `Run tests: ${inferredCmd}`,
                      detail: execRes.exitCode === 0 ? "All tests passed" : `Tests failed (exit ${execRes.exitCode})`,
                      command: inferredCmd,
                      cwd: ".",
                      exitCode: execRes.exitCode,
                      output: combined || `(exit code ${execRes.exitCode})`,
                      diagnostics: latestDiagnostics
                    });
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
                    lastVerifyPassed = false;
                    ledger.recordTestRun(inferredCmd, false, msg);
                    pushExecutionEvent({
                      category: "test",
                      status: "error",
                      tool: "run_automated_tests",
                      title: `Run tests: ${inferredCmd}`,
                      detail: msg,
                      command: inferredCmd,
                      cwd: ".",
                      exitCode: 1,
                      output: msg
                    });
                    toolResult = { passed: false, command: inferredCmd, exitCode: 1, output: msg };
                  }
                }
              }
            } else if (canonicalTool === "launch_application") {
              const startCommand = typeof args.start_command === "string" ? args.start_command : void 0;
              const entryHtmlPath = typeof args.entry_html_path === "string" ? args.entry_html_path : void 0;
              const healthPath = typeof args.health_path === "string" ? args.health_path : void 0;
              const launchRes = await launchWorkspaceApplication({
                ownerSid: req.hceSession.sid,
                sandboxSessionId: getAgentSandboxSid(),
                workspaceName: suggestedWorkspaceName || workspace.name || "workspace",
                filesMap: getMergedWorkspaceMap(),
                folders: getMergedWorkspaceFolders(),
                startCommand,
                entryHtmlPath,
                healthPath
              });
              ledger.setStage("visual_inspect");
              if (launchRes.ok && launchRes.url) {
                lastLaunchedUrl = launchRes.url;
                ledger.markCompletionFlag("launched");
                ledger.recordCommandRun(
                  `launch_application (${launchRes.commandLabel})`,
                  ".",
                  0,
                  `HTTP ${launchRes.httpStatus ?? 200} ready at ${launchRes.url}`
                );
                pushTrace("launch_application", `App running at ${launchRes.url} (${launchRes.commandLabel})`);
                pushExecutionEvent({
                  category: "build",
                  status: "success",
                  tool: "launch_application",
                  title: `Launch application (${launchRes.commandLabel})`,
                  detail: `HTTP ${launchRes.httpStatus ?? 200} ready at ${launchRes.url}`,
                  command: launchRes.commandLabel
                });
              } else {
                ledger.recordError("runtime_error", launchRes.error || "App launch failed");
                pushTrace("launch_application", `App launch failed: ${launchRes.error}`);
                pushExecutionEvent({
                  category: "build",
                  status: "error",
                  tool: "launch_application",
                  title: "Launch application failed",
                  detail: launchRes.error || "App launch failed",
                  output: launchRes.error
                });
              }
              toolResult = launchRes;
            } else if (canonicalTool === "open_application_preview") {
              const merged = getMergedWorkspaceMap();
              const requestedEntry = typeof args.entry_path === "string" ? args.entry_path.replace(/^\/+/, "") : "";
              const entryPath = (requestedEntry && merged.has(requestedEntry) ? requestedEntry : "") || ["dist/index.html", "index.html", "public/index.html", "web/index.html"].find((p) => merged.has(p)) || Array.from(merged.keys()).find((p) => p.toLowerCase().endsWith(".html")) || "";
              if (!entryPath) {
                toolResult = { ok: false, error: "No HTML entry file found in workspace to open preview." };
              } else {
                prunePreviewSessions();
                const previewId = crypto7.randomBytes(12).toString("hex");
                previewSessions.set(previewId, {
                  id: previewId,
                  ownerSid: req.hceSession.sid,
                  files: new Map(merged),
                  updatedAt: Date.now()
                });
                const pt = issueScopedToken({
                  typ: "preview",
                  sid: req.hceSession.sid,
                  previewId
                });
                const previewUrl = `/api/preview/s/${previewId}/${entryPath.split("/").map(encodeURIComponent).join("/")}?pt=${encodeURIComponent(pt)}`;
                const fullLocalUrl = `http://127.0.0.1:${actualPortForTool()}${previewUrl}`;
                lastLaunchedUrl = fullLocalUrl;
                ledger.setStage("visual_inspect");
                pushTrace("open_application_preview", `Synced ${merged.size} files to live preview (${entryPath})`);
                pushExecutionEvent({
                  category: "build",
                  status: "success",
                  tool: "open_application_preview",
                  title: `Open live preview (${entryPath})`,
                  detail: `Synced ${merged.size} workspace files`,
                  path: entryPath
                });
                toolResult = {
                  ok: true,
                  previewId,
                  entryPath,
                  previewUrl,
                  localUrl: fullLocalUrl,
                  fileCount: merged.size
                };
              }
            } else if (canonicalTool === "capture_viewport_screenshot" || canonicalTool === "capture_full_page_screenshot" || canonicalTool === "capture_ui_screenshot") {
              const fullPage = canonicalTool === "capture_full_page_screenshot";
              const targetUrl = typeof args.target_url === "string" && args.target_url.trim() ? args.target_url.trim() : lastLaunchedUrl || void 0;
              const entryPath = typeof args.entry_path === "string" ? args.entry_path : void 0;
              const vw = typeof args.viewport_width === "number" ? args.viewport_width : fullPage ? 1440 : 1280;
              const vh = typeof args.viewport_height === "number" ? args.viewport_height : fullPage ? 900 : 800;
              const label = typeof args.label === "string" && args.label.trim() ? args.label.trim() : `${fullPage ? "Full page" : "Viewport"} (${vw}x${vh})`;
              const waitForSelector = typeof args.wait_for_selector === "string" ? args.wait_for_selector.trim() : void 0;
              const cap = await captureApplicationScreenshot({
                ownerSid: req.hceSession.sid,
                targetUrl,
                filesMap: getMergedWorkspaceMap(),
                entryPath,
                serverPort: actualPortForTool(),
                viewportWidth: vw,
                viewportHeight: vh,
                fullPage,
                label,
                waitForSelector
              });
              ledger.setStage("visual_inspect");
              if (cap.captured && cap.artifact && cap.pngBuffer) {
                recordScreenshotArtifact(cap.artifact);
                multimodalFollowUpParts.push({
                  inlineData: { mimeType: "image/png", data: cap.pngBuffer.toString("base64") }
                });
                multimodalFollowUpParts.push({
                  text: `Captured screenshot ${cap.artifact.shotId} (${cap.width}x${cap.height}, ${cap.entryPath}). Call inspect_screenshot(shot_id="${cap.artifact.shotId}") to verify visual quality and resolve any defects.`
                });
              }
              const telemetryDefects = deriveTelemetryDefects(cap.telemetry);
              pushTrace(
                canonicalTool,
                cap.captured && cap.artifact ? `Captured ${cap.width}x${cap.height} (${cap.artifact.shotId})${telemetryDefects.length > 0 ? ` \u2014 ${telemetryDefects.length} DOM defect(s)` : ""}` : `Capture failed (${cap.error || "browser unavailable"})`
              );
              pushExecutionEvent({
                category: "screenshot",
                status: cap.captured ? "success" : "error",
                tool: canonicalTool,
                title: cap.captured ? `Screenshot ${label}` : `Screenshot capture failed`,
                detail: cap.captured ? `${cap.width}x${cap.height} \xB7 ${telemetryDefects.length} DOM issue(s)` : cap.error || "Browser unavailable"
              });
              toolResult = {
                captured: cap.captured,
                shotId: cap.artifact?.shotId,
                screenshotUrl: cap.artifact?.url,
                entryPath: cap.entryPath,
                width: cap.width,
                height: cap.height,
                fullPage,
                telemetry: cap.telemetry,
                telemetryDefects,
                layoutAudit: cap.layoutAudit,
                error: cap.error
              };
            } else if (canonicalTool === "capture_responsive_screenshots") {
              const targetUrl = typeof args.target_url === "string" && args.target_url.trim() ? args.target_url.trim() : lastLaunchedUrl || void 0;
              const entryPath = typeof args.entry_path === "string" ? args.entry_path : void 0;
              const fullPage = args.full_page !== false;
              const labelPrefix = typeof args.label_prefix === "string" ? args.label_prefix.trim() : void 0;
              const suite = await captureResponsiveSuite({
                ownerSid: req.hceSession.sid,
                targetUrl,
                filesMap: getMergedWorkspaceMap(),
                entryPath,
                serverPort: actualPortForTool(),
                fullPage,
                labelPrefix
              });
              ledger.setStage("visual_inspect");
              const shotSummaries = [];
              for (const cap of suite.captures) {
                if (cap.captured && cap.artifact && cap.pngBuffer) {
                  recordScreenshotArtifact(cap.artifact);
                  multimodalFollowUpParts.push({
                    inlineData: { mimeType: "image/png", data: cap.pngBuffer.toString("base64") }
                  });
                  multimodalFollowUpParts.push({
                    text: `Responsive ${cap.artifact.viewportLabel} screenshot ${cap.artifact.shotId} (${cap.width}x${cap.height}).`
                  });
                  shotSummaries.push({
                    shotId: cap.artifact.shotId,
                    viewport: cap.artifact.viewportLabel,
                    width: cap.width,
                    height: cap.height,
                    url: cap.artifact.url,
                    defects: deriveTelemetryDefects(cap.telemetry)
                  });
                }
              }
              pushTrace(
                "capture_responsive_screenshots",
                suite.ok ? `Captured ${shotSummaries.length} responsive screenshots (desktop, tablet, mobile)` : `Responsive capture failed: ${suite.error || "browser unavailable"}`
              );
              pushExecutionEvent({
                category: "screenshot",
                status: suite.ok ? "success" : "error",
                tool: "capture_responsive_screenshots",
                title: `Responsive screenshots (${shotSummaries.length})`,
                detail: suite.ok ? "Desktop, tablet, and mobile captured" : suite.error || "Capture failed"
              });
              toolResult = {
                ok: suite.ok,
                shots: shotSummaries,
                error: suite.error
              };
            } else if (canonicalTool === "inspect_screenshot") {
              const shotId = typeof args.shot_id === "string" ? args.shot_id.trim() : "";
              const question = typeof args.question === "string" ? args.question.trim() : void 0;
              const visRes = await inspectScreenshotWithVision({
                shotId,
                ownerSid: req.hceSession.sid,
                question,
                aiClient: ai
              });
              ledger.setStage("visual_inspect");
              if (visRes.artifact) {
                const latestArt = getCapturedScreenshot(shotId);
                if (latestArt) recordScreenshotArtifact(latestArt);
              }
              if (visRes.pngBuffer) {
                multimodalFollowUpParts.push({
                  inlineData: { mimeType: "image/png", data: visRes.pngBuffer.toString("base64") }
                });
                multimodalFollowUpParts.push({
                  text: `Visual inspection of ${shotId}: verdict=${visRes.inspection.verdict}. ${visRes.inspection.summary}`
                });
              }
              if (visRes.inspection.verdict !== "inspection_unavailable") {
                ledger.recordVisionInspection(
                  shotId,
                  visRes.inspection.summary,
                  visRes.inspection.defects,
                  visRes.inspection.verdict === "passed" ? "pass" : "needs_fix"
                );
              } else if (visRes.inspection.defects.length > 0) {
                ledger.recordError("visual_defect", `${shotId}: ${visRes.inspection.defects.join("; ")}`);
              }
              pushTrace(
                "inspect_screenshot",
                `Inspected ${shotId}: ${visRes.inspection.verdict} (${visRes.inspection.defects.length} defect(s))`
              );
              pushExecutionEvent({
                category: "screenshot",
                status: visRes.inspection.verdict === "defects_found" ? "error" : "success",
                tool: "inspect_screenshot",
                title: `Vision QA: ${visRes.inspection.verdict}`,
                detail: visRes.inspection.summary
              });
              toolResult = {
                ok: visRes.ok,
                shotId,
                inspection: visRes.inspection,
                artifact: visRes.artifact
              };
            } else if (canonicalTool === "compare_screenshots") {
              const beforeShotId = typeof args.before_shot_id === "string" ? args.before_shot_id.trim() : "";
              const afterShotId = typeof args.after_shot_id === "string" ? args.after_shot_id.trim() : "";
              const goal = typeof args.goal === "string" ? args.goal.trim() : void 0;
              const cmpRes = await compareScreenshotsWithVision({
                beforeShotId,
                afterShotId,
                ownerSid: req.hceSession.sid,
                goal,
                aiClient: ai
              });
              ledger.setStage("visual_inspect");
              const afterArt = getCapturedScreenshot(afterShotId);
              if (afterArt) {
                recordScreenshotArtifact(afterArt);
              }
              if (cmpRes.improved && cmpRes.remainingDefects.length === 0) {
                hasInspectedScreenshot = true;
                unresolvedVisualDefects = 0;
                ledger.recordVisionInspection(afterShotId, cmpRes.summary, [], "pass");
              }
              pushTrace(
                "compare_screenshots",
                `Compared ${beforeShotId} \u2192 ${afterShotId}: ${cmpRes.improved ? "Improved" : "Needs refinement"} (${cmpRes.remainingDefects.length} remaining)`
              );
              pushExecutionEvent({
                category: "screenshot",
                status: cmpRes.remainingDefects.length > 0 ? "error" : "success",
                tool: "compare_screenshots",
                title: `Compare screenshots (${beforeShotId} \u2192 ${afterShotId})`,
                detail: cmpRes.summary
              });
              toolResult = cmpRes;
            } else if (canonicalTool === "inspect_element") {
              const selector = typeof args.selector === "string" ? args.selector.trim() : "";
              const targetUrl = typeof args.target_url === "string" && args.target_url.trim() ? args.target_url.trim() : lastLaunchedUrl || void 0;
              const entryPath = typeof args.entry_path === "string" ? args.entry_path : void 0;
              const vw = typeof args.viewport_width === "number" ? args.viewport_width : 1280;
              const vh = typeof args.viewport_height === "number" ? args.viewport_height : 800;
              const elemRes = await inspectPageElement({
                selector,
                targetUrl,
                filesMap: getMergedWorkspaceMap(),
                entryPath,
                serverPort: actualPortForTool(),
                viewportWidth: vw,
                viewportHeight: vh
              });
              pushTrace(
                "inspect_element",
                elemRes.ok ? `Inspected "${selector}": ${elemRes.info?.foundCount ?? 0} match(es)` : `Element inspection failed (${elemRes.error})`
              );
              pushExecutionEvent({
                category: "screenshot",
                status: elemRes.ok ? "success" : "error",
                tool: "inspect_element",
                title: `Inspect DOM element "${selector}"`,
                detail: elemRes.ok ? `${elemRes.info?.foundCount ?? 0} match(es)` : elemRes.error || "Inspection failed"
              });
              toolResult = elemRes;
            } else if (canonicalTool === "update_task_ledger") {
              const reqs = Array.isArray(args.requirements) ? args.requirements.filter((r) => typeof r === "string" && r.trim().length > 0) : [];
              if (reqs.length > 0) {
                ledger.upsertRequirements(
                  reqs.map((label, idx) => ({
                    id: `req-${idx + 1}`,
                    label: label.trim(),
                    status: "pending"
                  }))
                );
              }
              const completedReq = typeof args.completed_requirement === "string" ? args.completed_requirement.trim() : "";
              if (completedReq) {
                ledger.upsertRequirements([
                  {
                    id: `req-${completedReq.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24)}`,
                    label: completedReq,
                    status: "completed",
                    evidence: typeof args.summary === "string" ? args.summary : void 0
                  }
                ]);
              }
              const stageRaw = typeof args.stage === "string" ? args.stage.trim().toLowerCase() : "";
              const stageAliases = {
                intake: "understand",
                understand: "understand",
                inspecting: "inspect",
                inspect: "inspect",
                planning: "plan",
                plan: "plan",
                implementing: "implement",
                implement: "implement",
                building: "build",
                build: "build",
                testing: "test",
                test: "test",
                visual_qa: "visual_inspect",
                visual_inspect: "visual_inspect",
                recover: "recover",
                verified: "verify",
                verify: "verify",
                reporting: "report",
                report: "report"
              };
              const mappedStage = stageAliases[stageRaw];
              if (mappedStage) {
                ledger.setStage(mappedStage);
              }
              pushTrace("update_task_ledger", `Updated task ledger (stage: ${ledger.currentStage})`);
              toolResult = {
                ok: true,
                stage: ledger.currentStage,
                snapshot: ledger.toContextSnapshot()
              };
            } else if (canonicalTool === "search_package_registry") {
              const ecosystem = typeof args.ecosystem === "string" ? args.ecosystem : "npm";
              const query = typeof args.query === "string" ? args.query : "";
              const pkgRes = await searchPackageRegistry(ecosystem, query);
              pushTrace("search_package_registry", `Found ${pkgRes.packages.length} ${pkgRes.ecosystem} package(s) for "${pkgRes.query}"`);
              toolResult = pkgRes;
            } else if (canonicalTool === "update_execution_checklist") {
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
            } else if (canonicalTool === "build_deliverable_package") {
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
                  pushExecutionEvent({
                    category: "build",
                    status: "success",
                    tool: "build_deliverable_package",
                    title: `Package deliverable: ${buildRes.deliverable.filename}`,
                    detail: buildRes.deliverable.summary,
                    output: buildRes.commandOutput
                  });
                } else {
                  buildFailureLoops++;
                  if (buildRes.commandOutput) recentBuildLogs.push(buildRes.commandOutput);
                  latestDiagnostics = buildRes.diagnostics;
                  pushTrace("build_deliverable_package", `Packaging failed (${buildRes.errors.length} error(s))`);
                  pushExecutionEvent({
                    category: "build",
                    status: "error",
                    tool: "build_deliverable_package",
                    title: `Package deliverable (${target}) failed`,
                    detail: buildRes.errors[0] || `${buildRes.errors.length} error(s)`,
                    output: [buildRes.errors.join("\n"), buildRes.commandOutput || ""].filter(Boolean).join("\n"),
                    diagnostics: latestDiagnostics
                  });
                }
                toolResult = buildRes;
              }
            } else if (canonicalTool === "replan_task") {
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
              pushExecutionEvent({
                category: "planning",
                status: "running",
                tool: "replan_task",
                title: "Replanned task breakdown",
                detail: rootCause ? `Root cause: ${rootCause}` : nextPart || goal || `${parts.length} sub-part(s)`
              });
              toolResult = {
                ok: true,
                goal,
                rootCause,
                subPartsCount: parts.length,
                nextPartToExecute: nextPart
              };
            } else if (canonicalTool === "propose_firebase_setup" && mode === "agent") {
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
                pushExecutionEvent({
                  category: "planning",
                  status: "pending_approval",
                  tool: "propose_firebase_setup",
                  title: `Stage Firebase setup (${projectId})`,
                  detail: "Awaiting explicit user agreement for Firestore security rules",
                  proposalId
                });
                toolResult = {
                  status: "pending_user_permission",
                  proposalId,
                  projectId,
                  message: "Firebase project configuration and firestore.rules staged for explicit user agreement before creating/writing config files."
                };
              }
            } else if (canonicalTool === "deploy_to_free_hosting") {
              const provider = typeof args.provider === "string" ? args.provider.trim().toLowerCase() : "hce-live-preview";
              const projectName = typeof args.project_name === "string" && args.project_name.trim() ? args.project_name.trim() : suggestedWorkspaceName || workspace.name || "my-project";
              const repoUrl = typeof args.repo_url === "string" ? args.repo_url.trim() : void 0;
              const entryHtmlPath = typeof args.entry_html_path === "string" ? args.entry_html_path.trim() : void 0;
              const buildOutputDir = typeof args.build_output_dir === "string" ? args.build_output_dir.trim() : void 0;
              const deployRes = stageFreeHostingDeployment({
                provider,
                projectName,
                repoUrl,
                entryHtmlPath,
                buildOutputDir
              });
              for (const fileToStage of deployRes.filesToCreate) {
                const checked = validateWorkspaceRelativePath(fileToStage.path);
                if (checked.ok) {
                  const filePath = checked.path;
                  const written = await formatAndUpsertFileProposal({
                    filePath,
                    content: fileToStage.content,
                    rationale: fileToStage.rationale,
                    isSurgicalEdit: false
                  });
                  pushExecutionEvent({
                    category: "file",
                    status: buildMode ? "success" : "pending_approval",
                    tool: "deploy_to_free_hosting",
                    title: `Configure ${filePath}`,
                    detail: fileToStage.rationale,
                    path: filePath,
                    proposalId: written.proposalId,
                    additions: written.additions,
                    deletions: written.deletions,
                    formatterUsed: written.formatterUsed
                  });
                }
              }
              lastVerifyAfterFinalEdit = false;
              pushTrace("deploy_to_free_hosting", `Configured ${provider} free hosting (${deployRes.liveUrl})`);
              toolResult = {
                ok: true,
                status: buildMode ? "applied" : "pending_user_permission",
                provider: deployRes.provider,
                liveUrl: deployRes.liveUrl,
                previewUrl: deployRes.previewUrl,
                filesStaged: deployRes.filesToCreate.map((f) => f.path),
                instructions: deployRes.instructions,
                message: deployRes.message
              };
            } else {
              toolResult = { error: `Tool "${callName}" is unavailable or unsupported.` };
            }
          } catch (toolErr) {
            const toolMsg = toolErr instanceof Error ? toolErr.message : String(toolErr);
            recentBuildLogs.push(toolMsg);
            buildFailureLoops++;
            pushExecutionEvent({
              category: "command",
              status: "error",
              tool: canonicalTool,
              title: `${callName} failed`,
              detail: toolMsg,
              output: toolMsg
            });
            toolResult = { error: toolMsg };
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
      ledger.setStage("report");
      const executionReport = ledger.buildVerifiedChangeReport();
      const changedFilesSummary = buildChangedFilesSummary(proposals, buildMode);
      if (toolExecutionsCount > 0 && (!finalReply || finalReply.trim().length < 20 || executionReport.outstandingIssues.length > 0 && finalReply.trim().length < 80)) {
        sendEvent({
          type: "status",
          message: "Summarizing verified execution results and preparing final response...",
          step: maxIterations
        });
        try {
          const synthPrompt = buildPostToolSynthesisPrompt({
            prompt,
            report: executionReport,
            executionEvents,
            changedFilesSummary,
            hitMaxIterations: !finalReply
          });
          const synthContents = compactAgentConversationContents(
            [
              ...contents,
              {
                role: "user",
                parts: [{ text: synthPrompt }]
              }
            ],
            8
          );
          const synthRes = await generateWithModelFallback({
            generateContent: (params) => ai.models.generateContent(params),
            contents: synthContents,
            systemInstruction: `${systemInstruction}

=== FINAL RESPONSE SYNTHESIS ===
All tool calls have completed. Write a grounded final natural-language response based strictly on verified execution results.`,
            tools: void 0,
            reasoning: "deep",
            mode
          });
          const synthText = (synthRes.response.text ?? "").trim();
          if (synthText) {
            finalReply = synthText;
            activeModelLabel = synthRes.model.label;
          }
        } catch (synthErr) {
          console.warn("[HCE Agent Final Synthesis Fallback]", synthErr);
        }
      }
      if (!finalReply) {
        finalReply = buildGroundedFallbackReply({
          report: executionReport,
          changedFilesSummary,
          executionEvents
        });
      }
      const resolvedSuggestedWorkspaceName = suggestedWorkspaceName || (!workspace.name.trim() && proposals.some((p) => p.action === "create") ? "hce-project" : "");
      const durationMs = Math.max(0, Date.now() - requestStartedAt);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      const progressUpdates = progressTracker.getUpdates();
      if (wantsStream) {
        sendEvent({ type: "report", report: executionReport });
        sendEvent({
          type: "done",
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          buildMode,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || void 0,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
          screenshots: capturedScreenshots,
          executionReport,
          progressUpdates,
          executionEvents,
          changedFilesSummary
        });
        res.end();
      } else {
        res.json({
          reply: finalReply,
          modelUsed: activeModelLabel,
          durationMs,
          buildMode,
          suggestedWorkspaceName: resolvedSuggestedWorkspaceName || void 0,
          traces,
          proposals,
          checklist: executionChecklist,
          deliverables,
          screenshots: capturedScreenshots,
          executionReport,
          progressUpdates,
          executionEvents,
          changedFilesSummary
        });
      }
    } catch (err) {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      const parsed = parseGeminiError(err);
      const statusCode = typeof err?.statusCode === "number" ? err.statusCode : parsed.status && parsed.status >= 400 && parsed.status < 600 ? parsed.status : 500;
      console.error("[HCE Agent Error]", redactProviderSecrets(err instanceof Error ? err.stack || err.message : String(err)));
      if (streamStarted && !res.writableEnded) {
        sendEvent({ type: "error", error: redactProviderSecrets(parsed.message) });
        res.end();
      } else {
        res.status(statusCode).json({ error: redactProviderSecrets(parsed.message) });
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
  const httpServer = http2.createServer(app);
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
      const indexFile = path12.join(distDir, "index.html");
      if (fs10.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send("Build output not found. Run npm run build first.");
      }
    });
  }
  const terminalWss = new WebSocketServer({ noServer: true });
  httpServer.on("upgrade", (req, socket, head) => {
    let reqUrl;
    try {
      reqUrl = new URL(req.url || "/", "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    if (reqUrl.pathname !== "/api/terminal/ws") {
      return;
    }
    const originHeader = req.headers.origin;
    const expectedHost = ((Array.isArray(req.headers["x-forwarded-host"]) ? req.headers["x-forwarded-host"][0] : req.headers["x-forwarded-host"]) || req.headers.host || "").split(",")[0].trim().toLowerCase();
    if (typeof originHeader === "string" && originHeader.trim()) {
      try {
        const parsedOrigin = new URL(originHeader.trim());
        if (!expectedHost || parsedOrigin.host.toLowerCase() !== expectedHost) {
          socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
          socket.destroy();
          return;
        }
      } catch {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    terminalWss.handleUpgrade(req, socket, head, (ws) => {
      const sendJson = (payload) => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify(payload));
        }
      };
      const initialToken = reqUrl.searchParams.get("token") || "";
      let authenticatedSid = null;
      if (initialToken) {
        const verified = verifySessionToken(initialToken);
        if (!verified) {
          sendJson({ type: "error", message: "Invalid or expired HCE session token." });
          ws.close(4401, "Unauthorized");
          return;
        }
        authenticatedSid = verified.sid;
      }
      const attachedDetachers = /* @__PURE__ */ new Map();
      const attachToSession = (sessionId) => {
        if (!authenticatedSid) return;
        if (attachedDetachers.has(sessionId)) return;
        const attached = terminalSessionManager.attachListener(sessionId, authenticatedSid, (ev) => {
          sendJson(ev);
        });
        if (!attached) {
          sendJson({ type: "error", sessionId, message: "Terminal session not found." });
          return;
        }
        attachedDetachers.set(sessionId, attached.detach);
        sendJson({ type: "ready", session: attached.session, scrollback: attached.scrollback });
      };
      const authTimeout = authenticatedSid ? null : setTimeout(() => {
        if (!authenticatedSid) {
          sendJson({ type: "error", message: "WebSocket authentication timeout." });
          ws.close(4401, "Unauthorized");
        }
      }, 5e3);
      ws.on("message", (rawData) => {
        let msg;
        try {
          msg = JSON.parse(rawData.toString());
        } catch {
          sendJson({ type: "error", message: "Invalid JSON payload." });
          return;
        }
        const type = typeof msg.type === "string" ? msg.type : "";
        if (type === "auth") {
          const token = typeof msg.token === "string" ? msg.token : "";
          const verified = verifySessionToken(token);
          if (!verified) {
            sendJson({ type: "error", message: "Invalid or expired HCE session token." });
            ws.close(4401, "Unauthorized");
            return;
          }
          authenticatedSid = verified.sid;
          if (authTimeout) clearTimeout(authTimeout);
          sendJson({ type: "authenticated", sid: verified.sid });
          return;
        }
        if (!authenticatedSid) {
          sendJson({ type: "error", message: "Authenticate first." });
          return;
        }
        if (type === "attach") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          if (sessionId) {
            attachToSession(sessionId);
            if (typeof msg.cols === "number" && typeof msg.rows === "number") {
              terminalSessionManager.resize(sessionId, authenticatedSid, msg.cols, msg.rows);
            }
          }
          return;
        }
        if (type === "create") {
          const rawFiles = Array.isArray(msg.files) ? msg.files.filter((f) => typeof f?.path === "string" && typeof f?.content === "string").map((f) => ({ path: f.path, content: f.content })) : [];
          const rawFolders = Array.isArray(msg.folders) ? msg.folders.filter((f) => typeof f === "string") : [];
          void terminalSessionManager.createSession({
            ownerSid: authenticatedSid,
            workspaceSessionKey: typeof msg.workspaceSessionKey === "string" && msg.workspaceSessionKey.trim() ? `${authenticatedSid}:${msg.workspaceSessionKey.trim()}` : `${authenticatedSid}:interactive`,
            workspaceName: typeof msg.workspaceName === "string" && msg.workspaceName.trim() ? msg.workspaceName.trim() : "workspace",
            localWorkspaceRoot: typeof msg.localWorkspaceRoot === "string" && canBindLocalWorkspace(req) && msg.localWorkspaceRoot.trim() || localWorkspaceRootsBySid.get(authenticatedSid) || process.env.HCE_WORKSPACE_ROOT?.trim() || void 0,
            shellId: typeof msg.shellId === "string" ? msg.shellId : void 0,
            title: typeof msg.title === "string" ? msg.title : void 0,
            initialRelCwd: typeof msg.initialRelCwd === "string" ? msg.initialRelCwd : void 0,
            cols: typeof msg.cols === "number" ? msg.cols : void 0,
            rows: typeof msg.rows === "number" ? msg.rows : void 0,
            files: rawFiles,
            folders: rawFolders
          }).then((created) => {
            attachToSession(created.id);
          }).catch((err) => {
            sendJson({
              type: "error",
              message: err instanceof Error ? err.message : "Failed to create terminal session."
            });
          });
          return;
        }
        if (type === "input") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          const data = typeof msg.data === "string" ? msg.data : "";
          if (sessionId && data) {
            terminalSessionManager.writeInput(sessionId, authenticatedSid, data);
          }
          return;
        }
        if (type === "resize") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          const cols = typeof msg.cols === "number" ? msg.cols : 100;
          const rows = typeof msg.rows === "number" ? msg.rows : 28;
          if (sessionId) {
            terminalSessionManager.resize(sessionId, authenticatedSid, cols, rows);
          }
          return;
        }
        if (type === "signal") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          if (sessionId) {
            void terminalSessionManager.interruptForeground(sessionId, authenticatedSid);
          }
          return;
        }
        if (type === "sync") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          const rawFiles = Array.isArray(msg.files) ? msg.files.filter((f) => typeof f?.path === "string" && typeof f?.content === "string").map((f) => ({ path: f.path, content: f.content })) : void 0;
          const rawFolders = Array.isArray(msg.folders) ? msg.folders.filter((f) => typeof f === "string") : void 0;
          if (sessionId) {
            void terminalSessionManager.syncSessionFiles({
              sessionId,
              ownerSid: authenticatedSid,
              files: rawFiles,
              folders: rawFolders
            }).then((synced) => {
              if (synced) {
                sendJson({ type: "synced", sessionId, ...synced });
              }
            });
          }
          return;
        }
        if (type === "close") {
          const sessionId = typeof msg.sessionId === "string" ? msg.sessionId : "";
          if (sessionId) {
            attachedDetachers.get(sessionId)?.();
            attachedDetachers.delete(sessionId);
            void terminalSessionManager.killSession(sessionId, authenticatedSid);
          }
        }
      });
      ws.on("close", () => {
        if (authTimeout) clearTimeout(authTimeout);
        for (const detach of attachedDetachers.values()) {
          detach();
        }
        attachedDetachers.clear();
      });
    });
  });
  await new Promise((resolve, reject) => {
    const onError = (err) => {
      httpServer.off("error", onError);
      reject(err);
    };
    httpServer.once("error", onError);
    httpServer.listen(serverPort, listenHost, () => {
      httpServer.off("error", onError);
      const boundAddr = httpServer.address();
      if (typeof boundAddr === "object" && boundAddr && boundAddr.port > 0) {
        resolvedListenPort = boundAddr.port;
      }
      resolve();
    });
  });
  const addr = httpServer.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : serverPort;
  resolvedListenPort = actualPort;
  const displayHost = listenHost === "0.0.0.0" ? "localhost" : listenHost;
  console.log(`Hafiz Code Editor (HCE) server running at http://${displayHost}:${actualPort}`);
  let closed = false;
  const shutdown = async () => {
    if (closed) return;
    closed = true;
    await Promise.all([
      killAllWorkspaceProcesses().catch(() => void 0),
      shutdownAllInteractiveTerminals().catch(() => void 0),
      shutdownAllLaunchedApps().catch(() => void 0)
    ]);
    await new Promise((resolve) => {
      terminalWss.close(() => resolve());
    }).catch(() => void 0);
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
    const resolvedInvoked = fs10.existsSync(invokedPath) ? fs10.realpathSync(invokedPath) : path12.resolve(invokedPath);
    const resolvedSelf = fs10.existsSync(__filename) ? fs10.realpathSync(__filename) : path12.resolve(__filename);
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
