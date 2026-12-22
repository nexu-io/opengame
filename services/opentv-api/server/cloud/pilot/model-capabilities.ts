/**
 * Pure, model-agnostic capability extraction and parameter adaptation helpers for
 * dynamic AMR `/v1/media/models?include_audio=true&expand=schema` catalog entries.
 *
 * Design invariant: NEVER hardcode model-specific resolution, aspect-ratio, or profile
 * allowlists. All constraints flow dynamically from live AMR catalog metadata, with a
 * pre-billing self-healing parser for AMR's `unpublished output profile` error text when
 * a catalog snapshot lags behind live provider changes.
 */

export interface CloudImageOutputProfile {
  aspect_ratio: string;
  resolution: string;
}

export interface CloudImageProfileSet {
  profiles: CloudImageOutputProfile[];
  default?: CloudImageOutputProfile;
}

export interface CloudModelCapabilities {
  resolutions?: string[];
  defaultResolution?: string;
  durations?: number[];
  defaultDuration?: number;
  aspectRatios?: string[];
  defaultAspectRatio?: string;
  sizes?: string[];
  defaultSize?: string;
  audio?: {
    values: string[];
    default?: string;
  };
  edits?: boolean;
  maxInputImages?: number;
  outputProfiles?: {
    generations?: CloudImageProfileSet;
    edits?: CloudImageProfileSet;
  };
}

export interface CatalogModelLookupEntry {
  id: string;
  modality: 'image' | 'video' | 'audio' | 'text';
  capabilities?: CloudModelCapabilities;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function extractStringList(raw: unknown): { values: string[]; default?: string } | undefined {
  if (Array.isArray(raw)) {
    const values = [...new Set(raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim()))];
    return values.length ? { values } : undefined;
  }
  if (isRecord(raw)) {
    const candidate = Array.isArray(raw.values) ? raw.values : Array.isArray(raw.enum) ? raw.enum : undefined;
    const values = candidate
      ? [...new Set(candidate.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map(v => v.trim()))]
      : [];
    const def = typeof raw.default === 'string' && raw.default.trim() ? raw.default.trim() : undefined;
    if (values.length || def) {
      return { values: values.length ? values : def ? [def] : [], ...(def ? { default: def } : {}) };
    }
  }
  return undefined;
}

function extractNumberList(raw: unknown): { values: number[]; default?: number } | undefined {
  const toNum = (v: unknown): number | null => {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    if (typeof v === 'string' && v.trim()) {
      const n = Number(v.trim());
      if (Number.isFinite(n) && n > 0) return n;
    }
    return null;
  };
  if (Array.isArray(raw)) {
    const values = [...new Set(raw.map(toNum).filter((n): n is number => n !== null))];
    return values.length ? { values } : undefined;
  }
  if (isRecord(raw)) {
    const candidate = Array.isArray(raw.values) ? raw.values : Array.isArray(raw.enum) ? raw.enum : undefined;
    const values = candidate
      ? [...new Set(candidate.map(toNum).filter((n): n is number => n !== null))]
      : [];
    const def = toNum(raw.default) ?? undefined;
    if (values.length || def !== undefined) {
      return { values: values.length ? values : def !== undefined ? [def] : [], ...(def !== undefined ? { default: def } : {}) };
    }
  }
  return undefined;
}

function parseProfileItem(raw: unknown): CloudImageOutputProfile | null {
  if (!isRecord(raw)) return null;
  const aspectRatio =
    typeof raw.aspect_ratio === 'string' && raw.aspect_ratio.trim()
      ? raw.aspect_ratio.trim()
      : typeof raw.aspectRatio === 'string' && raw.aspectRatio.trim()
        ? raw.aspectRatio.trim()
        : '';
  const resolution = typeof raw.resolution === 'string' && raw.resolution.trim() ? raw.resolution.trim() : '';
  if (!aspectRatio || !resolution) return null;
  return { aspect_ratio: aspectRatio, resolution };
}

