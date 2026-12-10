import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { extractPilotMediaGenerationEvent } from '../../gateway/cloud/pilot/media-tracking.ts';
import {
  designScenarioToV2WorkType,
  type CloudBridgeGenerationFinishedEvent,
} from '../../shared/cloud-tracking-bridge.ts';
import { createCloudTracking } from '../../src/cloud-tracking.ts';
import { resolveMediaGenerateTrackingAttribution } from '../../src/services/media-tracking-attribution.ts';
import { WorkUsableMilestoneService } from '../../src/services/work-usable-milestones.ts';
import { deterministicV2EventId, validateV2Event } from '../../tracking/v2/contract.ts';

function createPosthogCapture() {
  const events: Array<{ event: string; uuid?: string; distinct_id?: string; properties: Record<string, unknown> }> = [];
  const fetchFn: typeof fetch = async (_url, init) => {
    const parsed = JSON.parse(String(init?.body ?? '{}')) as {
      batch?: Array<{ event: string; uuid?: string; distinct_id?: string; properties: Record<string, unknown> }>;
    };
    if (Array.isArray(parsed.batch)) {
      events.push(...parsed.batch);
    }
    return new Response(JSON.stringify({ status: 1 }), { status: 200 });
  };
  return { events, fetchFn };
}

describe('OpenDesign Tracking v2 — Design work types & milestone dedup', () => {
  it('maps every Design Studio scenario to its canonical v2 work_type', () => {
    assert.equal(designScenarioToV2WorkType('deck'), 'ppt');
    assert.equal(designScenarioToV2WorkType('slides'), 'ppt');
    assert.equal(designScenarioToV2WorkType('ppt'), 'ppt');
    assert.equal(designScenarioToV2WorkType('web-clone'), 'website');
    assert.equal(designScenarioToV2WorkType('website'), 'website');
    assert.equal(designScenarioToV2WorkType('prototype'), 'prototype');
    assert.equal(designScenarioToV2WorkType('mobile-app'), 'prototype');
    assert.equal(designScenarioToV2WorkType('live-artifact'), 'prototype');
    assert.equal(designScenarioToV2WorkType('webgl'), 'prototype');
    assert.equal(designScenarioToV2WorkType('document'), 'design');
    assert.equal(designScenarioToV2WorkType('poster'), 'design');
    assert.equal(designScenarioToV2WorkType(undefined), 'design');
  });

  it('deduplicates work_usable_reached per design revision across verify() and delivery', async () => {
    const milestones = new WorkUsableMilestoneService(null);
    await milestones.recordWorkCreated({
      workId: 'design-work-1',
      workType: 'ppt',
      studio: 'design',
      createMode: 'brief',
    });

    const first = await milestones.recordUsableReached({
      workId: 'design-work-1',
      workType: 'ppt',
      dedupKey: 'design:rev-abc',
      verification: 'preview_verified',
      hasManualEdit: false,
      chatId: 'chat-1',
      turnId: 'turn-1',
    });
    const duplicate = await milestones.recordUsableReached({
      workId: 'design-work-1',
      workType: 'ppt',
      dedupKey: 'design:rev-abc',
      verification: 'preview_verified',
      hasManualEdit: false,
      chatId: 'chat-1',
      turnId: 'turn-1',
    });
    const nextRevision = await milestones.recordUsableReached({
      workId: 'design-work-1',
      workType: 'ppt',
      dedupKey: 'design:rev-def',
      verification: 'preview_verified',
      hasManualEdit: false,
      chatId: 'chat-1',
      turnId: 'turn-2',
    });

    assert.equal(first.inserted, true);
    assert.equal(first.usableSeq, 1);
    assert.equal(duplicate.inserted, false);
    assert.equal(duplicate.usableSeq, 1);
    assert.equal(nextRevision.inserted, true);
    assert.equal(nextRevision.usableSeq, 2);
  });
});

