import assert from 'node:assert/strict';
import test from 'node:test';
import { OPEN_DESIGN_MEDIA_MODELS_PATH } from '../../gateway/opendesign.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import type { GatewayCallContext } from '../../src/services/model-gateway.ts';

const testCtx: GatewayCallContext = {
  workspaceId: 'ws-test',
  externalWorkspaceId: 'ext-ws-test',
  appUserId: 'user-test',
  amrWorkspaceMemberId: 'member-test',
  externalUserId: 'ext-user-test',
};

test('OPEND-8393: OpenDesignModelGateway forwards explicit default video parameters and preserves reference-video auto duration (-1)', async () => {
  const bodies: Record<string, unknown>[] = [];
  const adapter = new OpenDesignModelGateway({
    apiUrl: 'https://api.example.test',
    linkUrl: 'https://link.example.test',
    internalToken: 'test-internal-token',
    fetcher: async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes(OPEN_DESIGN_MEDIA_MODELS_PATH)) {
        return Response.json({
          models: [
            {
              model: 'happywan',
              kind: 'video',
              display_name: 'HappyWan',
              capabilities: {
                supports_auto_duration: true,
                durations: [5, -1, 2, 3, 4, 6, 7, 8, 9, 10],
                resolutions: ['720p', '480p', '1080p'],
                ratios: ['16:9', '9:16'],
              },
            },
            {
              model: 'doubao-seedance-2-6-261215',
              kind: 'video',
              display_name: 'Seedance 2.6',
              capabilities: {
                durations: { values: [4, 5, 6, 7, 8, 9, 10], default: 5 },
                resolutions: ['720p', '1080p', '4K'],
                ratios: ['16:9', '9:16', 'adaptive'],
              },
            },
            {
              model: 'magi-2',
              kind: 'video',
              display_name: 'Magi-2',
              capabilities: {
                durations: [5, 4, 6, 7, 8, 9, 10],
                resolutions: ['1080p'],
                ratios: ['16:9', '9:16'],
              },
            },
          ],
        });
      }
      bodies.push(JSON.parse(String(init?.body)));
      return Response.json({ task_id: `task-video-${bodies.length}` });
    },
  });

  const models = await adapter.listMediaModels(testCtx);
  const happywan = models.find(m => m.modelId === 'happywan')!;
  const seedance26 = models.find(m => m.modelId === 'doubao-seedance-2-6-261215')!;
  const magi2 = models.find(m => m.modelId === 'magi-2')!;

  await adapter.submitTask(testCtx, {
    jobId: 'job-happywan-default',
    modality: 'video',
    mode: 'text-to-video',
    modelId: 'happywan',
    model: happywan,
    prompt: 'Ocean waves at dawn',
    parameters: { duration: 5, resolution: '720p', ratio: '16:9' },
    inputs: [],
  });

  await adapter.submitTask(testCtx, {
    jobId: 'job-seedance26-default',
    modality: 'video',
    mode: 'text-to-video',
    modelId: 'doubao-seedance-2-6-261215',
    model: seedance26,
    prompt: 'City skyline timelapse',
    parameters: { duration: 5, resolution: '720p', ratio: '16:9', generate_audio: true },
    inputs: [],
  });

  await adapter.submitTask(testCtx, {
    jobId: 'job-magi2-default',
    modality: 'video',
    mode: 'text-to-video',
    modelId: 'magi-2',
    model: magi2,
    prompt: 'Mountain fog rolling',
    parameters: { duration: 5, resolution: '1080p', ratio: '16:9' },
    inputs: [],
  });

  await adapter.submitTask(testCtx, {
    jobId: 'job-happywan-auto-ref-video',
    modality: 'video',
    mode: 'text-to-video',
    modelId: 'happywan',
    model: happywan,
    prompt: 'Continue motion from reference clip',
    parameters: { duration: -1, resolution: '720p', ratio: '16:9', videos: [{ asset_id: 'vid_ref_1' }] },
    inputs: [],
  });

  assert.deepEqual(bodies, [
    { duration: 5, resolution: '720p', ratio: '16:9', model: 'happywan', prompt: 'Ocean waves at dawn' },
    { duration: 5, resolution: '720p', ratio: '16:9', generate_audio: true, model: 'doubao-seedance-2-6-261215', prompt: 'City skyline timelapse' },
    { duration: 5, resolution: '1080p', ratio: '16:9', model: 'magi-2', prompt: 'Mountain fog rolling' },
    { duration: -1, resolution: '720p', ratio: '16:9', videos: [{ asset_id: 'vid_ref_1' }], model: 'happywan', prompt: 'Continue motion from reference clip' },
  ]);
});