function parseProfileSet(raw: unknown): CloudImageProfileSet | undefined {
  if (Array.isArray(raw)) {
    const profiles = raw.map(parseProfileItem).filter((p): p is CloudImageOutputProfile => p !== null);
    return profiles.length ? { profiles } : undefined;
  }
  if (!isRecord(raw)) return undefined;
  const rawList = Array.isArray(raw.profiles) ? raw.profiles : Array.isArray(raw.values) ? raw.values : [];
  const profiles = rawList.map(parseProfileItem).filter((p): p is CloudImageOutputProfile => p !== null);
  const def = parseProfileItem(raw.default) ?? undefined;
  if (!profiles.length && !def) return undefined;
  return {
    profiles: profiles.length ? profiles : def ? [def] : [],
    ...(def ? { default: def } : {}),
  };
}

/**
 * Extracts normalized dynamic model capabilities from a raw AMR `/v1/media/models` row.
 * Supports both AMR's `{ values, default }` object envelopes and plain array shapes.
 */
export function extractCloudModelCapabilities(row: Record<string, unknown>): CloudModelCapabilities {
  const caps = isRecord(row.capabilities) ? row.capabilities : {};
  const schemaProps = isRecord(row.input_schema) && isRecord(row.input_schema.properties)
    ? (row.input_schema.properties as Record<string, unknown>)
    : {};
  const params = isRecord(row.parameters) ? row.parameters : {};

  const resolutions =
    extractStringList(caps.resolutions)
    ?? extractStringList(schemaProps.resolution)
    ?? extractStringList(params.resolution);
  const durations =
    extractNumberList(caps.durations)
    ?? extractNumberList(schemaProps.duration)
    ?? extractNumberList(params.duration);
  const ratios =
    extractStringList(caps.ratios)
    ?? extractStringList(caps.aspect_ratios)
    ?? extractStringList(schemaProps.ratio)
    ?? extractStringList(params.ratio);
  const sizes =
    extractStringList(caps.sizes)
    ?? extractStringList(schemaProps.size)
    ?? extractStringList(params.size);

  const audio = (() => {
    if (caps.audio === false) return { values: [] as string[] };
    if (caps.audio === true) return { values: ['on', 'off'] };
    const fromCaps = extractStringList(caps.audio);
    if (fromCaps) return { values: fromCaps.values.map(v => v.toLowerCase()), ...(fromCaps.default ? { default: fromCaps.default.toLowerCase() } : {}) };
    if (isRecord(schemaProps.generate_audio)) {
      const schemaAudio = schemaProps.generate_audio;
      if (Array.isArray(schemaAudio.enum)) {
        const vals = schemaAudio.enum
          .map(v => (v === true || v === 'on' ? 'on' : v === false || v === 'off' ? 'off' : ''))
          .filter(Boolean);
        if (vals.length) return { values: [...new Set(vals)] };
      }
      if (schemaAudio.type === 'boolean') return { values: ['on', 'off'] };
    }
    return undefined;
  })();

  let outputProfiles: CloudModelCapabilities['outputProfiles'];
  if (isRecord(caps.profiles)) {
    const generations = parseProfileSet(caps.profiles.generations);
    const edits = parseProfileSet(caps.profiles.edits);
    if (generations || edits) {
      outputProfiles = {
        ...(generations ? { generations } : {}),
        ...(edits ? { edits } : {}),
      };
    }
  } else if (Array.isArray(caps.profiles)) {
    const flat = parseProfileSet(caps.profiles);
    if (flat) outputProfiles = { generations: flat };
  }

  // Derive top-level aspectRatios & resolutions summaries from outputProfiles when AMR publishes profiles only.
  const allProfiles = [
    ...(outputProfiles?.generations?.profiles ?? []),
    ...(outputProfiles?.edits?.profiles ?? []),
  ];
  const derivedRatios = allProfiles.length ? [...new Set(allProfiles.map(p => p.aspect_ratio))] : undefined;
  const derivedResolutions = allProfiles.length ? [...new Set(allProfiles.map(p => p.resolution))] : undefined;

  const finalRatios = ratios?.values.length ? ratios.values : derivedRatios;
  const finalDefaultRatio = ratios?.default ?? outputProfiles?.generations?.default?.aspect_ratio;
  const finalResolutions = resolutions?.values.length ? resolutions.values : derivedResolutions;
  const finalDefaultResolution = resolutions?.default ?? outputProfiles?.generations?.default?.resolution;

  const maxInputImages =
    typeof caps.max_input_images === 'number' && Number.isInteger(caps.max_input_images) && caps.max_input_images > 0
      ? caps.max_input_images
      : undefined;

  return {
    ...(finalResolutions?.length ? { resolutions: finalResolutions } : {}),
    ...(finalDefaultResolution ? { defaultResolution: finalDefaultResolution } : {}),
    ...(durations?.values.length ? { durations: durations.values } : {}),
    ...(durations?.default !== undefined ? { defaultDuration: durations.default } : {}),
    ...(finalRatios?.length ? { aspectRatios: finalRatios } : {}),
    ...(finalDefaultRatio ? { defaultAspectRatio: finalDefaultRatio } : {}),
    ...(sizes?.values.length ? { sizes: sizes.values } : {}),
    ...(sizes?.default ? { defaultSize: sizes.default } : {}),
    ...(audio ? { audio } : {}),
    ...(typeof caps.edits === 'boolean' ? { edits: caps.edits } : {}),
    ...(maxInputImages !== undefined ? { maxInputImages } : {}),
    ...(outputProfiles ? { outputProfiles } : {}),
  };
}

