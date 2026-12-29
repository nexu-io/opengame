import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BUILTIN_WORKFLOW_APPS,
  extractDramaScriptSpeakers,
} from '../../shared/workflow-apps.ts';
import type { Model } from '../../shared/gateway.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import type { MediaJobPort } from '../../src/routes/models.ts';
import { buildAmrVideoSubmitPayload } from '../../src/services/amr-video-adaptation.ts';
import {
  compileDramaAdVideoPrompt,
  detectDramaScriptLanguage,
  estimateNaturalShotDurationSec,
  expandChineseSpokenNumbers,
  extractSoftRoleRoster,
  loadDramaAdDirectorSkill,
  shouldSendGenerateAudioTrue,
  snapVideoDurationToModel,
} from '../../src/services/workflow-app-drama-director.ts';
import {
  WorkflowAppLeaseLostError,
  createPilotWorkflowAppLlmPort,
  extractJsonObjectFromText,
  normalizeParsedDramaPlan,
  selectPilotTextModel,
} from '../../src/services/workflow-app-llm.ts';
import {
  WorkflowAppRunner,
  buildActorSnapshotFromAuth,
  buildInitialWorkflowRunState,
  compileDramaAdPlanFallback,
} from '../../src/services/workflow-app-runner.ts';
import { createMemoryWorkflowAppsStore } from '../../src/services/workflow-apps-store.ts';

const FAIRY_TALE_SCRIPT = [
  '外婆对大灰狼说道：你又偷偷跑去吃掉森林里的小动物，今天罚你不准出门',
  '小红帽对外婆说：外婆别生气，它就是追的剧迟迟不更新才捣乱的。',
  '外婆对大灰狼和小红帽说：用番茄免费小说啊，等不及更新直接在这看原著，体裁特别多，短剧、漫剧、小说啥都有，关键免费无广告！',
].join('\n');

const DRAMA_AD_CONFIG = BUILTIN_WORKFLOW_APPS.find((app) => app.slug === 'drama-ad')!.config.dramaAd!;

function makeAuth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: overrides.userId ?? '11111111-1111-4111-8111-111111111111',
    workspaceId: overrides.workspaceId ?? '22222222-2222-4222-8222-222222222222',
    workspaceType: 'personal',
    role: 'owner',
    authMode: 'oidc',
    scopes: ['assets:read', 'assets:write', 'media:generate'],
    authMethod: 'session_cookie',
    entry: 'web',
    authUserId: overrides.authUserId ?? 'auth_user_1',
    appUserId: overrides.appUserId ?? 'usr_amr_1',
    externalWorkspaceId: overrides.externalWorkspaceId ?? 'ws_amr_1',
    ...overrides,
  };
}

function makeFakePilotGrant(actor = 'usr_amr_1', workspace = 'ws_amr_1') {
  return {
    id: 'grant_123',
    actor,
    workspace,
    token: `amr-grant-${'A'.repeat(43)}`,
    expires: new Date(Date.now() + 600_000).toISOString(),
  };
}

function sampleFairyTaleLlmJson() {
  return {
    title: '小红帽与大灰狼的追剧风波',
    visualStyle: 'Warm 3D animated fairy-tale cottage cinema, rich woodland lighting, expressive character animation',
    continuityNote: '童话小屋场景，角色为外婆、大灰狼、小红帽，展示手机打开橘色小说阅读界面',
    productProp: 'Smartphone displaying an orange mobile reading app interface',
    lockedKeywords: ['番茄免费小说', '免费无广告'],
    characters: [
      {
        name: '外婆',
        appearance: 'Kind elderly fairy-tale grandmother with silver hair in a bun and round reading glasses',
        wardrobe: 'Warm patterned cottage shawl over a traditional storybook apron dress',
      },
      {
        name: '大灰狼',
        appearance: 'Expressive anthropomorphic grey wolf with fluffy ears and sheepish guilty eyes',
        wardrobe: 'Rustic woodland vest with patched pockets',
      },
      {
        name: '小红帽',
        appearance: 'Cheerful young fairy-tale girl with rosy cheeks and bright curious eyes',
        wardrobe: 'Classic crimson hooded cape over a cream village dress',
      },
    ],
    turnaroundPrompt:
      '3:2 character turnaround reference sheet of three 3D fairy-tale characters standing cleanly on a warm neutral studio backdrop: a kind silver-haired grandmother in a cottage shawl and apron dress, a sheepish anthropomorphic grey wolf in a rustic vest, and Little Red Riding Hood in a classic crimson hooded cape, with a smartphone showing an orange reading app icon nearby.',
    beats: [
      {
        index: 1,
        durationSec: 5,
        camera: 'Medium shot in cozy wooden forest cottage',
        action: 'Grandmother points sternly at the guilty grey wolf shrinking back on a wooden stool',
        dialogue: '外婆对大灰狼说道：你又偷偷跑去吃掉森林里的小动物，今天罚你不准出门',
        visualPrompt:
          '9:16 3D fairy-tale scene inside a cozy forest cottage: silver-haired grandmother scolds the sheepish anthropomorphic grey wolf sitting on a stool, warm lantern glow',
      },
      {
        index: 2,
        durationSec: 5,
        camera: 'Medium close-up reaction shot',
        action: 'Little Red Riding Hood gently hugs grandmother arm and explains with a playful smile',
        dialogue: '小红帽对外婆说：外婆别生气，它就是追的剧迟迟不更新才捣乱的。',
        visualPrompt:
          '9:16 3D fairy-tale shot: Little Red Riding Hood in crimson hooded cape comforts grandmother while the wolf nods eagerly in the background',
      },
      {
        index: 3,
        durationSec: 5,
        camera: 'Over-the-shoulder three-shot on glowing smartphone',
        action: 'Grandmother holds up a smartphone as wolf and Little Red Riding Hood lean in amazed',
        dialogue: '外婆对大灰狼和小红帽说：用番茄免费小说啊，等不及更新直接在这看原著，体裁特别多，短剧、漫剧、小说啥都有，关键免费无广告！',
        visualPrompt:
          '9:16 3D fairy-tale three-shot: grandmother shows a glowing smartphone reading app to the excited wolf and Little Red Riding Hood in the sunlit woodland cottage',
      },
    ],
  };
}

