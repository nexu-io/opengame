/**
 * Translates settled Cloud Pilot built-in media tool calls (`generate_media`) into strict
 * OpenDesign Tracking v2 `generation_finished` events.
 *
 * Pilot's built-in `generate_media` tool calls AMR `/api/v1/media` directly (bypassing OpenGame's
 * `/api/media/generate` job queue), so observing its settled result here closes the cloud SuperAgent
 * media tracking gap without double-counting OpenGame MCP media tools.
 */
import { createHash } from 'node:crypto';
import {
  designScenarioToV2WorkType,
  type CloudBridgeGenerationFinishedEvent,
} from '../../../shared/cloud-tracking-bridge.ts';
import { sanitizeV2EntityId, sanitizeV2ShortText } from '../../../tracking/v2/contract.ts';
import type {
  V2FailureCategory,
  V2GenerationFailureCode,
  V2GenerationFailureStage,
  V2Modality,
  V2Outcome,
  V2Studio,
  V2WorkType,
} from '../../../tracking/v2/enums.ts';

export interface PilotMediaBoundProject {
  readonly projectId: string;
  readonly studio: 'game' | 'motion' | 'design';
  readonly scenario?: string | null;
  readonly access?: 'rw' | 'ro';
}

export interface PilotMediaArtifactRef {
  readonly kind: string;
  readonly projectId?: string;
  readonly scenario?: string;
}

export interface PilotMediaGenerationInput {
  readonly callId: string;
  readonly tool: string;
  readonly args?: Record<string, unknown>;
  readonly output?: unknown;
  readonly ok: boolean;
  readonly summary?: string;
  readonly durationMs: number;
  readonly chatId: string;
  readonly turnId?: string;
  readonly traceId?: string;
  readonly boundProjects: readonly PilotMediaBoundProject[];
  readonly activeArtifacts: readonly PilotMediaArtifactRef[];
  readonly touchedGameIds?: ReadonlySet<string>;
  readonly touchedMotionIds?: ReadonlySet<string>;
  readonly touchedDesignIds?: ReadonlySet<string>;
}

const MOUNTED_PROJECT_PATH_RE = /^(?:\/?workspace\/)?projects\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,199})(?:\/|$)/i;
const STANDALONE_EXPORT_PATH_RE = /^(?:\/?workspace\/)?exports(?:\/|$)/i;
const AMR_MEDIA_ERROR_RE = /\[media_error:([a-z0-9_]+)\]/i;

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|avif|bmp|svg)$/i;
const AUDIO_EXT_RE = /\.(?:mp3|wav|ogg|m4a|flac|aac|opus)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|mkv)$/i;
const MODEL_3D_EXT_RE = /\.(?:glb|gltf|obj|fbx|usdz)$/i;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(obj: Record<string, unknown> | null, key: string): string | undefined {
  if (!obj) return undefined;
  const val = obj[key];
  return typeof val === 'string' && val.trim() ? val.trim() : undefined;
}

