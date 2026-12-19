import type { PilotGenerationEvent } from '../../gateway/cloud/pilot/generation-observations.ts';
import type { CloudTrackingBridgeActor } from '../../shared/cloud-tracking-bridge.ts';
import type { CloudTrackingHandle } from '../cloud-tracking.ts';

export function createPilotGenerationTracker(cloudTracking: CloudTrackingHandle) {
  return function trackPilotGeneration(actor: CloudTrackingBridgeActor, event: PilotGenerationEvent, monitorOnly = false) {
    cloudTracking.trackGenerationFinished(
      {
        accountId: actor.accountId,
        workspaceId: actor.externalWorkspaceId,
        workspaceType: actor.workspaceType,
        email: actor.email ?? null,
        studio: event.studio,
        workType: event.workType,
        surface: event.surface ?? (event.caller === 'external_client' ? 'external_mcp' : 'cloud_web'),
        traceId: event.traceId ?? actor.traceId ?? event.turnId ?? event.generationId,
      },
      {
        generation_id: event.generationId,
        attempt_no: event.attemptNo,
        modality: event.modality,
        model_id: event.modelId,
        model_provider: event.modelProvider,
        ...(event.capabilityId ? { capability_id: event.capabilityId } : {}),
        billing_route: event.billingRoute,
        caller: event.caller,
        ...(event.clientApp ? { client_app: event.clientApp } : {}),
        outcome: event.outcome,
        ...(event.failureStage ? { failure_stage: event.failureStage } : {}),
        ...(event.failureCode ? { failure_code: event.failureCode } : {}),
        ...(event.failureCategory ? { failure_category: event.failureCategory } : {}),
        ...(event.upstreamErrorCode ? { upstream_error_code: event.upstreamErrorCode } : {}),
        duration_ms: event.durationMs,
        ...(event.queueMs !== undefined ? { queue_ms: event.queueMs } : {}),
        ...(event.workId ? { work_id: event.workId } : {}),
        ...(event.chatId ? { chat_id: event.chatId } : {}),
        ...(event.turnId ? { turn_id: event.turnId } : {}),
      },
      {
        ...(event.occurredAt ? { occurredAt: event.occurredAt } : {}),
        monitorOnly,
        generationGap: event.generationGap,
        generationObservations: event.generationObservations,
      },
    );
  };
}
