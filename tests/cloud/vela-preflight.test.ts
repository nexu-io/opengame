import assert from 'node:assert/strict';
import { it } from 'node:test';
import { serializeJob } from '../../src/entrypoints/media-job-response.ts';
import { GatewayError, type GatewaySubmitInput } from '../../src/services/model-gateway.ts';
import { OpenDesignModelGateway } from '../../src/services/opendesign-adapter.ts';
import { createVelaCloudClient } from '../../src/services/vela-cloud-client.ts';
import { processMediaGenerateJob } from '../../src/workers/media-generate.ts';
import { TerminalMediaJobError } from '../../src/workers/media-job-failure.ts';
import { FakeLibraryFileStore } from './fake-library-store.ts';
import { createStatefulJobDb, JID, makeJobRow, SILENT_LOGGER, WID } from './media-queue-test-helpers.ts';

const options = {
  apiUrl: 'https://media.example.test', linkUrl: 'https://link.example.test',
  consoleUrl: 'https://account.example.test/cloud',
  fetcher: async (): Promise<Response> => assert.fail('Unexpected direct HTTP call'),
};
const ctx = {
  workspaceId: WID, externalWorkspaceId: 'team&billing=other',
  amrWorkspaceMemberId: 'member', amrWorkspaceRole: 'member', idempotencyKey: 'stable',
} as const;
const input: GatewaySubmitInput = {
  jobId: JID, modality: 'image', modelId: 'image', mode: 'text-to-image', prompt: 'private prompt',
  parameters: { resolution: '4K' }, inputs: [], requireSignupGrant: true,
};

it('prefers one SDK preflight, preserving actor, grant, validated payload order and submit-only key', async () => {
  const calls: string[] = [];
  const factory = createVelaCloudClient({
    ...options, timeoutMs: 4000,
    headers: actor => ({ 'x-internal-token': 'fixture', 'x-vela-workspace-id': String(actor.externalWorkspaceId) }),
  }, config => {
    assert.equal(config.consoleUrl, options.consoleUrl);
    assert.equal(config.auth.headers['x-vela-workspace-id'], ctx.externalWorkspaceId);
    assert.equal(typeof config.onPreflight, 'function');
    return {
      async prepare() { assert.fail('Duplicate prepare'); },
      async preflight({ operation, request }, controls) {
        calls.push(operation);
        assert.equal(controls?.headers['x-vela-require-signup-grant'], 'true');
        assert.ok(!Object.hasOwn(controls!, 'idempotencyKey'));
        return { ok: true, prepared: { operation, request: { model: request.model, ...request }, rule_version: 'v1' } };
      },
      async submitPrepared(prepared, controls) {
        calls.push('submit');
        assert.equal(controls.idempotencyKey, 'stable');
        assert.equal(controls.headers['x-vela-require-signup-grant'], 'true');
        assert.equal(JSON.stringify(prepared.request), '{"resolution":"4K","model":"image","prompt":"private prompt"}');
        return { taskId: 'accepted' };
      },
    };
  });
  const gateway = new OpenDesignModelGateway({ ...options, velaClient: factory });
  assert.deepEqual(await gateway.submitTask(ctx, input), { remoteTaskId: 'accepted' });
  assert.deepEqual(calls, ['images.generations', 'submit']);
});

for (const action of ['upgrade', 'topup'] as const) {
  it(`persists safe ${action} guidance through the worker without switching models or submitting`, async () => {
    const code = action === 'upgrade' ? 'signup_grant_restricted' : 'insufficient_balance';
    const candidate = { model: 'image', parameters: { resolution: '1K' }, provisional: false };
    const alternatives: Array<{ model: string; parameters: Record<string, string>; provisional: boolean; prompt?: string }> = action === 'upgrade' ? [
      { ...candidate, prompt: 'private prompt' },
      { model: 'unsafe', parameters: { token: 'private_token' }, provisional: false },
      { model: 'image', parameters: { quality: 'https://untrusted.invalid' }, provisional: false },
    ] : [];
    const calls: string[] = [];
    const gateway = new OpenDesignModelGateway({
      ...options,
      velaClient: () => ({
        guidanceFor: () => ({
          action, upgradeUrl: 'https://account.example.test/pricing/',
          ...(action === 'topup' ? { rechargeUrl: 'https://account.example.test/cloud/dashboard?workspaceId=team%26billing%3Dother&billing=recharge' } : {}),
        }),
        async preflight(envelope) {
          calls.push(envelope.operation);
          return { ok: false, code, action, alternatives, guidance: { upgradeUrl: 'https://untrusted.invalid' } };
        },
        async prepare() { assert.fail('Unexpected prepare'); },
        async submitPrepared() { calls.push('submit'); return { taskId: 'unexpected' }; },
      }),
    });
    const row = makeJobRow({ inputPayload: { ...input, ...ctx, assetName: 'Image', caller: 'own_agent' } });
    await assert.rejects(processMediaGenerateJob({
      db: createStatefulJobDb({ row }), storage: {} as never,
      library: new FakeLibraryFileStore(),
      eventBus: { publish: async () => 1, subscribe: async () => async () => {} },
      workerId: 'preflight-worker', logger: SILENT_LOGGER,
      gateway,
    }, 'generate_media', { jobId: JID, workspaceId: WID }), (err: unknown) => {
      assert.ok(err instanceof TerminalMediaJobError);
      assert.equal(err.rejected, true);
      assert.ok(err.cause instanceof GatewayError);
      assert.equal(err.cause.preflight?.action, action);
      assert.equal(err.cause.retryable, false);
      return true;
    });
    assert.deepEqual(calls, ['images.generations']);
    assert.equal(row.state, 'failed');
    assert.equal(row.remoteId, null);
    assert.deepEqual(row.inputPayload.parameters, { resolution: '4K' });
    const job = serializeJob(row as Parameters<typeof serializeJob>[0]);
    assert.equal(job.retryable, false);
    assert.equal(job.upgradeUrl, 'https://account.example.test/pricing/');
    assert.equal(job.topupUrl, action === 'topup'
      ? 'https://account.example.test/cloud/dashboard?workspaceId=team%26billing%3Dother&billing=recharge' : undefined);
    assert.deepEqual(job.alternatives, action === 'upgrade' ? [candidate] : []);
    assert.deepEqual(job.preflight, row.resultJson?.preflight);
    assert.doesNotMatch(JSON.stringify([row.resultJson, row.errorMessage]), /private|untrusted/);
  });
}

it('fails closed on a changed preflight payload even if the legacy prepare method could succeed', async () => {
  const calls: string[] = [];
  const gateway = new OpenDesignModelGateway({
    ...options,
    velaClient: () => ({
      async preflight(envelope) {
        calls.push('preflight');
        return { ok: true, prepared: { ...envelope, request: { ...envelope.request, resolution: '1K' }, rule_version: 'v2' } };
      },
      async prepare(envelope) { calls.push('prepare'); return { ...envelope, rule_version: 'v1' }; },
      async submitPrepared() { calls.push('submit'); return { taskId: 'unexpected' }; },
    }),
  });
  await assert.rejects(gateway.submitTask(ctx, input), { status: 502 });
  assert.deepEqual(calls, ['preflight']);
});
