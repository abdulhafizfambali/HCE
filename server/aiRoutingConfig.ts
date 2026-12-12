import fs from 'node:fs';
import path from 'node:path';
import {
  ALL_AI_PROVIDER_IDS,
  getAllAiProviderConfigStatus,
  type AiProviderId,
  type EnvConfigOptions,
} from './envConfig.ts';
import { FREE_GEMINI_MODELS } from './geminiFailover.ts';

export const DEFAULT_PROVIDER_PRIORITY: readonly AiProviderId[] = [
  'openrouter',
  'groq',
  'gemini',
] as const;

export const AI_PROVIDER_LABELS: Record<AiProviderId, string> = {
  openrouter: 'OpenRouter',
  groq: 'Groq',
  gemini: 'Google Gemini',
};

export interface ProviderModelEntry {
  id: string;
  label: string;
  providerId: AiProviderId;
  supportsTools: boolean;
  supportsStructuredOutput: boolean;
  supportsVision: boolean;
  freeTier: boolean;
  description?: string;
}

export const AI_PROVIDER_MODELS: Record<AiProviderId, readonly ProviderModelEntry[]> = {
  openrouter: [
    {
      id: 'openai/gpt-oss-120b:free',
      label: 'GPT-OSS 120B (Free)',
      providerId: 'openrouter',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'High-reasoning open model with tool calling via OpenRouter',
    },
    {
      id: 'qwen/qwen3-coder:free',
      label: 'Qwen3 Coder 480B (Free)',
      providerId: 'openrouter',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'Specialized coding model with tool calling via OpenRouter',
    },
    {
      id: 'meta-llama/llama-3.3-70b-instruct:free',
      label: 'Llama 3.3 70B Instruct (Free)',
      providerId: 'openrouter',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'General software engineering model with function calling',
    },
    {
      id: 'mistralai/mistral-small-3.1-24b-instruct:free',
      label: 'Mistral Small 3.1 24B (Free)',
      providerId: 'openrouter',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: true,
      freeTier: true,
      description: 'Tool-capable & vision-capable model via OpenRouter',
    },
    {
      id: 'openrouter/free',
      label: 'OpenRouter Free Auto Router',
      providerId: 'openrouter',
      supportsTools: true,
      supportsStructuredOutput: false,
      supportsVision: false,
      freeTier: true,
      description: 'OpenRouter automatic free-tier model router',
    },
    {
      id: 'google/gemma-3-27b-it:free',
      label: 'Gemma 3 27B IT (Free, Vision)',
      providerId: 'openrouter',
      supportsTools: false,
      supportsStructuredOutput: false,
      supportsVision: true,
      freeTier: true,
      description: 'Vision/text model (no function tool calling)',
    },
  ],
  groq: [
    {
      id: 'llama-3.3-70b-versatile',
      label: 'Llama 3.3 70B Versatile',
      providerId: 'groq',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'Fast tool-calling flagship model on Groq',
    },
    {
      id: 'qwen/qwen3-32b',
      label: 'Qwen3 32B',
      providerId: 'groq',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'Strong coding & reasoning model on Groq',
    },
    {
      id: 'meta-llama/llama-4-scout-17b-16e-instruct',
      label: 'Llama 4 Scout 17B (Vision + Tools)',
      providerId: 'groq',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: true,
      freeTier: true,
      description: 'Multimodal vision + tool-calling model on Groq',
    },
    {
      id: 'llama-3.1-8b-instant',
      label: 'Llama 3.1 8B Instant',
      providerId: 'groq',
      supportsTools: true,
      supportsStructuredOutput: true,
      supportsVision: false,
      freeTier: true,
      description: 'Ultra-low-latency fast fallback model on Groq',
    },
  ],
  gemini: FREE_GEMINI_MODELS.map((m) => ({
    id: m.id,
    label: m.label,
    providerId: 'gemini' as const,
    supportsTools: true,
    supportsStructuredOutput: true,
    supportsVision: true,
    freeTier: true,
    description: 'Google Gemini last-fallback tier (multimodal + function calling)',
  })),
};