function resolveModalityAndCapability(
  args: Record<string, unknown> | null,
  outputObj: Record<string, unknown> | null,
  rawErrorText: string,
): { modality: V2Modality; capabilityId?: string } | null {
  const rawKind = (
    readString(outputObj, 'kind') ??
    readString(args, 'kind') ??
    readString(outputObj, 'modality') ??
    readString(args, 'modality') ??
    ''
  ).toLowerCase();

  if (rawKind === 'image') return { modality: 'image' };
  if (rawKind === 'video') return { modality: 'video' };
  if (rawKind === '3d') return { modality: '3d' };
  if (rawKind === 'audio') return { modality: 'audio' };
  if (rawKind === 'audio_speech' || rawKind === 'audio_music' || rawKind === 'audio_sound_effects') {
    return { modality: 'audio', capabilityId: rawKind };
  }

  const mime = (readString(outputObj, 'mimeType') ?? readString(outputObj, 'mime_type') ?? '').toLowerCase();
  if (mime.startsWith('image/')) return { modality: 'image' };
  if (mime.startsWith('audio/')) return { modality: 'audio' };
  if (mime.startsWith('video/')) return { modality: 'video' };
  if (mime.startsWith('model/')) return { modality: '3d' };

  const rawPath =
    readString(outputObj, 'path') ??
    readString(args, 'path') ??
    readString(args, 'filename') ??
    readString(args, 'outputPath') ??
    '';
  if (IMAGE_EXT_RE.test(rawPath)) return { modality: 'image' };
  if (AUDIO_EXT_RE.test(rawPath)) return { modality: 'audio' };
  if (VIDEO_EXT_RE.test(rawPath)) return { modality: 'video' };
  if (MODEL_3D_EXT_RE.test(rawPath)) return { modality: '3d' };

  const format = (readString(outputObj, 'format') ?? '').toLowerCase();
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'].includes(format)) return { modality: 'image' };
  if (['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'opus'].includes(format)) return { modality: 'audio' };
  if (['mp4', 'webm', 'mov'].includes(format)) return { modality: 'video' };
  if (['glb', 'gltf'].includes(format)) return { modality: '3d' };

  // Last-resort clue from AMR validation messages (e.g., "audio_speech requires a non-empty voice").
  const lowerErr = rawErrorText.toLowerCase();
  if (lowerErr.includes('audio_speech')) return { modality: 'audio', capabilityId: 'audio_speech' };
  if (lowerErr.includes('audio_music')) return { modality: 'audio', capabilityId: 'audio_music' };
  if (lowerErr.includes('audio_sound_effects')) return { modality: 'audio', capabilityId: 'audio_sound_effects' };
  return null;
}

function splitPilotModelIdentity(rawModel: string | undefined): {
  modelProvider: string;
  modelId: string;
} {
  const safe = rawModel ? sanitizeV2ShortText(rawModel, 128) : undefined;
  if (!safe) {
    return { modelProvider: 'amr_media', modelId: 'unknown' };
  }
  const slashIdx = safe.indexOf('/');
  if (slashIdx > 0 && slashIdx < safe.length - 1) {
    const provider = sanitizeV2ShortText(safe.slice(0, slashIdx).toLowerCase(), 64) ?? 'amr_media';
    return { modelProvider: provider, modelId: safe };
  }
  return { modelProvider: 'amr_media', modelId: safe };
}

function classifyPilotMediaFailure(
  outputObj: Record<string, unknown> | null,
  rawErrorText: string,
): {
  outcome: V2Outcome;
  failureStage?: V2GenerationFailureStage;
  failureCode?: V2GenerationFailureCode;
  failureCategory?: V2FailureCategory;
} {
  const lower = rawErrorText.toLowerCase();
  const explicitCategory = (
    readString(outputObj, 'category') ??
    AMR_MEDIA_ERROR_RE.exec(rawErrorText)?.[1] ??
    ''
  ).toLowerCase();
  const explicitCode = (readString(outputObj, 'code') ?? '').toLowerCase();

  if (
    explicitCategory === 'aborted' ||
    explicitCategory === 'cancelled' ||
    explicitCode === 'aborted' ||
    explicitCode === 'cancelled'
  ) {
    return { outcome: 'cancelled' };
  }

  // Storage / sandbox filesystem save failures (e.g., EACCES / EXDEV / cross-mount rename).
  if (
    lower.includes('eacces') ||
    lower.includes('exdev') ||
    lower.includes('failed to create assets directory') ||
    lower.includes('cross-mount') ||
    lower.includes('storage_failed') ||
    explicitCode.includes('storage') ||
    explicitCode.includes('write_failed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'save',
      failureCode: 'storage_failed',
      failureCategory: 'infra',
    };
  }

  if (explicitCategory === 'insufficient_quota' || lower.includes('insufficient_quota') || lower.includes('insufficient balance')) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'insufficient_balance',
      failureCategory: 'user',
    };
  }

  if (explicitCategory === 'permission_denied' || lower.includes('permission_denied') || lower.includes('entitlement')) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'entitlement_required',
      failureCategory: 'user',
    };
  }

  if (
    explicitCategory === 'content_policy_violation' ||
    lower.includes('content_policy') ||
    lower.includes('safety policy')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'policy_blocked',
      failureCategory: 'policy',
    };
  }

  if (
    explicitCategory === 'invalid_parameters' ||
    lower.includes('invalid_parameters') ||
    lower.includes('parameter validation failed')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'validation',
      failureCode: 'invalid_input',
      failureCategory: 'product',
    };
  }

  if (
    lower.includes('rate_limit') ||
    lower.includes('tier_limit') ||
    lower.includes('too many requests') ||
    lower.includes('429')
  ) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'rate_limited',
      failureCategory: 'user',
    };
  }

  if (explicitCategory === 'timeout' || lower.includes('timed out') || lower.includes('timeout')) {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_timeout',
      failureCategory: 'upstream',
    };
  }

  if (lower.includes('download') && (lower.includes('failed') || lower.includes('rejected'))) {
    return {
      outcome: 'failure',
      failureStage: 'download',
      failureCode: 'download_failed',
      failureCategory: 'upstream',
    };
  }

  if (explicitCategory === 'model_unavailable' || explicitCategory === 'media_api_disabled') {
    return {
      outcome: 'failure',
      failureStage: 'upstream',
      failureCode: 'upstream_error',
      failureCategory: 'upstream',
    };
  }

  return {
    outcome: 'failure',
    failureStage: 'upstream',
    failureCode: 'unknown_error',
    failureCategory: 'upstream',
  };
}

