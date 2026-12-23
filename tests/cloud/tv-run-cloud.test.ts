import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { it } from 'node:test';
import { ApiError } from '../../packages/opentv-studio/web/src/api/job-poll.ts';
import { cloudEn, cloudZh } from '../../packages/opentv-studio/web/src/i18n/cloud.ts';

// Exercise the cloud branch of runWorkflow without booting the desktop store or making requests.
const studio = new URL('../../packages/opentv-studio/web/src/', import.meta.url);
const actions = new URL('store/workflowActions.ts', studio).href;
const fixture = 'data:text/javascript,' + encodeURIComponent(`
  export { getTranslations } from '${new URL('i18n/index.ts', studio)}';
  export { executeCloudQuoteRun, resolveCloudQuoteScope } from '${new URL('store/cloudQuotePlan.ts', studio)}';
  export { resolveCloudSelectionBatch } from '${new URL('store/cloudBatchSelection.ts', studio)}';
  export { ApiError, JobCancelledError } from '${new URL('api/job-poll.ts', studio)}';
  export { api } from '${new URL('api/client.ts', studio)}';
  export const isCloud = () => true;
  export let connectedSources, timelineSources, runInputTarget, findDownstreamNodeIds, getDirectorBranches, getStaleNodeIds, isWorkflowSource,
    mediaLimitMessage, selectTextModels, trackUiClick, canvasKey, linkBilling;
`);
const client = new URL('api/client.ts', studio).href;
const environment = 'data:text/javascript,' + encodeURIComponent(`
  export const isCloud = () => true, apiFetch = (...args) => fetch(...args), cloudSignal = () => undefined,
    detectClientSurface = () => 'web', shouldSuppressServerTracking = () => true,
    recordClientDiagnosticError = () => {};
  export let seedSignedAssetUrls, exportTvAssetToWorkspaceLibrary, importWorkspaceAssetToProject,
    listWorkspaceLibraryAssets, isCrossStudioAsset, apiUrl, cloudEnabled, canvasBase, canvasDocument, createdProject,
    projectDocument, writeCloudCanvas, assetItem, cloudAssetId, signAssets, signedUrl,
    signCanvases, upload, buildAssetUrl, canUsePersonalSummary, getTrackingRequestHeaders, shouldCollectNow;
`);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL === actions) return { url: fixture, shortCircuit: true };
    if (context.parentURL === client && !specifier.endsWith('brand.ts') && !specifier.endsWith('public-base.ts')) {
      const url = ['./apiError', './job-poll', './cloudJobs'].includes(specifier)
        ? new URL(specifier + '.ts', client).href : environment;
      return { url, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { runWorkflow } = await import(actions);
const { cloudProduction } = await import(client);
hooks.deregister();

for (const [code, status, key] of [
  ['MODEL_UNPRICED', 409, 'unpriced'],
  ['INVALID_RESOLUTION', 400, 'invalidResolution'],
  ['MISSING_UPSTREAM_ASSET', 400, 'missingUpstreamAsset'],
  ['INSUFFICIENT_BALANCE', 402, 'insufficientBalance'],
  ['INVALID_GRAPH', 422, 'invalidGraph'],
  ['QUOTE_CHANGED', 409, 'changed'],
  ['REVISION_CONFLICT', 409, 'changed'],
  ['UNKNOWN_CONFLICT', 409, 'failed'],
  ['UNKNOWN_ERROR', 400, 'failed'],
  ['UNKNOWN_ERROR', 503, 'busy'],
  ['MEDIA_UNAVAILABLE', 503, 'busy'],
] as const) {
  it(`runCloud displays localized copy for ${code} (${status}) without exposing provider text`, async t => {
    let confirm = false;
    const transport = t.mock.method(globalThis, 'fetch', async (path: string) =>
      path.includes('/generation/jobs?') ? Response.json([]) :
      confirm && !path.endsWith('/confirm')
        ? Response.json({ quoteId: 'quote', baselineCost: '10', retakeCap: '2' })
        : Response.json({ error: code, message: 'Private provider detail' }, { status }));
    for (const [locale, copy] of [['zh-CN', cloudZh], ['en-US', cloudEn]] as const) {
      const toasts: string[][] = [];
      const state = {
        locale, jobs: [], requestConfirmation: async () => true,
        getActiveCanvas: () => ({ projectId: 'p', id: 'c', edges: [], nodes: [{ id: 'node', type: 'video', data: { model: 'happywan' } }] }),
        pushToast: (...args: string[]) => toasts.push(args),
      };
      for (confirm of [false, true]) {
        const refreshes: unknown[][] = [];
        await runWorkflow({
          refreshRemoteCanvas: (...args: unknown[]) => refreshes.push(args),
          store: { getState: () => state }, signal: new AbortController().signal,
          prepareCanvas: async () => 'revision', stillOnCanvas: () => true, hasUnsavedChanges: () => false,
        }, {});
        const changed = key === 'changed';
        assert.deepEqual(refreshes, changed ? [['p', 'c', true]] : []);
        if (key === 'busy') {
          assert.equal(toasts.length, 1);
          const [[message, tone]] = toasts.splice(0);
          if (confirm) assert.equal(message, copy.confirmUncertain);
          else assert.match(message, /busy|繁忙/);
          assert.equal(tone, confirm ? 'warning' : 'error');
        } else {
          assert.deepEqual(toasts.splice(0), [[key === 'unpriced' ? copy.film.unpriced : copy[key], changed ? 'warning' : 'error']]);
        }
      }
    }
    assert.equal(transport.mock.callCount(), key === 'busy' ? 8 : 6);
  });
}

for (const [code, status] of [['MODEL_UNPRICED', 409], ['INSUFFICIENT_BALANCE', 402], ['MEDIA_UNAVAILABLE', 503]] as const) {
  it(`preserves ${code} separately from the detail in Adapt quote and confirmation responses`, async t => {
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ error: code, message: 'Private provider detail' }, { status }));
    const film = cloudProduction('source', 'run');
    const batch = { model: 'm', preview: true, batchId: 'batch' };
    for (const submit of [() => film.quote(batch), () => film.confirm({ ...batch, quoteId: 'quote' })]) {
      await assert.rejects(submit, (error: unknown) =>
        error instanceof ApiError && error.code === code && error.message === 'Private provider detail');
    }
  });
}