describe('OpenDesign Tracking v2 — 3-bucket media generation attribution', () => {
  it('separates /api/media/generate across UI/API standalone, Pilot standalone, and in-project media', () => {
    // Bucket 1: Direct UI / API standalone image generation (no projectId)
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'user',
        isPilotTurn: false,
        projectId: null,
      }),
      { studio: 'none', workType: 'none' },
    );

    // Bucket 1: External MCP standalone image generation (no projectId)
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'external_client',
        isPilotTurn: false,
        projectId: null,
      }),
      { studio: 'none', workType: 'none' },
    );

    // Bucket 1: Direct UI Motion project asset generation
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'user',
        isPilotTurn: false,
        projectId: 'motion-proj-1',
      }),
      { studio: 'motion', workType: 'motion' },
    );

    // Bucket 2: Cloud SuperAgent (Pilot) standalone image/audio generation (NO projectId) — must NOT default to game
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'own_agent',
        isPilotTurn: true,
        projectId: null,
      }),
      { studio: 'super_agent', workType: 'none' },
    );

    // Bucket 3: Cloud SuperAgent (Pilot) generating assets for a bound Game, PPT, Prototype, or Motion project
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'own_agent',
        isPilotTurn: true,
        projectId: 'game-proj-1',
        resolvedProject: { studio: 'game', workType: 'game' },
      }),
      { studio: 'game', workType: 'game' },
    );
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'own_agent',
        isPilotTurn: true,
        projectId: 'ppt-proj-1',
        resolvedProject: { studio: 'design', workType: 'ppt' },
      }),
      { studio: 'design', workType: 'ppt' },
    );

    // Explicit caller overrides remain authoritative
    assert.deepEqual(
      resolveMediaGenerateTrackingAttribution({
        caller: 'own_agent',
        isPilotTurn: true,
        projectId: null,
        explicitStudio: 'design',
        explicitWorkType: 'prototype',
      }),
      { studio: 'design', workType: 'prototype' },
    );
  });

  it('extracts Pilot built-in generate_media across standalone chat vs in-project game/design assets and error buckets', async () => {
    // Bucket 2: Standalone SuperAgent image generation (no bound project)
    const standaloneImage = extractPilotMediaGenerationEvent({
      callId: 'call-img-1',
      tool: 'generate_media',
      args: { kind: 'image', model: 'google/imagen-4', prompt: 'snowy mountain climber with secret sk_live_abc123' },
      output: { path: 'exports/mountain.png', bytes: 42000, mimeType: 'image/png', format: 'png', kind: 'image', model: 'google/imagen-4' },
      ok: true,
      durationMs: 3200,
      chatId: 'chat-standalone',
      turnId: 'og-turn:chat-standalone:req-1',
      traceId: 'trace-img-1',
      boundProjects: [],
      activeArtifacts: [],
    });
    assert.ok(standaloneImage);
    assert.equal(standaloneImage.caller, 'own_agent');
    assert.equal(standaloneImage.modality, 'image');
    assert.equal(standaloneImage.modelProvider, 'google');
    assert.equal(standaloneImage.modelId, 'google/imagen-4');
    assert.equal(standaloneImage.workId, undefined);
    assert.equal(standaloneImage.workType, 'none');
    assert.equal(standaloneImage.studio, 'super_agent');
    assert.equal(standaloneImage.outcome, 'success');
    assert.equal(standaloneImage.generationId, 'pilot:call-img-1');

    // Bucket 3: Pilot generating BGM audio while building a Game
    const gameAudio = extractPilotMediaGenerationEvent({
      callId: 'call-bgm-1',
      tool: 'generate_media',
      args: { kind: 'audio_music', model: 'elevenlabs/music-v1', path: 'assets/bgm.mp3' },
      output: { path: 'assets/bgm.mp3', bytes: 88000, mimeType: 'audio/mpeg', format: 'mp3', kind: 'audio_music', model: 'elevenlabs/music-v1' },
      ok: true,
      durationMs: 5400,
      chatId: 'chat-game-1',
      turnId: 'og-turn:chat-game-1:req-2',
      boundProjects: [{ projectId: 'game-42', studio: 'game', access: 'rw' }],
      activeArtifacts: [],
    });
    assert.ok(gameAudio);
    assert.equal(gameAudio.modality, 'audio');
    assert.equal(gameAudio.capabilityId, 'audio_music');
    assert.equal(gameAudio.workId, 'game-42');
    assert.equal(gameAudio.workType, 'game');
    assert.equal(gameAudio.studio, 'game');

    // Bucket 3: Pilot writing image into mounted PPT project directory
    const pptImage = extractPilotMediaGenerationEvent({
      callId: 'call-ppt-1',
      tool: 'generate_media',
      args: { kind: 'image', model: 'flux-pro', path: '/workspace/projects/deck-7/assets/cover.webp' },
      output: { path: '/workspace/projects/deck-7/assets/cover.webp', bytes: 12000, mimeType: 'image/webp', format: 'webp', kind: 'image', model: 'flux-pro' },
      ok: true,
      durationMs: 2100,
      chatId: 'chat-multi',
      turnId: 'og-turn:chat-multi:req-3',
      boundProjects: [
        { projectId: 'game-42', studio: 'game', access: 'ro' },
        { projectId: 'deck-7', studio: 'design', scenario: 'deck', access: 'rw' },
      ],
      activeArtifacts: [],
    });
    assert.ok(pptImage);
    assert.equal(pptImage.workId, 'deck-7');
    assert.equal(pptImage.workType, 'ppt');
    assert.equal(pptImage.studio, 'design');

    // Bucket 2 override: Explicit /workspace/exports path stays standalone even if a game was mounted earlier
    const exportStandalone = extractPilotMediaGenerationEvent({
      callId: 'call-exp-1',
      tool: 'generate_media',
      args: { kind: 'image', model: 'google/imagen-4', path: '/workspace/exports/standalone.png' },
      output: { path: '/workspace/exports/standalone.png', bytes: 9000, mimeType: 'image/png', format: 'png', kind: 'image', model: 'google/imagen-4' },
      ok: true,
      durationMs: 1800,
      chatId: 'chat-multi',
      boundProjects: [{ projectId: 'game-42', studio: 'game', access: 'rw' }],
      activeArtifacts: [],
    });
    assert.ok(exportStandalone);
    assert.equal(exportStandalone.workId, undefined);
    assert.equal(exportStandalone.workType, 'none');
    assert.equal(exportStandalone.studio, 'super_agent');

    // Failure classifications (storage save crash, quota, policy, validation, cancellation)
    const storageFail = extractPilotMediaGenerationEvent({
      callId: 'call-err-save',
      tool: 'generate_media',
      args: { kind: 'image', model: 'google/imagen-4' },
      output: '[media_error:other] Failed to create assets directory in project (EACCES).',
      ok: false,
      durationMs: 900,
      chatId: 'chat-standalone',
      boundProjects: [],
      activeArtifacts: [],
    });
    assert.equal(storageFail?.outcome, 'failure');
    assert.equal(storageFail?.failureStage, 'save');
    assert.equal(storageFail?.failureCode, 'storage_failed');
    assert.equal(storageFail?.failureCategory, 'infra');

    const quotaFail = extractPilotMediaGenerationEvent({
      callId: 'call-err-quota',
      tool: 'generate_media',
      args: { kind: 'audio_sound_effects', model: 'elevenlabs/sfx' },
      output: '[media_error:insufficient_quota] Not enough credits.',
      ok: false,
      durationMs: 400,
      chatId: 'chat-standalone',
      boundProjects: [],
      activeArtifacts: [],
    });
    assert.equal(quotaFail?.modality, 'audio');
    assert.equal(quotaFail?.capabilityId, 'audio_sound_effects');
    assert.equal(quotaFail?.failureCode, 'insufficient_balance');
    assert.equal(quotaFail?.failureCategory, 'user');

    const policyFail = extractPilotMediaGenerationEvent({
      callId: 'call-err-policy',
      tool: 'generate_media',
      args: { kind: 'image', model: 'google/imagen-4' },
      output: '[media_error:content_policy_violation] Blocked by safety policy.',
      ok: false,
      durationMs: 1100,
      chatId: 'chat-standalone',
      boundProjects: [],
      activeArtifacts: [],
    });
    assert.equal(policyFail?.failureCode, 'policy_blocked');
    assert.equal(policyFail?.failureCategory, 'policy');

    // Non-generate_media tools must return null (zero double-counting with MCP /api/media/generate)
    assert.equal(
      extractPilotMediaGenerationEvent({
        callId: 'call-mcp-1',
        tool: 'opendesign_capability_run',
        args: { modality: 'image' },
        output: { jobId: 'job-1' },
        ok: true,
        durationMs: 100,
        chatId: 'chat-standalone',
        boundProjects: [],
        activeArtifacts: [],
      }),
      null,
    );

    // End-to-end validation through real createCloudTracking & validateV2Event (L1 server envelope + dedup)
    const capture = createPosthogCapture();
    const tracking = createCloudTracking(
      '2.2.0',
      {
        APP_TRACKING_ENABLED: '1',
        APP_TRACKING_ENV: 'test',
        APP_POSTHOG_TOKEN: ['phc', 'testtoken123456'].join('_'),
      },
      { posthogFetch: capture.fetchFn },
    );

    const emit = (ev: CloudBridgeGenerationFinishedEvent) =>
      tracking.trackGenerationFinished(
        {
          accountId: 'acc-media-1',
          workspaceId: 'ws-media-1',
          workspaceType: 'personal',
          studio: ev.studio,
          workType: ev.workType,
          surface: ev.surface ?? 'cloud_web',
          traceId: ev.traceId ?? ev.generationId,
        },
        {
          generation_id: ev.generationId,
          attempt_no: ev.attemptNo,
          modality: ev.modality,
          model_id: ev.modelId,
          model_provider: ev.modelProvider,
          ...(ev.capabilityId ? { capability_id: ev.capabilityId } : {}),
          billing_route: ev.billingRoute,
          caller: ev.caller,
          outcome: ev.outcome,
          ...(ev.failureStage ? { failure_stage: ev.failureStage } : {}),
          ...(ev.failureCode ? { failure_code: ev.failureCode } : {}),
          ...(ev.failureCategory ? { failure_category: ev.failureCategory } : {}),
          duration_ms: ev.durationMs,
          ...(ev.workId ? { work_id: ev.workId } : {}),
          ...(ev.chatId ? { chat_id: ev.chatId } : {}),
          ...(ev.turnId ? { turn_id: ev.turnId } : {}),
        },
      );

    assert.equal(emit(standaloneImage), true);
    assert.equal(emit(gameAudio), true);
    assert.equal(emit(storageFail!), true);
    await tracking.shutdown({ timeoutMs: 2000 });

    assert.equal(capture.events.length, 3);
    for (const captured of capture.events) {
      assert.equal(captured.event, 'generation_finished');
      assert.equal(captured.properties.emitter, 'server');
      assert.equal(captured.properties.schema_version, 2);
      assert.equal(captured.properties.is_bot, false);
      assert.equal(captured.properties.country, null);
      assert.equal(captured.properties.browser, null);
      assert.ok(typeof captured.properties.trace_id === 'string' && captured.properties.trace_id.length > 0);
      // Zero prompt/secret/cost leaks
      assert.equal(JSON.stringify(captured.properties).includes('sk_live_'), false);
      assert.equal(JSON.stringify(captured.properties).includes('snowy mountain'), false);
      assert.equal(captured.properties.amount_usd, undefined);
      assert.equal(captured.properties.$geoip_disable, true);
      const flatEvent = Object.fromEntries(
        Object.entries(captured.properties).filter(([k]) => !k.startsWith('$')),
      );
      const check = validateV2Event({
        ...flatEvent,
        event_id: captured.uuid!,
        event_name: captured.event,
        distinct_id: captured.distinct_id!,
      });
      assert.equal(check.ok, true, `v2 contract validation failed: ${check.errors.join('; ')}`);
    }

    assert.equal(
      capture.events[0]!.uuid,
      deterministicV2EventId('generation_finished', 'pilot:call-img-1', 1),
    );
    assert.equal(capture.events[0]!.properties.work_type, 'none');
    assert.equal(capture.events[0]!.properties.studio, 'super_agent');
    assert.equal(capture.events[1]!.properties.work_type, 'game');
    assert.equal(capture.events[1]!.properties.work_id, 'game-42');
  });
});