export interface AiRoutingConfig {
  priorityOrder: AiProviderId[];
  selectedProvider: 'auto' | AiProviderId;
  selectedModels: Partial<Record<AiProviderId, string>>;
  updatedAt?: number;
}

const ROUTING_FILENAME = '.hce-ai-routing.json';
let inMemoryFallbackConfig: AiRoutingConfig | null = null;

export function normalizePriorityOrder(input: unknown): AiProviderId[] {
  const seen = new Set<AiProviderId>();
  const out: AiProviderId[] = [];
  if (Array.isArray(input)) {
    for (const item of input) {
      if (
        typeof item === 'string' &&
        (ALL_AI_PROVIDER_IDS as readonly string[]).includes(item) &&
        !seen.has(item as AiProviderId)
      ) {
        const id = item as AiProviderId;
        seen.add(id);
        out.push(id);
      }
    }
  }
  for (const def of DEFAULT_PROVIDER_PRIORITY) {
    if (!seen.has(def)) {
      seen.add(def);
      out.push(def);
    }
  }
  return out;
}

export function normalizeAiRoutingConfig(raw: unknown): AiRoutingConfig {
  const base: AiRoutingConfig = {
    priorityOrder: [...DEFAULT_PROVIDER_PRIORITY],
    selectedProvider: 'auto',
    selectedModels: {},
  };
  if (!raw || typeof raw !== 'object') {
    return base;
  }
  const rec = raw as Record<string, unknown>;
  const priorityOrder = normalizePriorityOrder(rec.priorityOrder);
  const selectedProvider =
    rec.selectedProvider === 'auto' ||
    (typeof rec.selectedProvider === 'string' &&
      (ALL_AI_PROVIDER_IDS as readonly string[]).includes(rec.selectedProvider))
      ? (rec.selectedProvider as 'auto' | AiProviderId)
      : 'auto';

  const selectedModels: Partial<Record<AiProviderId, string>> = {};
  if (rec.selectedModels && typeof rec.selectedModels === 'object') {
    const rawModels = rec.selectedModels as Record<string, unknown>;
    for (const pid of ALL_AI_PROVIDER_IDS) {
      const mVal = rawModels[pid];
      if (typeof mVal === 'string') {
        const clean = mVal.trim();
        if (clean && clean !== 'auto' && clean.length <= 160 && !/[\r\n]/.test(clean)) {
          selectedModels[pid as AiProviderId] = clean;
        }
      }
    }
  }

  return {
    priorityOrder,
    selectedProvider,
    selectedModels,
    updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : undefined,
  };
}

export function resolveRoutingConfigPath(options: EnvConfigOptions = {}): string {
  const userData = options.userDataDir?.trim();
  const appRoot = options.appRootDir?.trim();
  const cwd = options.cwd?.trim() || process.cwd();
  const baseDir = userData || appRoot || cwd;
  return path.join(baseDir, ROUTING_FILENAME);
}

export function getAiRoutingConfig(options: EnvConfigOptions = {}): AiRoutingConfig {
  const filePath = resolveRoutingConfigPath(options);
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return normalizeAiRoutingConfig(parsed);
    }
  } catch {
    // fallback below
  }
  if (inMemoryFallbackConfig) {
    return normalizeAiRoutingConfig(inMemoryFallbackConfig);
  }
  return {
    priorityOrder: [...DEFAULT_PROVIDER_PRIORITY],
    selectedProvider: 'auto',
    selectedModels: {},
  };
}

