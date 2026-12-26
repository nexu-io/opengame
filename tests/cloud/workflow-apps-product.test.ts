import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import type { Model } from '../../shared/gateway.ts';
import { DramaClipAspectError } from '../../src/services/workflow-app-stitcher.ts';
import { authoredDramaPlan } from '../../src/services/workflow-app-drama-template.ts';
import { retryDramaSplits } from '../../shared/drama-ad-video.ts';
import { failedClipKeys, type WorkflowAppRunRecord } from '../../shared/workflow-apps.ts';
import type { AuthContext } from '../../src/contracts/auth.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import { createWorkflowAppRoutes } from '../../src/routes/workflow-apps.ts';
import { compileDramaAdPlanFallback, WorkflowAppRunner } from '../../src/services/workflow-app-runner.ts';
import { createMemoryWorkflowAppsStore } from '../../src/services/workflow-apps-store.ts';

const auth: AuthContext = {
  userId: randomUUID(), workspaceId: randomUUID(), workspaceType: 'personal', role: 'owner',
  scopes: ['assets:read', 'assets:write', 'media:generate'], authMode: 'dev', authMethod: 'session_cookie', entry: 'web',
};
const productReference = { assetId: randomUUID(), versionId: randomUUID() };
const image: Model = {
  id: 'opendesign:seedream-5.0-flash', modelId: 'seedream-5.0-flash', label: 'Seedream', provider: 'opendesign',
  modality: 'image', source: 'live', mode: 'text-to-image', supportsImageReference: true,
};
const video: Model = {
  id: 'opendesign:magi-2', modelId: 'magi-2', label: 'Magi 2', provider: 'opendesign',
  modality: 'video', source: 'live', mode: 'text-to-video', maxInputImages: 2,
  nativeOptions: { durations: [4, 5, 6, 7, 8, 9, 10], ratios: ['9:16'] },
};
const script = { title: 'Bag', script: '(1) 4s\nHost: Try this!\n(2) 4s\nGuest: So crispy!', imageModel: image.id, videoModel: video.id };
const item = { ...script, productReference };

function setup(failFirstBatch = false) {
  const store = createMemoryWorkflowAppsStore();
  const settings = {
    invalidFootage: false, actor: auth, models: [image, video], available: true,
    metadata: { modality: 'image', mimeType: 'image/jpeg', sizeBytes: 1024 },
  };
  const paidPlans: boolean[] = [];
  const jobs: Array<{ modality: unknown; prompt: string; references: unknown; output: typeof productReference }> = [];
  const runner = new WorkflowAppRunner({
    store,
    async listModels() { return settings.models; },
    async resolveProducts(actor, refs) {
      if (actor.userId !== auth.userId || actor.workspaceId !== auth.workspaceId) {
        throw new CloudError('FORBIDDEN', 'Private product photo', { status: 403 });
      }
      if (!settings.available) return [];
      return refs.map(ref => ({ ...ref, ...settings.metadata }));
    },
    llm: {
      async planDramaAd(input) {
        paidPlans.push(Boolean(input.hasProductReference));
        return compileDramaAdPlanFallback(input);
      },
    },
    mediaJobs: {
      async submitGeneration(_actor, input) {
        const output = { assetId: randomUUID(), versionId: randomUUID() };
        jobs.push({ modality: input.modality, prompt: String(input.prompt), references: input.references, output });
        if (failFirstBatch && input.modality === 'video' && jobs.length <= 6 && jobs.length !== 4) {
          return { job: { id: randomUUID(), state: 'failed', error: 'test outage' } };
        }
        return { job: { id: randomUUID(), state: 'completed', ...output } };
      },
      async getJob() { throw new Error('No pending jobs'); },
      async cancelJob() { return {}; },
    },
    readAssetBytes: async () => Buffer.from('clip'),
    stitcher: {
      async stitchDramaAd() {
        if (settings.invalidFootage) throw new DramaClipAspectError([2], '9:16');
        return { cleanStorageKey: 'clean.mp4', cleanBytes: 4, finalStorageKey: 'final.mp4', finalBytes: 4, usedFfmpeg: true };
      },
    },
  });
  // Drive one persisted stage at a time, so access can change between stages.
  runner.nudge = () => {};
  const routes = createWorkflowAppRoutes({ store, runner, getAuth: () => settings.actor });
  const post = (path = '', body: unknown = { mode: 'confirm_turnaround', items: [item] }) =>
    routes.request('/drama-ad/runs' + path, {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    });
  async function create() {
    const created = await post();
    assert.equal(created.status, 201);
    const { runs } = await created.json() as { runs: WorkflowAppRunRecord[] };
    assert.deepEqual(runs[0].input.productReference, productReference);
    return runs[0].runId;
  }
  const read = (runId: string) => store.getRun(auth, 'drama-ad', runId);
  return { post, create, read, store, runner, jobs, paidPlans, settings };
}