describe('Workflow Apps user-billed Pilot LLM planner & prompt de-poisoning', () => {
  it('calls user-billed AMR Pilot with mediaPolicy=forbid, retries transient poll 502, parses fenced JSON, and revokes grant', async () => {
    const issued: Array<{ actor: string; workspace: string }> = [];
    const revoked: string[] = [];
    const pilotRequests: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
    let pollCalls = 0;

    const llm = createPilotWorkflowAppLlmPort({
      config: {
        PILOT_URLS: 'http://amr-pilot.internal:8080/',
        AMR_API_INTERNAL_URL: 'http://amr-api.internal',
        OPENDESIGN_API_URL: 'https://amr-api.example.test',
        OPENGAME_INTERNAL_API_TOKEN: 'svc-token',
      },
      amrPilotAuth: {
        async resolveIdentity() {
          throw new Error('should use appUserId + externalWorkspaceId directly');
        },
        async issuePilotGrant(identity) {
          issued.push(identity);
          return makeFakePilotGrant(identity.actor, identity.workspace);
        },
        async revokePilotGrant(grant) {
          revoked.push(grant.id);
        },
      },
      fetchImpl: async (url, init) => {
        const href = String(url);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        pilotRequests.push({ url: href, method, auth: headers.get('authorization'), body });

        if (href.endsWith('/v1/models')) {
          return Response.json({
            models: [
              { provider: 'openai', id: 'gpt-5', label: 'GPT-5', default: false },
              { provider: 'google', id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash', default: true },
            ],
          });
        }
        if (href.endsWith('/v1/sessions') && method === 'POST') {
          return Response.json({ sessionId: 'sess_drama_1' });
        }
        if (href.endsWith('/v1/sessions/sess_drama_1/inputs') && method === 'POST') {
          return Response.json({ commandId: 'cmd_1' });
        }
        if (href.includes('/v1/sessions/sess_drama_1/inputs?requestId=')) {
          pollCalls += 1;
          if (pollCalls === 1) return Response.json({ state: 'processing' });
          if (pollCalls === 2) return Response.json({ error: { code: 'unavailable', message: 'restarting' } }, { status: 502 });
          return Response.json({ state: 'completed', finalCursor: 'cur_3', reason: null });
        }
        if (href.includes('/v1/sessions/sess_drama_1/history?limit=50')) {
          return Response.json({
            items: [
              { type: 'user', text: 'Analyze...' },
              { type: 'assistant', text: `\`\`\`json\n${JSON.stringify(sampleFairyTaleLlmJson())}\n\`\`\`` },
            ],
            next: null,
          });
        }
        throw new Error(`Unexpected Pilot call: ${method} ${href}`);
      },
      pollInitialMs: 1,
      pollMaxMs: 2,
      timeoutMs: 5_000,
    });

    assert.ok(llm);
    const plan = await llm.planDramaAd({
      title: '童话追剧脚本',
      script: FAIRY_TALE_SCRIPT,
      config: DRAMA_AD_CONFIG,
      requestId: 'run_1_llm_plan',
      actor: makeAuth(),
    });

    assert.deepEqual(issued, [{ actor: 'usr_amr_1', workspace: 'ws_amr_1' }]);
    assert.deepEqual(revoked, ['grant_123']);
    assert.equal(plan.modelUsed, 'google/gemini-3.8-flash');
    assert.deepEqual(
      plan.characters.map((c) => c.name),
      ['外婆', '大灰狼', '小红帽'],
    );
    assert.equal(plan.beats.length, 3);
    assert.match(plan.turnaroundPrompt ?? '', /Little Red Riding Hood/);
    assert.match(plan.srt, /番茄免费小说/);

    // Verify user-scoped Bearer grant and mediaPolicy=forbid with zero sandbox mounts/tools.
    const createReq = pilotRequests.find((r) => r.url.endsWith('/v1/sessions'));
    assert.ok(createReq);
    assert.equal(createReq.auth, `Bearer amr-grant-${'A'.repeat(43)}`);
    const createBody = createReq.body as Record<string, unknown>;
    assert.equal(createBody.mounts, undefined);
    assert.equal(createBody.mcp, undefined);

    const inputReq = pilotRequests.find((r) => r.url.endsWith('/v1/sessions/sess_drama_1/inputs') && r.method === 'POST');
    assert.ok(inputReq);
    assert.deepEqual((inputReq.body as Record<string, unknown>).mediaPolicy, { version: 1, mode: 'forbid' });
  });

  it('resolves AMR identity when appUserId is absent, fails loudly on 402/error without template fallback, and always revokes grant', async () => {
    const resolvedSubjects: string[] = [];
    const revoked: string[] = [];

    const llm = createPilotWorkflowAppLlmPort({
      config: {
        PILOT_URLS: 'http://amr-pilot.internal:8080',
        AMR_API_INTERNAL_URL: 'http://amr-api.internal',
        OPENDESIGN_API_URL: 'https://amr-api.example.test',
        OPENGAME_INTERNAL_API_TOKEN: 'svc-token',
      },
      amrPilotAuth: {
        async resolveIdentity(authUserId) {
          resolvedSubjects.push(authUserId);
          return { actor: 'usr_resolved', workspace: 'ws_resolved' };
        },
        async issuePilotGrant(identity) {
          return makeFakePilotGrant(identity.actor, identity.workspace);
        },
        async revokePilotGrant(grant) {
          revoked.push(grant.id);
        },
      },
      fetchImpl: async (url) => {
        const href = String(url);
        if (href.endsWith('/v1/models')) {
          return Response.json({ models: [{ provider: 'google', id: 'gemini-3.8-flash', default: true }] });
        }
        return Response.json(
          { error: { code: 'insufficient_balance', message: 'Not enough credits' } },
          { status: 402 },
        );
      },
      pollInitialMs: 1,
      pollMaxMs: 2,
    });

    assert.ok(llm);
    await assert.rejects(
      llm.planDramaAd({
        title: '童话脚本',
        script: FAIRY_TALE_SCRIPT,
        config: DRAMA_AD_CONFIG,
        requestId: 'run_402_llm_plan',
        actor: makeAuth({ appUserId: null, externalWorkspaceId: null, authUserId: 'oidc_sub_42' }),
      }),
      /Insufficient balance/,
    );
    assert.deepEqual(resolvedSubjects, ['oidc_sub_42']);
    assert.deepEqual(revoked, ['grant_123']);

    // Missing PILOT_URLS or service token disables Pilot LLM port cleanly.
    assert.equal(
      createPilotWorkflowAppLlmPort({
        config: {
          PILOT_URLS: '',
          AMR_API_INTERNAL_URL: 'http://amr-api.internal',
          OPENDESIGN_API_URL: 'https://amr-api.example.test',
          OPENGAME_INTERNAL_API_TOKEN: 'svc-token',
        },
      }),
      undefined,
    );
  });

  it('wires LLM turnaroundPrompt with anti-text guardrail and selects role=reference + 9:16 for multi-ref video models while honoring usesInputImageRatio', async () => {
    const scenarios: Array<{
      label: string;
      videoModel: Model;
      expectedRole: 'reference' | 'first_frame';
      expectedRatio: string | undefined;
    }> = [
      {
        label: 'magi-2 multi-ref allows fixed 9:16 ratio',
        videoModel: {
          id: 'opendesign:magi-2',
          provider: 'opendesign',
          modelId: 'magi-2',
          label: 'Magi 2',
          modality: 'video',
          mode: 'text-to-video',
          maxInputImages: 10,
          nativeOptions: {
            max_input_images: 10,
            ratios: { default: '16:9', values: ['16:9', '9:16'] },
            durations: { default: 5, values: [5] },
          },
          source: 'live',
        },
        expectedRole: 'reference',
        expectedRatio: '9:16',
      },
      {
        label: 'seedance 2.6 multi-ref allows fixed 9:16 ratio for reference role',
        videoModel: {
          id: 'opendesign:doubao-seedance-2-6-261215',
          provider: 'opendesign',
          modelId: 'doubao-seedance-2-6-261215',
          label: 'Seedance 2.6',
          modality: 'video',
          mode: 'text-to-video',
          maxInputImages: 9,
          nativeOptions: {
            max_input_images: 9,
            ratios: { default: '16:9', values: ['16:9', '9:16', 'adaptive'] },
            durations: { default: 5, values: [5] },
          },
          source: 'live',
        },
        expectedRole: 'reference',
        expectedRatio: '9:16',
      },
      {
        label: 'seedance 2.5 flash usesInputImageRatio=true omits ratio to avoid preflight 400',
        videoModel: {
          id: 'opendesign:doubao-seedance-2-5-flash-261115',
          provider: 'opendesign',
          modelId: 'doubao-seedance-2-5-flash-261115',
          label: 'Seedance 2.5 Flash',
          modality: 'video',
          mode: 'text-to-video',
          maxInputImages: 5,
          nativeOptions: {
            max_input_images: 5,
            ratios: { default: '16:9', values: ['16:9', '9:16', 'adaptive'] },
            durations: { default: 5, values: [5] },
          },
          source: 'live',
        },
        expectedRole: 'reference',
        expectedRatio: undefined,
      },
      {
        label: 'single-frame model (maxInputImages=1) uses first_frame and omits ratio',
        videoModel: {
          id: 'opendesign:single-frame-video',
          provider: 'opendesign',
          modelId: 'single-frame-video',
          label: 'Single Frame Video',
          modality: 'video',
          mode: 'text-to-video',
          maxInputImages: 1,
          nativeOptions: {
            max_input_images: 1,
            ratios: { default: '16:9', values: ['16:9', '9:16'] },
            durations: { default: 5, values: [5] },
          },
          source: 'live',
        },
        expectedRole: 'first_frame',
        expectedRatio: undefined,
      },
    ];

    for (const scenario of scenarios) {
      const store = createMemoryWorkflowAppsStore();
      const submitted: Array<Record<string, unknown>> = [];
      let jobSeq = 0;
      const mediaJobs: Pick<MediaJobPort, 'submitGeneration' | 'getJob' | 'cancelJob'> = {
        async submitGeneration(_auth, input) {
          submitted.push(input);
          const id = `job_${++jobSeq}`;
          return {
            job: {
              id,
              state: 'completed',
              assetId: `asset_${id}`,
              versionId: `ver_${id}`,
            },
          };
        },
        async getJob() {
          throw new Error('unexpected poll');
        },
        async cancelJob() {
          return {};
        },
      };

      const auth = makeAuth();
      const plan = sampleFairyTaleLlmJson();
      const runner = new WorkflowAppRunner({
        store,
        mediaJobs,
        listModels: async () => [scenario.videoModel],
        llm: {
          async planDramaAd() {
            return {
              ...plan,
              modelUsed: 'google/gemini-3.8-flash',
              srt: '1\n00:00:00,000 --> 00:00:05,000\nLine 1\n',
            };
          },
        },
        readAssetBytes: async () => Buffer.from('mp4-bytes'),
        stitcher: {
          async stitchDramaAd() {
            return {
              cleanStorageKey: 'clean.mp4',
              cleanBytes: 10,
              finalStorageKey: 'final.mp4',
              finalBytes: 10,
              usedFfmpeg: true,
              durationSec: 15,
            };
          },
        },
      });

      const appDef = (await store.getApp('drama-ad', auth.workspaceId))!;
      await store.createRuns(
        { workspaceId: auth.workspaceId, userId: auth.userId },
        [
          {
            batchId: 'batch_llm_e2e',
            appSlug: 'drama-ad',
            title: '童话脚本',
            mode: 'auto',
            input: {
              title: '童话脚本',
              script: FAIRY_TALE_SCRIPT,
              videoModel: scenario.videoModel.modelId,
            },
            state: buildInitialWorkflowRunState(appDef, 'auto'),
            actorSnapshot: buildActorSnapshotFromAuth(auth),
          },
        ],
      );

      assert.equal(await runner.tickOnce(), true); // Stage 1A: plan
      assert.equal(await runner.tickOnce(), true); // Stage 1B: turnaround
      assert.equal(await runner.tickOnce(), true); // Stage 2A: shots

      const imageSub = submitted.find((s) => s.modality === 'image');
      assert.ok(imageSub, `${scenario.label}: expected image submission`);
      const imgPrompt = String(imageSub.prompt);
      assert.match(imgPrompt, /Little Red Riding Hood/);
      assert.match(imgPrompt, /no speech bubbles/i);
      assert.equal(/cream knitwear|product packaging|cosmetic/i.test(imgPrompt), false);

      const videoSub = submitted.find((s) => s.modality === 'video');
      assert.ok(videoSub, `${scenario.label}: expected video submission`);
      assert.deepEqual(videoSub.references, [
        { assetId: 'asset_job_1', versionId: 'ver_job_1', role: scenario.expectedRole },
      ]);
      const parameters = videoSub.parameters as Record<string, unknown>;
      assert.equal(parameters.ratio, scenario.expectedRatio, scenario.label);
      // The workflow chooses the role before submission. Verify the AMR wire
      // request too, including the absence of ratio for a first frame.
      const payload = buildAmrVideoSubmitPayload({
        jobId: 'job_2', modality: 'video', mode: 'text-to-video',
        modelId: scenario.videoModel.modelId, prompt: String(videoSub.prompt),
        parameters, inputs: [{ remoteAssetId: 'med_turnaround_1', role: scenario.expectedRole }],
      }, parameters);
      assert.deepEqual(payload.images, [{ asset_id: 'med_turnaround_1', role: scenario.expectedRole }]);
      assert.equal(payload.ratio, scenario.expectedRatio, scenario.label);
      if (scenario.expectedRatio === undefined) assert.ok(!Object.hasOwn(payload, 'ratio'));
    }
  });

  it('extracts Chinese narrative speakers cleanly and never injects hardcoded knitwear or skincare packaging in fallback planner', () => {
    assert.deepEqual(extractDramaScriptSpeakers('外婆对大灰狼说道'), ['外婆', '大灰狼']);
    assert.deepEqual(extractDramaScriptSpeakers('小红帽对外婆说'), ['小红帽', '外婆']);
    assert.deepEqual(extractDramaScriptSpeakers('外婆对大灰狼和小红帽说'), ['外婆', '大灰狼', '小红帽']);

    const fallbackPlan = compileDramaAdPlanFallback({
      title: '童话脚本',
      script: FAIRY_TALE_SCRIPT,
      config: DRAMA_AD_CONFIG,
    });
    assert.deepEqual(
      fallbackPlan.characters.map((c) => c.name),
      ['外婆', '大灰狼', '小红帽'],
    );
    const serialized = JSON.stringify(fallbackPlan);
    assert.equal(/Warm cream knitwear|urban protagonist|Macro hero product texture|Closing product hero packshot/i.test(serialized), false);
    assert.equal(/hero product packaging/i.test(DRAMA_AD_CONFIG.turnaroundPromptPrefix), false);
  });

  it('extracts JSON objects and picks best entitled Pilot text models cleanly', () => {
    assert.deepEqual(extractJsonObjectFromText('Here is JSON:\n```json\n{"a":1}\n```'), { a: 1 });
    assert.deepEqual(extractJsonObjectFromText('Note: {"b":2} done.'), { b: 2 });
    assert.equal(extractJsonObjectFromText('not json at all'), null);

    const models = [
      { provider: 'openai', id: 'gpt-5', default: false },
      { provider: 'anthropic', id: 'claude-sonnet-4-6', default: true },
      { provider: 'google', id: 'gemini-3.8-flash', default: false },
    ];
    assert.equal(selectPilotTextModel(models, 'gemini-3.8-flash')?.id, 'gemini-3.8-flash');
    assert.equal(selectPilotTextModel(models, 'nonexistent-model')?.id, 'gemini-3.8-flash');
    assert.equal(selectPilotTextModel([{ provider: 'anthropic', id: 'claude-sonnet-4-6', default: true }], 'missing')?.id, 'claude-sonnet-4-6');
  });

  it('maps Pilot input failure reason codes, clamps beat count to config.shotCount, and cancels Pilot turn when run lease is lost', async () => {
    // 1. Clamp verbose LLM beats to configured shotCount (prevents cost overrun beyond 6-shot estimate).
    const verbose = {
      ...sampleFairyTaleLlmJson(),
      beats: Array.from({ length: 10 }, (_, idx) => ({
        index: idx + 1,
        durationSec: 5,
        camera: `Shot ${idx + 1}`,
        action: `Action ${idx + 1}`,
        dialogue: `Line ${idx + 1}`,
        visualPrompt: `Prompt ${idx + 1}`,
      })),
    };
    const clamped = normalizeParsedDramaPlan(verbose, {
      title: 'Verbose',
      config: { ...DRAMA_AD_CONFIG, shotCount: 6 },
    });
    assert.equal(clamped.beats.length, 6);

    // 2. Map status.reason='quota_exceeded' (when status.error is absent) to friendly top-up guidance.
    const revokedReason: string[] = [];
    const quotaLlm = createPilotWorkflowAppLlmPort({
      config: {
        PILOT_URLS: 'http://amr-pilot.internal:8080',
        AMR_API_INTERNAL_URL: 'http://amr-api.internal',
        OPENDESIGN_API_URL: 'https://amr-api.example.test',
        OPENGAME_INTERNAL_API_TOKEN: 'svc-token',
      },
      amrPilotAuth: {
        async resolveIdentity() {
          return { actor: 'usr_1', workspace: 'ws_1' };
        },
        async issuePilotGrant(identity) {
          return makeFakePilotGrant(identity.actor, identity.workspace);
        },
        async revokePilotGrant(grant) {
          revokedReason.push(grant.id);
        },
      },
      fetchImpl: async (url, init) => {
        const href = String(url);
        const method = init?.method ?? 'GET';
        if (href.endsWith('/v1/models')) return Response.json({ models: [{ provider: 'google', id: 'gemini-3.8-flash', default: true }] });
        if (href.endsWith('/v1/sessions') && method === 'POST') return Response.json({ sessionId: 'sess_q' });
        if (href.endsWith('/v1/sessions/sess_q/inputs') && method === 'POST') return Response.json({ commandId: 'cmd_q' });
        return Response.json({ state: 'failed', reason: 'quota_exceeded', finalCursor: null });
      },
      pollInitialMs: 1,
      pollMaxMs: 2,
    });
    assert.ok(quotaLlm);
    await assert.rejects(
      quotaLlm.planDramaAd({
        title: 'Quota test',
        script: FAIRY_TALE_SCRIPT,
        config: DRAMA_AD_CONFIG,
        requestId: 'run_quota',
        actor: makeAuth(),
      }),
      /Insufficient balance/,
    );
    assert.deepEqual(revokedReason, ['grant_123']);

    // 3. Cancel Pilot turn & abort cleanly without clobbering cancelled run when heartbeat reports lease loss.
    const cancelledUrls: string[] = [];
    const revokedCancel: string[] = [];
    const cancelLlm = createPilotWorkflowAppLlmPort({
      config: {
        PILOT_URLS: 'http://amr-pilot.internal:8080',
        AMR_API_INTERNAL_URL: 'http://amr-api.internal',
        OPENDESIGN_API_URL: 'https://amr-api.example.test',
        OPENGAME_INTERNAL_API_TOKEN: 'svc-token',
      },
      amrPilotAuth: {
        async resolveIdentity() {
          return { actor: 'usr_1', workspace: 'ws_1' };
        },
        async issuePilotGrant(identity) {
          return makeFakePilotGrant(identity.actor, identity.workspace);
        },
        async revokePilotGrant(grant) {
          revokedCancel.push(grant.id);
        },
      },
      fetchImpl: async (url, init) => {
        const href = String(url);
        const method = init?.method ?? 'GET';
        if (href.endsWith('/v1/models')) return Response.json({ models: [{ provider: 'google', id: 'gemini-3.8-flash', default: true }] });
        if (href.endsWith('/v1/sessions') && method === 'POST') return Response.json({ sessionId: 'sess_cancel' });
        if (href.endsWith('/v1/sessions/sess_cancel/inputs') && method === 'POST') return Response.json({ commandId: 'cmd_c' });
        if (href.endsWith('/v1/sessions/sess_cancel/cancel') && method === 'POST') {
          cancelledUrls.push(href);
          return Response.json({ commandId: 'cmd_cancel' });
        }
        return Response.json({ state: 'processing' });
      },
      pollInitialMs: 2,
      pollMaxMs: 2,
      heartbeatIntervalMs: 1,
    });
    assert.ok(cancelLlm);
    await assert.rejects(
      cancelLlm.planDramaAd({
        title: 'Cancel test',
        script: FAIRY_TALE_SCRIPT,
        config: DRAMA_AD_CONFIG,
        requestId: 'run_cancel',
        actor: makeAuth(),
        onHeartbeat: async () => false,
      }),
      WorkflowAppLeaseLostError,
    );
    assert.equal(cancelledUrls.length, 1);
    assert.deepEqual(revokedCancel, ['grant_123']);
  });

  it('loads AI Director Skill, compiles Chinese/English/silent video prompts with continuity + spoken dialogue schedule, and enables generate_audio + adaptive duration', async () => {
    const skill = loadDramaAdDirectorSkill();
    assert.match(skill.directorSkill, /Core Creative Principles/);
    assert.match(skill.videoGuideZh, /中文普通话/);
    assert.match(skill.videoGuideZhSilent, /无人物对白/);

    // Language detection across zh / en / other
    assert.equal(detectDramaScriptLanguage(FAIRY_TALE_SCRIPT), 'zh');
    assert.equal(detectDramaScriptLanguage('Girl: Hey what are you doing?\nAlien: Trying yam chips.'), 'en');
    assert.equal(detectDramaScriptLanguage('おばあさん：こんにちは、オオカミさん。'), 'other');

    // Soft role roster extracts speakers + offscreen VO and never rejects freeform/short scripts
    const roster = extractSoftRoleRoster(
      '外星人（画外）：欢迎莅临月球。\n外星人：老板能赊账不？\n航天员老板：不能！\n旁白：精彩继续。',
    );
    assert.deepEqual(roster, [
      { name: '外星人', voiceOnly: false },
      { name: '航天员老板', voiceOnly: false },
      { name: '旁白', voiceOnly: true },
    ]);
    assert.deepEqual(extractSoftRoleRoster('一段没有任何冒号的纯画面意境描写，也不应报错。'), []);

    // Chinese spoken number expansion for native-audio models
    assert.equal(expandChineseSpokenNumbers('今天39块9四袋380克，1元带回家，限时9.9元'), '今天三十九块九四袋三百八十克，一元带回家，限时九点九元');

    // Compile Chinese dialogue video prompt: GUIDE + continuityNote + camera + 对白时间表
    const zhPrompt = compileDramaAdVideoPrompt({
      plan: {
        ...sampleFairyTaleLlmJson(),
        continuityNote: '童话木屋暖光，外婆在左、大灰狼在右；外婆为慈祥略带严厉的老年女声，大灰狼为憨厚低沉男声。',
        srt: '',
      },
      shot: {
        camera: '0-2秒 中景推镜，外婆叉腰指着木凳上的大灰狼。',
        dialogue: '外婆：今天罚你不准出门，39块9都买不来自由！',
        lines: [{ speaker: '外婆', text: '今天罚你不准出门，39块9都买不来自由！', startSec: 0.1 }],
        visualPrompt: '0-2秒 中景推镜，外婆叉腰指着木凳上的大灰狼，木门吱呀作响。',
        durationSec: 7,
      },
      script: FAIRY_TALE_SCRIPT,
    });
    assert.match(zhPrompt, /中文普通话/);
    assert.match(zhPrompt, /外婆为慈祥略带严厉的老年女声/);
    assert.match(zhPrompt, /对白时间表：0\.1秒 外婆：“今天罚你不准出门，三十九块九都买不来自由！”/);

    // Silent shot uses silent guide without dialogue schedule
    const silentPrompt = compileDramaAdVideoPrompt({
      plan: { ...sampleFairyTaleLlmJson(), continuityNote: '童话森林清晨薄雾。', srt: '' },
      shot: { camera: '缓慢航拍穿过林间晨雾。', dialogue: '', visualPrompt: '缓慢航拍穿过林间晨雾，鸟鸣声。', durationSec: 5 },
      script: '童话森林清晨的空镜画面',
    });
    assert.match(silentPrompt, /本段无人物对白/);
    assert.equal(silentPrompt.includes('对白时间表'), false);

    // English dialogue shot uses English guide + Dialogue schedule
    const enPrompt = compileDramaAdVideoPrompt({
      plan: {
        ...sampleFairyTaleLlmJson(),
        continuityNote: 'Bright kitchen, crisp lively female voice and calm alien voice.',
        srt: '',
      },
      shot: {
        camera: '0-3s close-up crunch reaction',
        dialogue: 'Girl: Wait, this is so crispy!',
        lines: [{ speaker: 'Girl', text: 'Wait, this is so crispy!', startSec: 0.12 }],
        visualPrompt: 'Close-up on girl biting a crispy chip with bright eyes.',
        durationSec: 6,
      },
      script: 'Girl: Wait, this is so crispy!',
    });
    assert.match(enPrompt, /Spoken dialogue is clear, natural English/);
    assert.match(enPrompt, /Dialogue schedule: 0\.12s Girl: "Wait, this is so crispy!"/);

    // Adaptive duration estimation & model snapping + generate_audio toggle detection
    const longLineDur = estimateNaturalShotDurationSec(
      { dialogue: '用番茄免费小说啊，等不及更新直接在这看原著，体裁特别多，短剧、漫剧、小说啥都有，关键免费无广告！' },
      'zh',
    );
    assert.ok(longLineDur >= 8 && longLineDur <= 10, `Expected 8-10s for long line, got ${longLineDur}`);

    const seedance26: Model = {
      id: 'opendesign:doubao-seedance-2-6-261215',
      provider: 'opendesign',
      modelId: 'doubao-seedance-2-6-261215',
      label: 'Seedance 2.6',
      modality: 'video',
      mode: 'text-to-video',
      maxInputImages: 9,
      nativeOptions: {
        max_input_images: 9,
        ratios: { default: '16:9', values: ['16:9', '9:16', 'adaptive'] },
        durations: { default: 5, values: [4, 5, 6, 7, 8, 9, 10] },
      },
      source: 'live',
    };
    const magi2: Model = {
      id: 'opendesign:magi-2',
      provider: 'opendesign',
      modelId: 'magi-2',
      label: 'Magi 2',
      modality: 'video',
      mode: 'text-to-video',
      maxInputImages: 10,
      nativeOptions: {
        max_input_images: 10,
        ratios: { default: '16:9', values: ['16:9', '9:16'] },
        durations: { default: 5, values: [4, 5, 6, 7, 8, 9, 10] },
      },
      source: 'live',
    };
    assert.equal(shouldSendGenerateAudioTrue(seedance26, true), true);
    assert.equal(shouldSendGenerateAudioTrue(magi2, true), false);
    assert.deepEqual(snapVideoDurationToModel(9, seedance26, true), { paramDuration: 9, effectiveSec: 9 });

    // Product/scenery-only plan without characters[] still succeeds (zero rigid character constraint)
    const characterless = normalizeParsedDramaPlan(
      {
        title: '晨雾咖啡',
        visualStyle: '电影感慢动作产品微距',
        continuityNote: '深木色吧台暖侧光，无人物出镜，仅有手冲水流与咖啡香气拟音。',
        turnaroundPrompt: '3:2 手冲咖啡壶与深烘咖啡豆实拍静物参考图，无文字无水印。',
        characters: [],
        beats: [
          { index: 1, durationSec: 5, camera: '微距特写', action: '热水冲入咖啡粉', dialogue: '', visualPrompt: '微距慢动作手冲咖啡' },
        ],
      },
      { title: '晨雾咖啡', script: '手冲咖啡慢动作空镜', config: DRAMA_AD_CONFIG },
    );
    assert.equal(characterless.characters.length, 0);
    assert.equal(characterless.beats.length, 1);

    // End-to-end runner check: Seedance 2.6 receives generate_audio=true, adaptive duration, and compiled Chinese director prompt!
    const store = createMemoryWorkflowAppsStore();
    const submitted: Array<Record<string, unknown>> = [];
    let seq = 0;
    const runner = new WorkflowAppRunner({
      store,
      mediaJobs: {
        async submitGeneration(_actor, input) {
          submitted.push(input);
          const id = `job_dir_${++seq}`;
          return { job: { id, state: 'completed', assetId: `a_${id}`, versionId: `v_${id}` } };
        },
        async getJob() {
          throw new Error('unexpected poll');
        },
        async cancelJob() {
          return {};
        },
      },
      listModels: async () => [seedance26],
      llm: {
        async planDramaAd() {
          return normalizeParsedDramaPlan(
            {
              ...sampleFairyTaleLlmJson(),
              beats: [
                {
                  index: 1,
                  durationSec: 9,
                  camera: '0-3秒 木屋中景，外婆叉腰训斥大灰狼；3-9秒 切手机阅读界面微距。',
                  action: '外婆展示手机',
                  dialogue: '外婆：用番茄免费小说啊，等不及更新直接在这看原著，体裁特别多，短剧、漫剧、小说啥都有，关键免费无广告！',
                  lines: [
                    {
                      speaker: '外婆',
                      text: '用番茄免费小说啊，等不及更新直接在这看原著，体裁特别多，短剧、漫剧、小说啥都有，关键免费无广告！',
                      startSec: 0.1,
                    },
                  ],
                  visualPrompt: '0-3秒 暖光木屋中景，银发外婆拿着手机向大灰狼展示，语气爽朗。',
                },
              ],
            },
            { title: '童话追剧', script: FAIRY_TALE_SCRIPT, config: DRAMA_AD_CONFIG },
            'google/gemini-3.8-flash',
          );
        },
      },
      readAssetBytes: async () => Buffer.from('mp4'),
      stitcher: {
        async stitchDramaAd() {
          return { cleanStorageKey: 'c.mp4', cleanBytes: 10, finalStorageKey: 'f.mp4', finalBytes: 10, usedFfmpeg: true, durationSec: 9 };
        },
      },
    });
    const auth = makeAuth();
    const appDef = (await store.getApp('drama-ad', auth.workspaceId))!;
    await store.createRuns(
      { workspaceId: auth.workspaceId, userId: auth.userId },
      [
        {
          batchId: 'batch_dir',
          appSlug: 'drama-ad',
          title: '童话追剧',
          mode: 'auto',
          input: { title: '童话追剧', script: FAIRY_TALE_SCRIPT, videoModel: 'doubao-seedance-2-6-261215' },
          state: buildInitialWorkflowRunState(appDef, 'auto'),
          actorSnapshot: buildActorSnapshotFromAuth(auth),
        },
      ],
    );
    assert.equal(await runner.tickOnce(), true); // plan
    assert.equal(await runner.tickOnce(), true); // turnaround
    assert.equal(await runner.tickOnce(), true); // shots
    const vid = submitted.find((s) => s.modality === 'video');
    assert.ok(vid);
    const params = vid.parameters as Record<string, unknown>;
    assert.equal(params.generate_audio, true);
    assert.equal(params.ratio, '9:16');
    assert.ok(typeof params.duration === 'number' && params.duration >= 9);
    assert.match(String(vid.prompt), /中文普通话/);
    assert.match(String(vid.prompt), /对白时间表：0\.1秒 外婆：“用番茄免费小说啊/);
  });
});