function projectToWorkContext(project: PilotMediaBoundProject): {
  workId: string;
  workType: V2WorkType;
  studio: V2Studio;
} {
  if (project.studio === 'game') {
    return { workId: project.projectId, workType: 'game', studio: 'game' };
  }
  if (project.studio === 'motion') {
    return { workId: project.projectId, workType: 'motion', studio: 'motion' };
  }
  return {
    workId: project.projectId,
    workType: designScenarioToV2WorkType(project.scenario),
    studio: 'design',
  };
}

function artifactToWorkContext(artifact: PilotMediaArtifactRef): {
  workId: string;
  workType: V2WorkType;
  studio: V2Studio;
} | null {
  if (!artifact.projectId) return null;
  if (artifact.kind === 'game-project') {
    return { workId: artifact.projectId, workType: 'game', studio: 'game' };
  }
  if (artifact.kind === 'motion-project') {
    return { workId: artifact.projectId, workType: 'motion', studio: 'motion' };
  }
  if (artifact.kind === 'design-project') {
    return {
      workId: artifact.projectId,
      workType: designScenarioToV2WorkType(artifact.scenario),
      studio: 'design',
    };
  }
  return null;
}

function resolvePilotMediaWorkContext(
  args: Record<string, unknown> | null,
  outputObj: Record<string, unknown> | null,
  input: Pick<
    PilotMediaGenerationInput,
    'boundProjects' | 'activeArtifacts' | 'touchedGameIds' | 'touchedMotionIds' | 'touchedDesignIds'
  >,
): { workId?: string; workType: V2WorkType; studio: V2Studio } {
  const standalone = { workType: 'none' as const, studio: 'super_agent' as const };
  const findByProjectId = (projectId: string) => {
    const bound = input.boundProjects.find(project => project.projectId === projectId);
    if (bound) return projectToWorkContext(bound);
    const artifact = [...input.activeArtifacts]
      .reverse()
      .find(item => item.projectId === projectId && artifactToWorkContext(item) !== null);
    return artifact ? artifactToWorkContext(artifact) : null;
  };

  // 1. Explicit target path tells us unambiguously whether the output belongs to a mounted project or standalone export.
  const rawPath = (
    readString(outputObj, 'path') ??
    readString(args, 'path') ??
    readString(args, 'outputPath') ??
    ''
  )
    .replace(/\\/g, '/')
    .replace(/^\.\//, '');
  if (rawPath) {
    if (STANDALONE_EXPORT_PATH_RE.test(rawPath)) {
      return standalone;
    }
    const mountedMatch = MOUNTED_PROJECT_PATH_RE.exec(rawPath);
    if (mountedMatch?.[1]) {
      const matched = findByProjectId(mountedMatch[1]);
      if (matched) return matched;
    }
  }

  // 2. Explicit projectId / gameId in tool arguments.
  const explicitProjectId = readString(args, 'projectId') ?? readString(args, 'gameId');
  if (explicitProjectId) {
    const matched = findByProjectId(explicitProjectId);
    if (matched) return matched;
  }

  // 3. Relative project asset path (e.g. `assets/hero.png`) or early error without path:
  //    attribute to the active writable project in this conversation if one exists; otherwise standalone (`work_type='none'`).
  const touchedCandidateIds = [
    ...[...(input.touchedGameIds ?? [])].reverse(),
    ...[...(input.touchedMotionIds ?? [])].reverse(),
    ...[...(input.touchedDesignIds ?? [])].reverse(),
  ];
  for (const id of touchedCandidateIds) {
    const matched = findByProjectId(id);
    if (matched) return matched;
  }

  const writableBound = input.boundProjects.filter(project => project.access !== 'ro');
  if (writableBound.length > 0) {
    return projectToWorkContext(writableBound[writableBound.length - 1]!);
  }

  for (let i = input.activeArtifacts.length - 1; i >= 0; i -= 1) {
    const ctx = artifactToWorkContext(input.activeArtifacts[i]!);
    if (ctx) return ctx;
  }

  return standalone;
}

function buildDeterministicPilotGenerationId(callId: string): string {
  const candidate = sanitizeV2EntityId(`pilot:${callId}`);
  if (candidate) return candidate;
  const hash = createHash('sha256').update(callId).digest('hex').slice(0, 32);
  return `pilot:${hash}`;
}

/**
 * Extracts a strict OpenDesign Tracking v2 `generation_finished` payload from a settled Pilot
 * `generate_media` tool result. Returns `null` for non-media tools or calls whose modality
 * cannot be determined reliably.
 */
export function extractPilotMediaGenerationEvent(
  input: PilotMediaGenerationInput,
): CloudBridgeGenerationFinishedEvent | null {
  if (input.tool !== 'generate_media') return null;
  if (!input.callId || !input.callId.trim()) return null;

  const args = asRecord(input.args);
  const outputObj = asRecord(input.output);
  const rawErrorText =
    typeof input.output === 'string'
      ? input.output
      : readString(outputObj, 'error') ?? readString(outputObj, 'message') ?? input.summary ?? '';

  const resolvedModality = resolveModalityAndCapability(args, outputObj, rawErrorText);
  if (!resolvedModality) return null;

  const { modelProvider, modelId } = splitPilotModelIdentity(
    readString(outputObj, 'model') ?? readString(args, 'model'),
  );
  const workCtx = resolvePilotMediaWorkContext(args, outputObj, input);
  const safeWorkId = workCtx.workId ? sanitizeV2EntityId(workCtx.workId) : undefined;
  const safeChatId = sanitizeV2EntityId(input.chatId);
  const safeTurnId = input.turnId ? sanitizeV2EntityId(input.turnId) : undefined;
  const generationId = buildDeterministicPilotGenerationId(input.callId.trim());
  const durationMs = Number.isFinite(input.durationMs)
    ? Math.min(86_400_000, Math.max(0, Math.round(input.durationMs)))
    : 0;

  const outcomeInfo = input.ok
    ? { outcome: 'success' as const }
    : classifyPilotMediaFailure(outputObj, rawErrorText);

  return {
    generationId,
    attemptNo: 1,
    modality: resolvedModality.modality,
    modelId,
    modelProvider,
    ...(resolvedModality.capabilityId ? { capabilityId: resolvedModality.capabilityId } : {}),
    billingRoute: 'platform',
    caller: 'own_agent',
    outcome: outcomeInfo.outcome,
    ...(outcomeInfo.failureStage ? { failureStage: outcomeInfo.failureStage } : {}),
    ...(outcomeInfo.failureCode ? { failureCode: outcomeInfo.failureCode } : {}),
    ...(outcomeInfo.failureCategory ? { failureCategory: outcomeInfo.failureCategory } : {}),
    durationMs,
    ...(safeWorkId ? { workId: safeWorkId } : {}),
    workType: safeWorkId ? workCtx.workType : 'none',
    studio: workCtx.studio,
    surface: 'cloud_web',
    ...(safeChatId ? { chatId: safeChatId } : {}),
    ...(safeTurnId ? { turnId: safeTurnId } : {}),
    traceId: input.traceId ?? safeTurnId ?? generationId,
  };
}