describe('Drama ad product photos', () => {
  it('retries only the missing part of a saved timeline as eight approved short clips, preserving the original third clip', async () => {
    const { post, runner, read, settings, jobs, paidPlans } = setup(true);
    const durations = [8, 10, 9, 9, 10];
    const original = durations.map((d, i) => `(${i + 1}) ${d}s\nHost: Show the bag.\nGuest: Pass it here!`).join('\n');
    const response = await post('', { mode: 'auto', items: [{ ...item, script: original, timingMode: 'original' }] });
    assert.equal(response.status, 201);
    const { runs } = await response.json() as { runs: WorkflowAppRunRecord[] };
    const id = runs[0].runId;
    for (let i = 0; i < 4; i++) await runner.tickOnce();
    const before = (await read(id))!;
    assert.equal(before.status, 'failed');
    assert.equal(jobs.length, 6);
    const prior = before.state.shots![2];
    assert.equal(prior.status, 'succeeded');
    const short: Model = { ...video, id: 'opendesign:short', modelId: 'short',
      nativeOptions: { durations: { values: [5, 4], default: 5 }, ratios: ['9:16'] } };
    settings.models.push(short);
    const path = '/' + id + '/shots/1/reroll';
    const retrySplits = retryDramaSplits(before, short);
    assert.deepEqual(retrySplits?.map(s => s.firstSec), [4, 5, 4, 5]);
    const payload = { videoModel: short.modelId, retryAllFailed: true, expectedFailedClips: failedClipKeys(before), retrySplits };
    assert.equal((await post(path, { ...payload, expectedFailedClips: undefined })).status, 400);
    assert.equal((await post(path, { ...payload, retrySplits: retrySplits!.slice(1) })).status, 409);
    assert.equal((await post(path, { ...payload, expectedFailedClips: ['stale'] })).status, 409);
    assert.equal((await post(path, payload)).status, 200);
    assert.equal((await post(path, payload)).status, 409);
    for (let i = 0; i < 4; i++) await runner.tickOnce();
    const final = (await read(id))!;
    assert.equal(final.status, 'succeeded', final.errorMessage ?? undefined);
    assert.deepEqual(final.state.shots!.map(s => s.durationSec), [4, 4, 5, 5, 9, 4, 5, 5, 5]);
    assert.equal(final.state.plan!.beats.length, 9);
    assert.deepEqual(final.state.shots![4], { ...prior, index: 5 });
    assert.equal(jobs.length, 14);
    assert.equal(paidPlans.length, 1);
    for (const job of jobs.slice(6)) assert.deepEqual(job.references, [
      { ...jobs[0].output, role: 'reference' }, { ...productReference, role: 'reference' },
    ]);
  });

  it('pins the product version through planning, both sheet versions, every clip, clip reroll and cloning', async () => {
    const { create, post, read, runner, jobs, paidPlans } = setup();
    const id = await create();
    await runner.tickOnce();
    await runner.tickOnce();
    assert.deepEqual(paidPlans, [true]);
    assert.equal((await read(id))?.status, 'awaiting_confirmation');
    assert.equal((await post('/' + id + '/reroll-cast', {})).status, 200);
    await runner.tickOnce();
    assert.deepEqual(jobs.map(j => [j.modality, j.references]), [
      ['image', [productReference]], ['image', [productReference]],
    ]);
    assert.equal((await post('/approve-batch', {})).status, 200);
    await runner.tickOnce();
    await runner.tickOnce();
    assert.equal((await read(id))?.status, 'succeeded');
    const refs = [{ ...jobs[1].output, role: 'reference' }, { ...productReference, role: 'reference' }];
    assert.deepEqual(jobs.slice(2).map(j => [j.modality, j.references]), [['video', refs], ['video', refs]]);
    const reroll = '/' + id + '/shots/1/reroll';
    assert.equal((await post(reroll, { videoModel: 'unsupported' })).status, 400);
    assert.equal((await post(reroll, { videoModel: video.id })).status, 200);
    await runner.tickOnce();
    await runner.tickOnce();
    assert.equal(jobs.length, 5);
    assert.deepEqual(jobs[4].references, refs);
    const clone = await post('/' + id + '/clone-variants', { count: 2 });
    assert.equal(clone.status, 201);
    const { runs } = await clone.json() as { runs: WorkflowAppRunRecord[] };
    assert.deepEqual(runs.map(r => r.input.productReference), [productReference, productReference]);
  });

  it('isolates the product to its own script in a mixed batch', async () => {
    const { post, runner, jobs, paidPlans } = setup();
    const result = await post('', { items: [script, item], mode: 'confirm_turnaround' });
    assert.equal(result.status, 201);
    for (let i = 0; i < 4; i++) await runner.tickOnce();
    assert.deepEqual(paidPlans.sort(), [false, true]);
    assert.equal(jobs.length, 2);
    assert.deepEqual(jobs.filter(j => j.references).map(j => j.references), [[productReference]]);
  });

  it('rejects raw URLs, malformed IDs, unsupported metadata or missing read access before enqueueing any script', async () => {
    const { post, settings, runner } = setup();
    const url = 'https://example.invalid/photo.jpg';
    for (const bad of [url, null, [productReference], { assetId: url, versionId: randomUUID() },
      { ...productReference, url }, { assetId: randomUUID() }]) {
      assert.equal((await post('', { items: [script, { ...item, productReference: bad }] })).status, 400);
    }
    assert.equal((await post('', { items: [script], productReference })).status, 400);
    assert.equal((await post('', { title: 'No script', productReference })).status, 400);
    const meta = settings.metadata;
    for (const bad of [{ modality: 'video' }, { mimeType: 'image/svg+xml' }, { sizeBytes: 0 }, { sizeBytes: 10 * 1024 ** 2 + 1 }]) {
      settings.metadata = { ...meta, ...bad };
      assert.equal((await post('', { items: [script, item] })).status, 400);
    }
    settings.metadata = meta;
    settings.actor = { ...auth, scopes: ['assets:write', 'media:generate'] };
    assert.equal((await post()).status, 403);
    settings.actor = { ...auth, workspaceId: randomUUID() };
    assert.equal((await post()).status, 403);
    settings.actor = auth;
    settings.available = false;
    assert.equal((await post()).status, 404);
    assert.equal(await runner.tickOnce(), false);
  });

  it('requires one editing reference and two ordinary video references within the live model limits', async () => {
    const { post, settings, runner } = setup();
    for (const models of [
      [{ ...image, supportsImageReference: false }, video],
      [image, { ...video, maxInputImages: 1 }],
      [image, { ...video, nativeOptions: { image_roles: ['first_frame', 'last_frame'] } }],
      [image, { ...video, limits: { by_modality: { image: { max_file_bytes: 100 } } } }],
      [{ ...image, limits: { allowed_mime_types: ['image/png'] } }, video],
      [video],
    ]) {
      settings.models = models;
      assert.equal((await post()).status, 400);
    }
    settings.models = [];
    assert.equal((await post()).status, 503);
    assert.equal(await runner.tickOnce(), false);
    settings.models = [image, video];
    settings.metadata.sizeBytes = 10 * 1024 ** 2;
    for (const mimeType of ['image/png', 'image/webp']) {
      settings.metadata.mimeType = mimeType;
      assert.equal((await post()).status, 201);
    }
  });

  it('checks acting teammate access for both approval paths, rerolls and variants, and rechecks before spending', async () => {
    const { create, post, runner, read, settings, jobs } = setup();
    const id = await create();
    await runner.tickOnce();
    await runner.tickOnce();
    settings.actor = { ...auth, userId: randomUUID() };
    for (const path of ['/approve-batch', '/' + id + '/confirm', '/' + id + '/reroll-cast', '/' + id + '/clone-variants']) {
      assert.equal((await post(path, {})).status, 403);
    }
    assert.equal((await read(id))?.status, 'awaiting_confirmation');
    settings.actor = auth;
    assert.equal((await post('/' + id + '/confirm', {})).status, 200);
    settings.available = false;
    await runner.tickOnce();
    assert.equal((await read(id))?.status, 'failed');
    assert.equal(jobs.length, 1);
  });

  it('stops before the LLM if access is revoked after enqueueing', async () => {
    const { create, runner, read, paidPlans, settings, jobs } = setup();
    const id = await create();
    settings.available = false;
    await runner.tickOnce();
    assert.equal((await read(id))?.status, 'failed');
    assert.equal(paidPlans.length + jobs.length, 0);
  });
});