export function saveAiRoutingConfig(
  patch: Partial<AiRoutingConfig>,
  options: EnvConfigOptions = {}
): AiRoutingConfig {
  const current = getAiRoutingConfig(options);
  const mergedSelectedModels: Partial<Record<AiProviderId, string>> = {
    ...current.selectedModels,
  };
  if (patch.selectedModels && typeof patch.selectedModels === 'object') {
    for (const pid of ALL_AI_PROVIDER_IDS) {
      if (Object.prototype.hasOwnProperty.call(patch.selectedModels, pid)) {
        const val = patch.selectedModels[pid];
        if (!val || val === 'auto') {
          delete mergedSelectedModels[pid as AiProviderId];
        } else {
          mergedSelectedModels[pid as AiProviderId] = String(val).trim();
        }
      }
    }
  }

  const next = normalizeAiRoutingConfig({
    priorityOrder: patch.priorityOrder ?? current.priorityOrder,
    selectedProvider: patch.selectedProvider ?? current.selectedProvider,
    selectedModels: mergedSelectedModels,
    updatedAt: Date.now(),
  });

  inMemoryFallbackConfig = next;
  const filePath = resolveRoutingConfigPath(options);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(next, null, 2), 'utf8');
  } catch {
    // read-only container fallback keeps inMemoryFallbackConfig cleanly
  }
  return next;
}

export function resetAiRoutingConfig(options: EnvConfigOptions = {}): AiRoutingConfig {
  const fresh: AiRoutingConfig = {
    priorityOrder: [...DEFAULT_PROVIDER_PRIORITY],
    selectedProvider: 'auto',
    selectedModels: {},
    updatedAt: Date.now(),
  };
  inMemoryFallbackConfig = fresh;
  const filePath = resolveRoutingConfigPath(options);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(fresh, null, 2), 'utf8');
  } catch {
    // ignore read-only fs
  }
  return fresh;
}

export function getProviderModelsCatalog(providerId?: AiProviderId): ProviderModelEntry[] {
  if (providerId) {
    return [...AI_PROVIDER_MODELS[providerId]];
  }
  return [
    ...AI_PROVIDER_MODELS.openrouter,
    ...AI_PROVIDER_MODELS.groq,
    ...AI_PROVIDER_MODELS.gemini,
  ];
}

export function resolveModelCandidatesForProvider(params: {
  providerId: AiProviderId;
  preferredModelId?: string;
  needsTools?: boolean;
  needsImages?: boolean;
  needsStructuredOutput?: boolean;
  customModelAllowed?: boolean;
}): ProviderModelEntry[] {
  const baseCatalog = [...AI_PROVIDER_MODELS[params.providerId]];
  const preferred = params.preferredModelId?.trim();

  if (preferred && preferred !== 'auto') {
    const existingIdx = baseCatalog.findIndex((m) => m.id === preferred);
    if (existingIdx !== -1) {
      const [chosen] = baseCatalog.splice(existingIdx, 1);
      baseCatalog.unshift(chosen);
    } else if (params.customModelAllowed !== false) {
      baseCatalog.unshift({
        id: preferred,
        label: preferred,
        providerId: params.providerId,
        supportsTools: true,
        supportsStructuredOutput: true,
        supportsVision: Boolean(params.needsImages),
        freeTier: false,
        description: 'Custom user-selected model ID',
      });
    }
  }

  return baseCatalog.filter((entry) => {
    // Allow explicit user override to attempt unless strictly incompatible image request with known text-only model
    const isExplicitPreferred = Boolean(preferred && entry.id === preferred);
    if (params.needsTools && !entry.supportsTools && !isExplicitPreferred) return false;
    if (params.needsImages && !entry.supportsVision) return false;
    if (params.needsStructuredOutput && !entry.supportsStructuredOutput && !isExplicitPreferred) {
      // Keep as fallback if no strict structured output exists
      return true;
    }
    return true;
  });
}

export function getRoutingSnapshot(options: EnvConfigOptions = {}) {
  const routing = getAiRoutingConfig(options);
  const statusSnapshot = getAllAiProviderConfigStatus(options);
  return {
    routing,
    defaultPriorityOrder: [...DEFAULT_PROVIDER_PRIORITY],
    modelsByProvider: AI_PROVIDER_MODELS,
    configuredProviders: routing.priorityOrder.filter(
      (pid) => statusSnapshot.providers[pid]?.configured
    ),
  };
}
