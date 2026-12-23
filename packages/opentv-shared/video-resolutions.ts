function height(tier: string) {
  return tier.endsWith('k') ? parseFloat(tier) * 540 : parseInt(tier, 10);
}

// AMR can send either an array or a capability with values and an explicit default.
// Keep the preferred entry first for both the dock and the generation planner.
export function cloudVideoResolutions(model: string, capability?: unknown, defaultResolution?: unknown): string[] {
  const config = capability as { values?: unknown; default?: unknown } | undefined;
  const raw = Array.isArray(capability) ? capability : config?.values;
  const declared = defaultResolution ?? config?.default;
  const preferred = typeof declared === 'string' ? declared.trim().toLowerCase() : '';
  const bare = model.replace(/^opendesign:/, '');
  const seedance26 = /(?:^|-)seedance-2[.-]6(?:-|$)/i.test(bare);
  const tiers = new Set<string>();
  if (Array.isArray(raw)) {
    for (const value of raw) {
      const tier = typeof value === 'string' ? value.trim().toLowerCase() : '';
      if (!/^(?:[1-9]\d{1,4}p|[1-9]\d?(?:\.\d+)?k)$/.test(tier)) continue;
      if (seedance26 && tier === '480p') continue;
      if (bare === 'kling-4.5-preview' && tier !== '480p' && tier !== '1080p') continue;
      tiers.add(bare === 'minimax-h3' && tier === '720p' ? '768p' : tier);
    }
  }
  if (seedance26 && !tiers.size) {
    tiers.add('720p');
    tiers.add('1080p');
  }
  if (bare === 'kling-4.5-preview' && !tiers.size) {
    tiers.add('480p');
    tiers.add('1080p');
  }
  const first = tiers.has(preferred) ? preferred : bare === 'minimax-h3' ? '768p' : '720p';
  return [...tiers].sort((a, b) => {
    if (a === first || b === first) return a === first ? -1 : 1;
    // At equal nominal heights, prefer the p tier (1080p before 2K).
    return height(a) - height(b) || Number(a.endsWith('k')) - Number(b.endsWith('k'));
  });
}

export function defaultVideoResolution(model: string, requested?: string, tiers = cloudVideoResolutions(model)) {
  const resolution = requested?.trim().toLowerCase() || tiers[0] || '720p';
  return model.replace(/^opendesign:/, '') === 'minimax-h3' && resolution === '720p' ? '768p' : resolution;
}