describe('Same-origin product photo staging', () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR8kAAAAASUVORK5CYII=', 'base64');
  const maxBytes = 10 * 1024 * 1024;
  const name = '商品 1.png';
  const uploadId = randomUUID();
  const key = 'server/staging/' + uploadId;

  function fixture(actor: AuthContext | undefined, fail = false) {
    const { store, runner } = setup();
    const tickets: unknown[] = [];
    const writes: unknown[] = [];
    const aborted: string[] = [];
    const routes = createWorkflowAppRoutes({
      store, runner, getAuth: () => actor,
      assets: {
        async createUploadTicket(ctx, input) {
          assert.equal(ctx, actor);
          tickets.push(input);
          return {
            uploadId, ticketId: uploadId, purpose: 'library_asset', s3StagingKey: key,
            uploadUrl: 'https://storage.invalid/signed', method: 'PUT', headers: {}, expiresAt: '', maxBytes,
          };
        },
        async abortUploadTicket(ctx, id) {
          assert.equal(ctx, actor);
          aborted.push(id);
          return { uploadId: id, aborted: true };
        },
      },
      storage: {
        async getObjectBuffer() { throw new Error('No object reads expected'); },
        async putObject(target, bytes, type, size) {
          writes.push([target, bytes, type, size]);
          if (fail) throw new Error('private storage error at ' + target);
        },
      },
    });
    const upload = (body: BodyInit | null = new Uint8Array(png), headers: Record<string, string> = {}) =>
      routes.request('/drama-ad/product-photo', {
        method: 'POST', body,
        headers: { 'content-type': 'image/png', 'x-file-name': encodeURIComponent(name), ...headers },
      });
    return { upload, tickets, writes, aborted };
  }

  it('creates a fresh server-owned ticket and exposes only its confirmation IDs to an editor', async () => {
    const { upload, tickets, writes, aborted } = fixture({ ...auth, role: 'editor', scopes: ['assets:write'] });
    const res = await upload(undefined, { 'x-request-id': 'untrusted', 'x-s3-key': 'untrusted' });
    assert.equal(res.status, 201);
    const data = await res.json() as { requestId: string };
    assert.match(data.requestId, /^[a-f0-9-]{36}$/);
    assert.deepEqual(data, { uploadId, requestId: data.requestId });
    assert.deepEqual(tickets, [{
      purpose: 'library_asset', filename: name, mimeType: 'image/png', expectedModality: 'image',
      sizeBytes: png.length, requestId: data.requestId,
    }]);
    assert.deepEqual(writes, [[key, png, 'image/png', png.length]]);
    assert.deepEqual(aborted, []);
  });

  it('requires a signed-in editor with asset write scope', async () => {
    assert.equal((await fixture(undefined).upload()).status, 401);
    assert.equal((await fixture({ ...auth, role: 'viewer' }).upload()).status, 403);
    assert.equal((await fixture({ ...auth, scopes: ['assets:read'] }).upload()).status, 403);
  });

  it('rejects mismatched bytes, unsafe filenames and oversized bodies before issuing a ticket', async () => {
    const { upload, tickets, writes } = fixture(auth);
    assert.equal((await upload(null)).status, 400);
    assert.equal((await upload(undefined, { 'content-type': 'image/jpeg' })).status, 400);
    assert.equal((await upload(undefined, { 'content-type': 'image/svg+xml' })).status, 415);
    assert.equal((await upload('https://storage.invalid/private')).status, 400);
    for (const filename of ['', '%zz', '..%2Funsafe.png']) {
      assert.equal((await upload(undefined, { 'x-file-name': filename })).status, 400);
    }
    assert.equal((await upload(undefined, { 'content-length': String(maxBytes + 1) })).status, 413);
    const bytes = new Uint8Array(maxBytes + 1);
    bytes.set(png);
    assert.equal((await upload(bytes)).status, 413);
    assert.equal((await upload(bytes, { 'content-length': '8' })).status, 413);
    assert.equal(tickets.length + writes.length, 0);
    assert.equal((await upload(bytes.subarray(0, maxBytes))).status, 201);
  });

  it('aborts the ticket and keeps storage details private on a failed write', async () => {
    const { upload, aborted } = fixture(auth, true);
    const res = await upload();
    assert.equal(res.status, 503);
    assert.deepEqual(aborted, [uploadId]);
    assert.ok(!(await res.text()).includes(key));
  });
});

