/**
 * OpenDesign Tracking v2 attribution resolver for `/api/media/generate`.
 *
 * Cleanly separates all three media-generation entry buckets using canonical v2 fields:
 * 1. Direct UI / API / External MCP standalone generation -> `caller = user | external_client`, `work_type = none`
 * 2. SuperAgent standalone conversation media -> `caller = own_agent`, `work_type = none`, `studio = super_agent`
 * 3. In-project media asset generation -> `caller = user | own_agent | external_client`, `work_id = <id>`,
 *    `work_type = game | motion | prototype | ppt | website | design`
 */
import { normalizeStudio, normalizeWorkType } from '../../tracking/v2/contract.ts';
import type { V2Caller, V2Studio, V2WorkType } from '../../tracking/v2/enums.ts';

export interface MediaProjectAttribution {
  readonly workType: V2WorkType;
  readonly studio: V2Studio;
}

export interface MediaGenerateAttributionInput {
  readonly caller: V2Caller;
  readonly isPilotTurn: boolean;
  readonly projectId: string | null;
  readonly explicitStudio?: unknown;
  readonly explicitWorkType?: unknown;
  readonly resolvedProject?: MediaProjectAttribution | null;
}

export interface MediaGenerateAttributionResult {
  readonly studio: V2Studio;
  readonly workType: V2WorkType;
}

/**
 * Resolves the canonical OpenDesign v2 `studio` and `work_type` for a `/api/media/generate` job
 * without blindly defaulting cloud Agent turns to `game`.
 */
export function resolveMediaGenerateTrackingAttribution(
  input: MediaGenerateAttributionInput,
): MediaGenerateAttributionResult {
  const hasExplicitStudio =
    typeof input.explicitStudio === 'string' && input.explicitStudio.trim().length > 0;
  const hasExplicitWorkType =
    typeof input.explicitWorkType === 'string' && input.explicitWorkType.trim().length > 0;

  let workType: V2WorkType;
  if (hasExplicitWorkType) {
    workType = normalizeWorkType(input.explicitWorkType as string);
  } else if (input.projectId) {
    workType = input.resolvedProject?.workType ?? 'motion';
  } else {
    // Standalone generation (no bound project): always `none`, including Pilot SuperAgent turns.
    workType = 'none';
  }

  let studio: V2Studio;
  if (hasExplicitStudio) {
    studio = normalizeStudio(input.explicitStudio as string);
  } else if (input.projectId && input.resolvedProject) {
    studio = input.resolvedProject.studio;
  } else if (input.isPilotTurn || input.caller === 'own_agent') {
    studio =
      workType === 'game'
        ? 'game'
        : workType === 'motion'
          ? 'motion'
          : workType === 'prototype' || workType === 'ppt' || workType === 'website' || workType === 'design'
            ? 'design'
            : 'super_agent';
  } else if (input.projectId) {
    studio = 'motion';
  } else {
    studio = 'none';
  }

  return { studio, workType };
}
