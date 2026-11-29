import type { GameBackendProviderMeta } from '../../shared/game-contract.ts';
import { normalizeBackendProvider, type CloudProviderAdapter } from './contract.ts';
import { customCloudAdapter } from './providers/custom-cloud.ts';
import { noneCloudAdapter } from './providers/none.ts';
import { supabaseLocalAdapter } from './providers/supabase-local.ts';
import { supabaseRemoteAdapter } from './providers/supabase-remote.ts';

const registry = new Map<string, CloudProviderAdapter>([
  ['none', noneCloudAdapter],
  ['supabase-local', supabaseLocalAdapter],
  ['supabase', supabaseRemoteAdapter],
  ['custom', customCloudAdapter],
]);

export function registerCloudProvider(adapter: CloudProviderAdapter): void {
  registry.set(adapter.meta.id, adapter);
}

export function getCloudProvider(id?: string | null): CloudProviderAdapter {
  if (id && registry.has(id)) {
    return registry.get(id)!;
  }
  const normalized = normalizeBackendProvider(id);
  return registry.get(normalized) ?? noneCloudAdapter;
}

export function listCloudProviders(): GameBackendProviderMeta[] {
  return [...registry.values()].map(adapter => adapter.meta);
}