// Independent source fixture from commerce-dialogue/example.txt.
const originalSample = `
女孩：哎你干啥！我刚买的！

外星人：给你升级一下地球补给。春小胖山药片。

女孩：你一个外星人还懂山药片？

外星人：我研究过。你们地球人吃到这个表情都一样。

外星人：确认了眼睛变大。嘴角上扬。手开始抓第一片。

女孩：山药片裹得是真厚。
外星人：咸里带一点回甜。

外星人：整根山药切出来的，每一片都裹得实在。山药是实的，片是脆的。一口下去先酥后香，越嚼越香真上头。

画外女孩：这山药片是脆的，压下去咔嚓响。掰开才知道里头是实的。山药给足，芝麻提味。酥香、清甜，越嚼越香。

女孩：越嚼越香是真的。行了，知道你懂了，多少钱？
外星人：39块9。

外星人：五种口味，一袋380克。五种口味三斤多。89块9全给你。

女孩：你干嘛？
外星人：带回母星继续研究。
`.trim();

describe('Original commerce-dialogue template in the Studio runner', () => {
  it('reuses the approved plan for an exact match alone, never the paid footage or the source-specific edit list', async () => {
    const { post, runner, read, jobs, paidPlans } = setup();
    const source = originalSample.replace(/\n+/g, '\n');
    const sample = (await authoredDramaPlan(source))!;
    assert.equal(sample.templateId, 'commerce-dialogue/yam-v1');
    assert.equal(await authoredDramaPlan(source, '换一个场景'), undefined);
    assert.equal(await authoredDramaPlan(source.replace('39块9', '38块9')), undefined);
    assert.equal(await authoredDramaPlan('总时长：52秒\n' + source), undefined);
    // Golden SHA of the ZIP director's cast and six complete compile_video prompts.
    const prompts = [sample.turnaroundPrompt, ...sample.beats.map(b => b.visualPrompt)];
    assert.equal(createHash('sha256').update(JSON.stringify(prompts)).digest('hex'),
      '6a9f126abbc5790a648a41c575df4a7ed064039008a5a6a714c5d642737f40cb');
    assert.deepEqual(sample.beats.map(b => b.durationSec), [9, 9, 8, 9, 10, 10]);
    assert.deepEqual(sample.beats[0].lines?.map(l => l.startSec), [0.06, 2.12, 6.05]);
    assert.equal(sample.beats.flatMap(b => b.lines!).map(l => l.text).join(''),
      source.split('\n').map(turn => turn.split('：')[1]).join(''));
    const response = await post('', { mode: 'auto', items: [{ ...item, script: source }] });
    assert.equal(response.status, 201);
    const { runs } = await response.json() as { runs: WorkflowAppRunRecord[] };
    for (let i = 0; i < 5; i++) await runner.tickOnce();
    const run = (await read(runs[0].runId))!;
    assert.equal(run.status, 'succeeded', run.errorMessage ?? undefined);
    assert.deepEqual(paidPlans, []);
    assert.equal(jobs.length, 7);
    assert.equal(jobs[0].modality, 'image');
    assert.match(jobs[0].prompt, /橙色发夹/);
    assert.deepEqual(jobs[0].references, [productReference]);
    assert.deepEqual(jobs.slice(1).map(job => job.prompt), prompts.slice(1));
    for (const job of jobs.slice(1)) assert.deepEqual(job.references, [{ ...jobs[0].output, role: 'reference' }]);
    const [a, b, c, d, e, f] = jobs.slice(1);
    assert.deepEqual(jobs.slice(1).map(j => (j.references as unknown[]).length), [1, 1, 1, 1, 1, 1]);
    assert.match(a.prompt, /0–2秒.*牛皮纸零食.*2–6秒.*翠绿/);
    assert.doesNotMatch(a.prompt, /图2|五色|五个不同颜色/);
    assert.doesNotMatch(b.prompt, /图2/);
    assert.match(c.prompt, /从桌上的一整根带皮山药/);
    assert.match(d.prompt, /胡桃木餐桌/);
    assert.match(d.prompt, /5.65秒 画外女孩/);
    assert.match(e.prompt, /0.08秒 画外女孩/);
    assert.match(f.prompt, /蓝、红、黄、棕、绿/);
  });

  it('retains the six original scenes and never submits split clips on a 4/5s model', async () => {
    const { post, runner, read, settings, jobs } = setup();
    settings.models = [image, { ...video, nativeOptions: { durations: [4, 5], ratios: ['9:16'] } }];
    const response = await post('', { mode: 'auto', items: [{ ...item, script: originalSample }] });
    const { runs } = await response.json() as { runs: WorkflowAppRunRecord[] };
    for (let i = 0; i < 5; i++) await runner.tickOnce();
    const run = (await read(runs[0].runId))!;
    assert.equal(run.status, 'failed');
    assert.equal(jobs.length, 0);
    assert.deepEqual(run.state.shots?.map(s => s.durationSec), [9, 9, 8, 9, 10, 10]);
    assert.equal(retryDramaSplits(run, settings.models[1]), undefined);
  });

  it('reopens only invalid footage, retains its original receipt and never charges a replacement automatically', async () => {
    const { post, runner, read, settings, jobs } = setup();
    settings.invalidFootage = true;
    const response = await post('', { mode: 'auto', items: [item] });
    const { runs } = await response.json() as { runs: WorkflowAppRunRecord[] };
    const id = runs[0].runId;
    for (let i = 0; i < 5; i++) await runner.tickOnce();
    const failed = (await read(id))!;
    assert.equal(failed.currentStep, 'shots');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.state.shots![1].stage, 'invalid_output');
    assert.match(failed.errorMessage ?? '', /Clip 02.*9:16/);
    assert.ok(failed.state.shots![1].mediaJobId);
    assert.equal(failed.state.shots![0].status, 'succeeded');
    assert.equal(jobs.length, 3);
    settings.invalidFootage = false;
    assert.equal((await post('/' + id + '/shots/2/reroll', { videoModel: video.id })).status, 200);
    await runner.tickOnce();
    await runner.tickOnce();
    const final = (await read(id))!;
    assert.equal(final.status, 'succeeded', final.errorMessage ?? undefined);
    assert.deepEqual(final.state.shots![0], failed.state.shots![0]);
    assert.equal(jobs.length, 4);
  });
});