export function findCatalogModel<T extends CatalogModelLookupEntry>(
  catalog: readonly T[] | undefined,
  bareModel: string,
  modality?: 'image' | 'video' | 'audio' | 'text',
): T | undefined {
  if (!catalog?.length || !bareModel) return undefined;
  const needle = bareModel.trim().replace(/^opendesign:/i, '').toLowerCase();
  return catalog.find(entry => {
    if (modality && entry.modality !== modality) return false;
    return entry.id.trim().replace(/^opendesign:/i, '').toLowerCase() === needle;
  });
}

function parseAspectRatioNumber(ratio: string): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim());
  if (!m) return null;
  const w = Number(m[1]);
  const h = Number(m[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return w / h;
}

function parseResolutionRank(resolution: string): number {
  const trimmed = resolution.trim().toUpperCase();
  const kMatch = /^(\d+(?:\.\d+)?)K$/.exec(trimmed);
  if (kMatch) return Number(kMatch[1]) * 1000;
  const pMatch = /^(\d+)P$/.exec(trimmed);
  if (pMatch) return Number(pMatch[1]);
  return Number.MAX_SAFE_INTEGER;
}

function choosePreferredResolution(
  candidates: readonly CloudImageOutputProfile[],
  requestedResolution: string | undefined,
  defaultResolution?: string,
): CloudImageOutputProfile {
  if (requestedResolution) {
    const exact = candidates.find(p => p.resolution.toUpperCase() === requestedResolution.trim().toUpperCase());
    if (exact) return exact;
  }
  if (defaultResolution) {
    const def = candidates.find(p => p.resolution.toUpperCase() === defaultResolution.trim().toUpperCase());
    if (def) return def;
  }
  // Prefer the closest resolution rank to requested (defaulting toward 1K / lowest economical published tier).
  const targetRank = requestedResolution ? parseResolutionRank(requestedResolution) : 1000;
  return [...candidates].sort((a, b) => {
    const da = Math.abs(parseResolutionRank(a.resolution) - targetRank);
    const db = Math.abs(parseResolutionRank(b.resolution) - targetRank);
    if (da !== db) return da - db;
    return parseResolutionRank(a.resolution) - parseResolutionRank(b.resolution);
  })[0];
}

/**
 * Deterministically picks the best published `{ aspect_ratio, resolution }` image profile:
 *   1. Exact `(aspect_ratio, resolution)` match
 *   2. Exact `aspect_ratio` match with closest/preferred published resolution
 *   3. Closest geometric aspect ratio (strongly preferring same portrait/landscape/square orientation)
 *      with closest/preferred published resolution
 */
export function pickBestImageOutputProfile(
  requestedAspectRatio: string,
  requestedResolution: string | undefined,
  profiles: readonly CloudImageOutputProfile[],
  defaultProfile?: CloudImageOutputProfile,
): CloudImageOutputProfile | undefined {
  if (!profiles.length) return undefined;
  const normRatio = requestedAspectRatio.trim();
  const normRes = requestedResolution?.trim();

  if (normRes) {
    const exact = profiles.find(
      p => p.aspect_ratio === normRatio && p.resolution.toUpperCase() === normRes.toUpperCase(),
    );
    if (exact) return exact;
  }

  const sameRatio = profiles.filter(p => p.aspect_ratio === normRatio);
  if (sameRatio.length) {
    return choosePreferredResolution(sameRatio, normRes, defaultProfile?.resolution);
  }

  const reqNum = parseAspectRatioNumber(normRatio);
  if (reqNum !== null) {
    const reqOrient = reqNum > 1.02 ? 1 : reqNum < 0.98 ? -1 : 0;
    const byRatio = new Map<string, CloudImageOutputProfile[]>();
    for (const p of profiles) {
      const bucket = byRatio.get(p.aspect_ratio) ?? [];
      bucket.push(p);
      byRatio.set(p.aspect_ratio, bucket);
    }
    const rankedRatios = [...byRatio.entries()]
      .map(([ratio, list]) => {
        const num = parseAspectRatioNumber(ratio);
        if (num === null) return { ratio, list, orientPenalty: 2, dist: 1e9 };
        const orient = num > 1.02 ? 1 : num < 0.98 ? -1 : 0;
        const orientPenalty = orient === reqOrient ? 0 : orient === 0 ? 1 : 2;
        const dist = Math.abs(Math.log(num / reqNum));
        return { ratio, list, orientPenalty, dist };
      })
      .sort((a, b) => a.orientPenalty - b.orientPenalty || a.dist - b.dist);
    if (rankedRatios.length) {
      return choosePreferredResolution(rankedRatios[0].list, normRes, defaultProfile?.resolution);
    }
  }

  return defaultProfile ?? profiles[0];
}

/**
 * Resolves the `{ aspect_ratio, resolution }` output object for an OpenTV cloud image node
 * using live AMR catalog profiles when available, falling back to requested/default values offline.
 */
export function resolveCloudImageOutput(
  requestedAspectRatio: string | undefined,
  requestedResolution: string | undefined,
  capabilities: CloudModelCapabilities | undefined,
  hasInputImage: boolean,
): CloudImageOutputProfile {
  const aspectRatio = requestedAspectRatio?.trim() || '9:16';
  const explicitRes = requestedResolution?.trim() || undefined;
  const profileSet = hasInputImage
    ? (capabilities?.outputProfiles?.edits ?? capabilities?.outputProfiles?.generations)
    : (capabilities?.outputProfiles?.generations ?? capabilities?.outputProfiles?.edits);

  if (profileSet?.profiles.length) {
    const picked = pickBestImageOutputProfile(aspectRatio, explicitRes, profileSet.profiles, profileSet.default);
    if (picked) return picked;
  }

  // Fallback when catalog published flat resolution list without full profile tuples.
  if (capabilities?.resolutions?.length) {
    const matchedRes = explicitRes
      ? capabilities.resolutions.find(r => r.toUpperCase() === explicitRes.toUpperCase())
      : undefined;
    const resolution = matchedRes ?? capabilities.defaultResolution ?? capabilities.resolutions[0];
    return { aspect_ratio: aspectRatio, resolution };
  }

  return { aspect_ratio: aspectRatio, resolution: explicitRes ?? '1K' };
}

const AMR_PROFILE_TUPLE_RE = /\{\s*aspect_ratio\s*:\s*"([^"]+)"\s*,\s*resolution\s*:\s*"([^"]+)"\s*\}/gi;

/**
 * Parses published `{ aspect_ratio, resolution }` profiles from AMR's synchronous 400
 * `unpublished output profile (...); supported { aspect_ratio, resolution } profiles: ...` error.
 */
export function parseAmrUnsupportedProfileError(errorMessage: string): CloudImageOutputProfile[] {
  if (!/unpublished\s+output\s+profile/i.test(errorMessage)) return [];
  const supportedIdx = errorMessage.toLowerCase().indexOf('supported');
  const slice = supportedIdx >= 0 ? errorMessage.slice(supportedIdx) : errorMessage;
  const profiles: CloudImageOutputProfile[] = [];
  const seen = new Set<string>();
  AMR_PROFILE_TUPLE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = AMR_PROFILE_TUPLE_RE.exec(slice)) !== null) {
    const aspect_ratio = match[1].trim();
    const resolution = match[2].trim();
    const key = `${aspect_ratio}|${resolution}`;
    if (aspect_ratio && resolution && !seen.has(key)) {
      seen.add(key);
      profiles.push({ aspect_ratio, resolution });
    }
  }
  return profiles;
}

