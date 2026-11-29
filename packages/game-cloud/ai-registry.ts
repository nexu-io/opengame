import type { GameAiProviderMeta } from '../../shared/game-contract.ts';
import type { AiProviderAdapter, GameCloudManifest } from './contract.ts';
import { validateSupabaseUrl } from './providers/supabase-protocol.ts';

function gatewayOrigins(manifest: GameCloudManifest): string[] {
  if (!manifest.ai?.enabled || !manifest.ai.gatewayUrl) return [];
  try {
    return [new URL(manifest.ai.gatewayUrl).origin];
  } catch {
    return [];
  }
}

function gatewayHosts(manifest: GameCloudManifest): string[] {
  if (!manifest.ai?.enabled || !manifest.ai.gatewayUrl) return [];
  try {
    return [new URL(manifest.ai.gatewayUrl).host];
  } catch {
    return [];
  }
}

function buildPublicAiConfig(manifest: GameCloudManifest): Record<string, unknown> {
  const ai = manifest.ai;
  return {
    enabled: Boolean(ai?.enabled && ai.provider !== 'none'),
    provider: ai?.provider ?? 'none',
    billingMode: ai?.billingMode ?? 'creator-plan',
    ...(ai?.appId ? { appId: ai.appId } : {}),
    ...(ai?.gatewayUrl ? { gatewayUrl: ai.gatewayUrl } : {}),
    modalities: ai?.modalities ?? ['text', 'structured'],
    ...(ai?.allowedModels?.length ? { allowedModels: [...ai.allowedModels] } : {}),
    ...(ai?.quota ? { quota: { ...ai.quota } } : {}),
  };
}

const noneAiAdapter: AiProviderAdapter = {
  meta: {
    id: 'none',
    label: 'AI Disabled',
    description: 'No runtime AI inference enabled for this game.',
    billingMode: 'custom',
    supportsStreaming: false,
    supportsMultimodal: false,
  },
  validateConfig() {},
  cspOrigins: () => [],
  allowedValidateHosts: () => [],
  buildClientAiConfig: manifest => buildPublicAiConfig(manifest),
};

const openMotionManagedAiAdapter: AiProviderAdapter = {
  meta: {
    id: 'openmotion-managed',
    label: 'OpenMotion Managed AI Gateway (B2B2C)',
    description: 'Creator plan-backed AI inference mediated by short-lived player grants, RPM limits, and per-game credit budgets.',
    billingMode: 'creator-plan',
    supportsStreaming: true,
    supportsMultimodal: true,
  },
  validateConfig(manifest) {
    if (manifest.ai?.gatewayUrl) {
      validateSupabaseUrl(manifest.ai.gatewayUrl, { allowLoopback: true });
    }
  },
  cspOrigins: manifest => gatewayOrigins(manifest),
  allowedValidateHosts: manifest => gatewayHosts(manifest),
  buildClientAiConfig: manifest => buildPublicAiConfig(manifest),
};

const edgeProxyAiAdapter: AiProviderAdapter = {
  meta: {
    id: 'edge-proxy',
    label: 'Supabase Edge AI Proxy (BYOK)',
    description: 'Routes AI calls through this game\'s isolated Edge Function so creator model keys remain in server secrets.',
    billingMode: 'byok',
    supportsStreaming: true,
    supportsMultimodal: true,
  },
  validateConfig() {},
  cspOrigins: () => [],
  allowedValidateHosts: () => [],
  buildClientAiConfig: manifest => buildPublicAiConfig(manifest),
};

const customAiAdapter: AiProviderAdapter = {
  meta: {
    id: 'custom',
    label: 'Custom AI Gateway',
    description: 'Connect your own inference gateway endpoint via GameBridge.registerAiDriver().',
    billingMode: 'custom',
    supportsStreaming: true,
    supportsMultimodal: true,
  },
  validateConfig(manifest) {
    if (manifest.ai?.gatewayUrl) {
      validateSupabaseUrl(manifest.ai.gatewayUrl, { allowLoopback: true });
    }
  },
  cspOrigins: manifest => gatewayOrigins(manifest),
  allowedValidateHosts: manifest => gatewayHosts(manifest),
  buildClientAiConfig: manifest => buildPublicAiConfig(manifest),
};

const aiRegistry = new Map<string, AiProviderAdapter>([
  ['none', noneAiAdapter],
  ['openmotion-managed', openMotionManagedAiAdapter],
  ['edge-proxy', edgeProxyAiAdapter],
  ['custom', customAiAdapter],
]);

export function registerAiProvider(adapter: AiProviderAdapter): void {
  aiRegistry.set(adapter.meta.id, adapter);
}

export function getAiProvider(id?: string | null): AiProviderAdapter {
  if (id && aiRegistry.has(id)) {
    return aiRegistry.get(id)!;
  }
  return noneAiAdapter;
}

export function listAiProviders(): GameAiProviderMeta[] {
  return [...aiRegistry.values()].map(adapter => adapter.meta);
}
