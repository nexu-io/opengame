export type SignupGrantParameters = Partial<Record<'quality' | 'size', {
  defaultValue: string;
  allowedValues: string[];
}>>;

export type SignupGrantModel = {
  publicModelId: string;
  modelId?: string;
  requestKind: 'chat_completions' | 'image_generations';
  parameters?: SignupGrantParameters;
};

export type SignupGrantOffer = {
  enabled: boolean;
  defaultImageModelId: string | null;
  models: SignupGrantModel[];
};

export type SignupGrantUsage = SignupGrantOffer & {
  status: 'ineligible' | 'active' | 'exhausted' | 'expired';
  balanceUsd: string;
  expiresAt: string | null;
};

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function parseModel(value: unknown): SignupGrantModel | undefined {
  const row = record(value);
  if (!row || typeof row.publicModelId !== 'string' || !row.publicModelId
    || (row.requestKind !== 'chat_completions' && row.requestKind !== 'image_generations')) return;
  const parameters: SignupGrantParameters = {};
  const input = record(row.parameters);
  for (const key of ['quality', 'size'] as const) {
    const parameter = record(input?.[key]);
    if (!parameter) continue;
    const { defaultValue, allowedValues } = parameter;
    if (typeof defaultValue !== 'string' || !Array.isArray(allowedValues)
      || allowedValues.some(value => typeof value !== 'string') || !allowedValues.includes(defaultValue)) return;
    parameters[key] = { defaultValue, allowedValues };
  }
  return {
    publicModelId: row.publicModelId,
    ...(typeof row.modelId === 'string' && row.modelId ? { modelId: row.modelId } : {}),
    requestKind: row.requestKind,
    ...(Object.keys(parameters).length ? { parameters } : {}),
  };
}

export function parseSignupGrantOffer(value: unknown): SignupGrantOffer | undefined {
  const row = record(value);
  if (!row || typeof row.enabled !== 'boolean' || !Array.isArray(row.models)
    || (row.defaultImageModelId !== null && typeof row.defaultImageModelId !== 'string')) return;
  return {
    enabled: row.enabled,
    defaultImageModelId: typeof row.defaultImageModelId === 'string' ? row.defaultImageModelId : null,
    models: row.models.flatMap(value => {
      const model = parseModel(value);
      return model ? [model] : [];
    }),
  };
}

export function parseSignupGrantUsage(value: unknown): SignupGrantUsage | undefined {
  const offer = parseSignupGrantOffer(value);
  const row = record(value);
  if (!offer || !row) return;
  const { status, balanceUsd, expiresAt } = row;
  if ((status !== 'ineligible' && status !== 'active' && status !== 'exhausted' && status !== 'expired')
    || typeof balanceUsd !== 'string' || !/^\d+(?:\.\d+)?$/.test(balanceUsd)
    || (expiresAt !== null && (typeof expiresAt !== 'string' || !Number.isFinite(Date.parse(expiresAt))))) return;
  return { ...offer, status, balanceUsd, expiresAt: typeof expiresAt === 'string' ? expiresAt : null };
}

export function signupGrantImageModel(offer: SignupGrantOffer | undefined, modelId: string): SignupGrantModel | undefined {
  return offer?.enabled ? offer.models.find(model =>
    model.requestKind === 'image_generations' && (model.modelId === modelId || model.publicModelId === modelId)) : undefined;
}

export function defaultSignupGrantImageModel(offer: SignupGrantOffer | undefined): SignupGrantModel | undefined {
  if (!offer?.enabled) return;
  const images = offer.models.filter(model => model.requestKind === 'image_generations');
  return images.find(model => model.publicModelId === offer.defaultImageModelId || model.modelId === offer.defaultImageModelId) ?? images[0];
}

export function activeSignupGrant(usage: SignupGrantUsage | undefined): SignupGrantUsage | undefined {
  return usage?.enabled && usage.status === 'active' && Number(usage.balanceUsd) > 0 ? usage : undefined;
}