/**
 * Defense-in-depth Layer 2: adapts an image request JSON body using AMR's synchronous 400
 * `unpublished output profile` error text so dynamic model profile changes never fail a run.
 * Returns `null` if the error is not a profile error or no better published profile exists.
 */
export function adaptImageBodyFromAmrProfileError(bodyStr: string, errorMessage: string): string | null {
  const supported = parseAmrUnsupportedProfileError(errorMessage);
  if (!supported.length) return null;
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(bodyStr);
    if (!isRecord(raw)) return null;
    parsed = raw;
  } catch {
    return null;
  }
  const currentOutput = isRecord(parsed.output) ? parsed.output : {};
  const reqRatio = typeof currentOutput.aspect_ratio === 'string' && currentOutput.aspect_ratio.trim()
    ? currentOutput.aspect_ratio.trim()
    : '9:16';
  const reqRes = typeof currentOutput.resolution === 'string' && currentOutput.resolution.trim()
    ? currentOutput.resolution.trim()
    : undefined;
  const picked = pickBestImageOutputProfile(reqRatio, reqRes, supported);
  if (!picked) return null;
  if (picked.aspect_ratio === currentOutput.aspect_ratio && picked.resolution === currentOutput.resolution) {
    return null;
  }
  return JSON.stringify({
    ...parsed,
    output: { aspect_ratio: picked.aspect_ratio, resolution: picked.resolution },
  });
}

/**
 * Dynamically resolves a video resolution against live AMR catalog capabilities (if published).
 */
export function resolveCloudVideoResolution(
  requestedResolution: string | undefined,
  capabilities: CloudModelCapabilities | undefined,
  fallbackWhenOmitted?: string,
): string | undefined {
  const trimmed = requestedResolution?.trim() || undefined;
  const published = capabilities?.resolutions;
  if (!published?.length) {
    return trimmed ?? fallbackWhenOmitted;
  }
  if (trimmed) {
    const exact = published.find(r => r.toLowerCase() === trimmed.toLowerCase());
    if (exact) return exact;
    const reqRank = parseResolutionRank(trimmed);
    return [...published].sort(
      (a, b) => Math.abs(parseResolutionRank(a) - reqRank) - Math.abs(parseResolutionRank(b) - reqRank),
    )[0];
  }
  if (capabilities?.defaultResolution) {
    const def = published.find(r => r.toLowerCase() === capabilities.defaultResolution!.toLowerCase());
    if (def) return def;
  }
  if (fallbackWhenOmitted) {
    const exactFallback = published.find(r => r.toLowerCase() === fallbackWhenOmitted.toLowerCase());
    if (exactFallback) return exactFallback;
  }
  return published[0];
}

/**
 * Dynamically resolves a video duration against live AMR catalog durations (if published).
 */
export function resolveCloudVideoDuration(
  requestedDuration: number | undefined,
  capabilities: CloudModelCapabilities | undefined,
): number | undefined {
  if (requestedDuration === undefined) return capabilities?.defaultDuration;
  const published = capabilities?.durations;
  if (!published?.length) return requestedDuration;
  if (published.includes(requestedDuration)) return requestedDuration;
  return [...published].sort((a, b) => Math.abs(a - requestedDuration) - Math.abs(b - requestedDuration))[0];
}

/**
 * Dynamically resolves `generate_audio` against live AMR catalog `capabilities.audio`.
 * Returns `undefined` when catalog indicates the parameter/value is unsupported.
 */
export function resolveCloudVideoAudioParam(
  requestedGenerateAudio: boolean | undefined,
  capabilities: CloudModelCapabilities | undefined,
): { handled: boolean; value: boolean | undefined } {
  const audioCap = capabilities?.audio;
  if (!audioCap) return { handled: false, value: requestedGenerateAudio };
  if (audioCap.values.length === 0) return { handled: true, value: undefined };
  if (requestedGenerateAudio === undefined) return { handled: true, value: undefined };
  const token = requestedGenerateAudio ? 'on' : 'off';
  if (!audioCap.values.includes(token)) return { handled: true, value: undefined };
  return { handled: true, value: requestedGenerateAudio };
}
