import { projectMediaUrl } from '../../public-site.ts';
import { randomUUID } from 'node:crypto';
import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Pool } from 'pg';
import { z } from 'zod';
import { cloudPrefix } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { digest as hash } from '../../auth/amr.ts';
import { resolveSessionSecret, type CloudEnv } from '../../auth/session.ts';
import { file } from '../assets/media.ts';
import { body, digest, name, router, transaction } from '../projects/common.ts';
import { failed, reserve, type Enqueue, type Services, type Ticket } from './jobs.ts';
import { type Draft, addRun, binding, draftSchema, initial, isUnfinishedImport, mediaUrl, reference, samples, save, session, sessions, source, validDraft } from './store.ts';
import { startQueue } from './worker.ts';
import type { production } from './production.ts';
import { build } from './workflow.ts';

const cast = z.strictObject({
  name: name.optional(), description: z.string().trim().min(1).max(8192), styleHint: z.string().max(4096).optional(),
  imageModel: name.default('nano-banana-3'), aspectRatio: z.enum(['9:16','16:9','1:1','3:4','4:3']).optional(),
});
const action = binding.extend({
  draft: draftSchema.optional(), videoModel: name.optional(), index: z.int().positive().optional(),
  note: z.string().max(300).optional(), suggestionId: name.optional(), customDirection: z.string().max(8192).optional(),
  targetStyle: name.optional(), shotCount: z.union([z.literal('auto'), z.int().min(1).max(300)]).optional(),
  aspectRatio: z.enum(['9:16','16:9','1:1']).optional(), useCustomOnly: z.boolean().optional(),
  videoModelMode: z.enum(['auto','fixed']).optional(), directorPass: z.boolean().optional(),
});
const suggestions = z.object({ runId: name.optional(), excludeTitles: z.array(name).max(20).optional(),
  preferenceHint: z.string().max(8192).optional() });

function productionQueue(db: Pool, { env }: Pick<NodeJS.Process, 'env'>, publish?: Services['publishFailure']): Enqueue {
  if (!env.REDIS_URL || !env.DATABASE_URL) return async () => { throw new Error('Adapt queue unavailable'); };
  const queue = startQueue(db, env, undefined, undefined, publish);
  process.once('SIGTERM', () => queue.close());
  return queue.enqueue;
}

export function adapt(db: Pool, enqueue?: Enqueue, filming?: ReturnType<typeof production>,
  directorAvailable = false, platformImport = false, publish?: Services['publishFailure']) {
  const submitJob = enqueue ?? productionQueue(db, process, publish);
  const app = router();
  const studio = router();
  const prefix = (c: Context<CloudEnv>) => c.get('publicPagePrefix') ?? '';
  function mapDraft(c: Context<CloudEnv>, draft: Draft, inbound = false) {
    if (!prefix(c) || !draft.characters) return draft;
    return { ...draft, characters: draft.characters.map(member => member.photoUrl
      ? { ...member, photoUrl: projectMediaUrl(member.photoUrl, prefix(c), inbound) }
      : member) };
  }
  function publicDetail(c: Context<CloudEnv>, detail: NonNullable<Awaited<ReturnType<typeof session>>>['detail']) {
    const { analysis, draft } = detail;
    return {
      ...detail, draft: draft && mapDraft(c, draft),
      analysis: { ...analysis, directorAvailable, ...(typeof analysis.contactSheetUrl === 'string' && {
        contactSheetUrl: projectMediaUrl(analysis.contactSheetUrl, prefix(c)),
      }) },
    };
  }
  const ws = (c: Context<CloudEnv>) => c.get('actor').workspaceId;
  const cookie = (c: Context<CloudEnv>) => resolveSessionSecret(c)!;
  // Do not share a pending import or its cached result across workspace members.
  const platformScope = (c: Context<CloudEnv>) => platformImport
    ? 'platform:' + hash(JSON.stringify([ws(c), c.get('actor').memberId])) + ':' : undefined;
  app.use('*', bodyLimit({ maxSize: 1024 ** 2 }));
  app.use('*', async (c, next) => {
    if (c.req.query('workspaceId') && c.req.query('workspaceId') !== ws(c)) return c.body(null, 403);
    if (!['GET','HEAD'].includes(c.req.method)) {
      if (!c.get('actor').writable || !cookie(c)) return c.body(null, 403);
      if (c.req.raw.body && c.req.header('content-type')?.split(';')[0].trim() !== 'application/json') {
        return c.body(null, 415);
      }
    }
    await next();
  });

  async function submit(c: Context<CloudEnv>, ticket: Ticket) {
    try {
      await submitJob(ticket);
    } catch {
      await failed(db, ticket, undefined, undefined, publish);
      return c.json({ error: 'queue_unavailable' }, 503);
    }
    return accepted(c, ticket);
  }

  function accepted(c: Context<CloudEnv>, ticket: Pick<Ticket, 'jobId' | 'analysisId' | 'runId' | 'kind'> & { input?: Ticket['input'] }) {
    const { jobId, analysisId, runId, kind } = ticket;
    const statusUrl = prefix(c) + cloudPrefix + '/generation/jobs/' + jobId;
    c.header('Location', statusUrl);
    return c.json({ jobId, dagRunId: jobId, statusUrl, status: 'queued', kind, analysisId, runId,
      ...(kind === 'adapt_cast_generate' && {
        itemId: 'cast-' + jobId, modelUsed: ticket.input?.imageModel, description: ticket.input?.description,
      }) }, 202);
  }

  app.get('/capabilities', c => {
    c.header('Cache-Control', 'private, no-store');
    return c.json({ ytDlp: platformImport, platformImport, directMp4Url: true, s3DirectUpload: true, asyncJobs: true });
  });
  app.get('/samples', c => c.json({ samples }));
  app.get('/sample-media/:id/:kind', c => {
    const { id, kind } = c.req.param();
    const sample = samples.find(s => s.id === id);
    if (!sample || !['cover','video'].includes(kind)) return c.notFound();
    return c.redirect(kind === 'cover' ? sample.coverUrl : sample.videoUrl);
  });
  app.get('/library', async c => {
    const { rows } = await db.query(`SELECT material_id AS id,name FROM tv_materials
      WHERE workspace_id=$1 AND material_id LIKE 'cast-%' AND strpos(lower(name),lower($2))>0
        AND ($3::text IS NULL OR material_id=$3) ORDER BY name,material_id`,
      [ws(c), c.req.query('q') ?? '', c.req.query('itemId') ?? null]);
    const items = rows.map(item => ({ ...item, kind: 'character', source: 'user', prompt: '', materialId: item.id,
      imageUrl: prefix(c) + cloudPrefix + '/remake/library/' + encodeURIComponent(item.id) + '/image' }));
    return c.json({ items, total: items.length });
  });
  app.get('/library/:itemId/image', async c => {
    const { rows } = await db.query(`SELECT blob_sha256 FROM tv_materials WHERE workspace_id=$1
      AND material_id=$2 AND material_id LIKE 'cast-%'`, [ws(c), c.req.param('itemId')]);
    return file(c, db, rows[0]);
  });
  app.post('/cast/generate', async c => {
    const input = await body(c, cast);
    return submit(c, await transaction(db, tx => reserve(tx, c.get('actor'), cookie(c), { kind: 'adapt_cast_generate', input })));
  });

  studio.get('/sessions', async c => c.json({
    sessions: (await sessions(db, ws(c), undefined, c.get('actor'))).filter(row => !isUnfinishedImport(row.status)),
  }));
  studio.post('/lookup', async c => {
    const input = await body(c, z.union([reference, z.strictObject({ sourceKey: name })]));
    const scope = platformScope(c);
    const key = 'sourceKey' in input ? input.sourceKey : (await source(input, scope))?.key;
    if (key?.startsWith('platform:') && (!scope || !key.startsWith(scope))) return c.json({ match: null }, 404);
    if (!key) return c.json({ code: 'EXTERNAL_SITE_UNSUPPORTED' }, 422);
    const match = (await sessions(db, ws(c), key, c.get('actor'))).find(row => !isUnfinishedImport(row.status));
    return match ? c.json({ match }) : c.json({ match: null }, 404);
  });
  studio.post('/analyze', async c => {
    const input = await body(c, reference);
    const ref = await source(input, platformScope(c));
    if (!ref) return input.sampleId ? c.notFound() : c.json({ code: 'EXTERNAL_SITE_UNSUPPORTED' }, 422);
    const actor = c.get('actor');
    const workspace = actor.workspaceId;
    const result = await transaction(db, async tx => {
      // 0008 indexes sources by ID only. Serialize simultaneous first submissions per workspace and fingerprint.
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))', [workspace, ref.key]);
      if (!input.force) {
        const [hit] = await sessions(tx, workspace, ref.key, actor);
        if (hit && !['failed','cancelled'].includes(hit.status)) {
          const existing = await session(tx, workspace, hit.analysisId, hit.latestRunId, false, actor);
          if (existing?.doc.analysisJobId) {
            const jobId = existing.doc.analysisJobId;
            const { rows: [job] } = await tx.query('SELECT status FROM tv_jobs WHERE workspace_id=$1 AND job_id=$2',
              [workspace, jobId]);
            if (job?.status === 'succeeded') return { cached: existing.detail };
            if (job && ['queued','running'].includes(job.status)) {
              return { pending: { jobId, analysisId: hit.analysisId, runId: hit.latestRunId, kind: 'adapt_analyze' as const } };
            }
          } else if (existing) return { cached: existing.detail };
        }
      }
      if (ref.sha && !(await tx.query('SELECT 1 FROM tv_workspace_blobs WHERE workspace_id=$1 AND sha256=$2 FOR KEY SHARE',
        [workspace, ref.sha])).rowCount) return;
      const analysisId = randomUUID();
      const doc = initial(analysisId, ref, { ownerMemberId: actor.memberId, visibility: 'private' });
      await tx.query(`INSERT INTO tv_adapt_sources(workspace_id,source_id,blob_sha256,source_kind,source_key,source_text)
        VALUES ($1,$2,$3,$4,$5,$6)`, [workspace, analysisId, ref.sha, ref.kind, ref.key, JSON.stringify(doc)]);
      const ticket = await reserve(tx, actor, cookie(c), { kind: 'adapt_analyze', analysisId,
        input: { locale: input.locale, startSec: input.startSec, endSec: input.endSec }, ref: { sha: ref.sha, videoUrl: ref.videoUrl } });
      doc.analysisJobId = ticket.jobId;
      ticket.runId = await addRun(tx, workspace, doc);
      return { ticket };
    });
    if (!result) return c.notFound();
    if (result.pending) return accepted(c, result.pending);
    if (result.cached) return c.json({ ...publicDetail(c, result.cached), reused: true });
    return submit(c, result.ticket);
  });

  studio.get('/:analysisId', async c => {
    const state = await session(db, ws(c), c.req.param('analysisId'), c.req.query('runId'), false, c.get('actor'));
    if (state && isUnfinishedImport(state.row.status)) {
      return c.json({ code: 'ADAPT_ANALYSIS_FAILED' }, 409);
    }
    return state ? c.json(publicDetail(c, state.detail)) : c.notFound();
  });
  studio.get('/:analysisId/runs/:runId/proposals/:jobId', async c => {
    const { analysisId, runId, jobId } = c.req.param();
    const state = await session(db, ws(c), analysisId, runId, false, c.get('actor'));
    const result = state?.doc.runs[runId]?.proposals?.find(p => p.jobId === jobId);
    c.header('Cache-Control', 'private, no-store');
    return result ? c.json({ analysisId, runId, ...result }) : c.notFound();
  });
  studio.post('/:analysisId/runs/:runId/duplicate', async c => transaction(db, async tx => {
    const { analysisId, runId } = c.req.param();
    const state = await session(tx, ws(c), analysisId, runId, true, c.get('actor'));
    if (!state) return c.notFound();
    if (state.access !== 'writable') return c.json({ error: 'forbidden' }, 403);
    if (!state.detail.draft) return c.json({ error: 'draft_required' }, 409);
    const id = await addRun(tx, ws(c), state.doc, state.detail.draft);
    return c.json({ runId: id, draft: mapDraft(c, state.doc.runs[id].draft!) }, 201);
  }));
  studio.patch('/:analysisId/draft', async c => {
    const analysisId = c.req.param('analysisId');
    const input = mapDraft(c, await body(c, draftSchema), true);
    return transaction(db, async tx => {
      const state = await session(tx, ws(c), analysisId, input.runId, true, c.get('actor'));
      if (!state) return c.notFound();
      if (state.access !== 'writable') return c.json({ error: 'forbidden' }, 403);
      const { doc, detail } = state;
      const runId = detail.activeRunId;
      if (!await validDraft(tx, ws(c), doc, runId, input)) return c.notFound();
      if (detail.workflow) return c.json({ error: 'duplicate_built_run' }, 409);
      const revision = detail.draft?.revision ?? 0;
      if (input.revision !== undefined && input.revision !== revision) return c.json({ error: 'stale_draft' }, 409);
      const draft = { ...input, runId, revision: revision + 1 };
      doc.runs[runId] = { draft };
      await save(tx, ws(c), doc);
      await tx.query("UPDATE tv_adapt_runs SET status='drafted' WHERE workspace_id=$1 AND run_id=$2", [ws(c), runId]);
      return c.json({ draft: mapDraft(c, draft) });
    });
  });
  studio.get('/:analysisId/media/:filename', async c => {
    const { analysisId, filename } = c.req.param();
    const state = await session(db, ws(c), analysisId, undefined, false, c.get('actor'));
    if (!state || !Object.hasOwn(state.doc.media, filename)) return c.notFound();
    return file(c, db, { blob_sha256: state.doc.media[filename] });
  });
  studio.post('/:analysisId/upload-cast', async c => {
    const { blobSha256, name: title } = await body(c, z.strictObject({ blobSha256: digest, name: name.optional() }));
    const id = c.req.param('analysisId');
    return transaction(db, async tx => {
      const state = await session(tx, ws(c), id, undefined, true, c.get('actor'));
      if (!state) return c.notFound();
      if (state.access !== 'writable') return c.json({ error: 'forbidden' }, 403);
      const itemId = 'cast-' + randomUUID();
      const bound = await tx.query(`INSERT INTO tv_materials(workspace_id,material_id,blob_sha256,name)
        SELECT workspace_id,$2,sha256,$4 FROM tv_workspace_blobs WHERE workspace_id=$1 AND sha256=$3`,
        [ws(c), itemId, blobSha256, title ?? 'Cast']);
      if (!bound.rowCount) return c.notFound();
      state.doc.media[itemId] = blobSha256;
      await save(tx, ws(c), state.doc);
      return c.json({ photoUrl: prefix(c) + mediaUrl(id, itemId), libraryItemId: itemId }, 201);
    });
  });

  for (const [path, kind] of [
    ['/draft-script','adapt_draft_script'], ['/:analysisId/regenerate-suggestions','adapt_regenerate_suggestions'],
    ['/replan','adapt_replan'], ['/revise-shot','adapt_revise_shot'],
  ] as const) {
    studio.post(path, async c => {
      const input = kind === 'adapt_regenerate_suggestions'
        ? { ...await body(c, suggestions), analysisId: c.req.param('analysisId')! }
        : await body(c, action);
      const { analysisId } = input;
      const ticket = await transaction(db, async tx => {
        const state = await session(tx, ws(c), analysisId, input.runId, true, c.get('actor'));
        if (!state) return;
        if (state.access !== 'writable') return 'forbidden' as const;
        if (isUnfinishedImport(state.row.status)) return 'conflict' as const;
        const { doc, detail } = state;
        let runId = detail.activeRunId;
        if ('draft' in input && input.draft) {
          input.draft = mapDraft(c, input.draft, true);
          if (!await validDraft(tx, ws(c), doc, runId, input.draft)) return;
          if (input.draft.revision !== undefined && input.draft.revision !== detail.draft?.revision) return 'conflict';
        }
        if (detail.workflow && kind !== 'adapt_regenerate_suggestions' && kind !== 'adapt_revise_shot' &&
            !(kind === 'adapt_draft_script' && !input.runId)) return 'conflict';
        if (kind === 'adapt_revise_shot' && (!('index' in input) || !detail.draft?.shots?.some(s => s.index === input.index))) return;
        if (kind === 'adapt_draft_script' && !input.runId && detail.draft) runId = await addRun(tx, ws(c), doc);
        return reserve(tx, c.get('actor'), cookie(c), { kind, analysisId, runId, input,
          revision: doc.runs[runId]?.draft?.revision ?? 0 });
      });
      if (ticket === 'forbidden') return c.json({ error: 'forbidden' }, 403);
      if (ticket === 'conflict') return c.json({ error: 'draft_conflict' }, 409);
      return ticket ? submit(c, ticket) : c.notFound();
    });
  }
  studio.post('/build-workflow', async c => {
    const input = await body(c, action);
    return transaction(db, async tx => {
      const state = await session(tx, ws(c), input.analysisId, input.runId, true, c.get('actor'));
      if (!state) return c.notFound();
      if (state.access !== 'writable') return c.json({ error: 'forbidden' }, 403);
      const { doc, detail } = state;
      const draft = input.draft ? mapDraft(c, input.draft, true) : detail.draft;
      if (!draft?.shots?.length) return c.json({ error: 'draft_required' }, 409);
      if (!await validDraft(tx, ws(c), doc, detail.activeRunId, draft)) return c.notFound();
      if (draft.revision !== undefined && draft.revision !== detail.draft?.revision) return c.json({ error: 'stale_draft' }, 409);
      if (detail.workflow) return c.json({ workflow: detail.workflow });
      const workflow = await build(tx, c.get('actor'), doc, detail.activeRunId, draft, input.videoModel);
      return c.json({ workflow }, 201);
    });
  });

  if (filming) studio.route('/', filming);
  app.route('/adapt', studio);
  // Also support the short /adapt/... mount without reviving /remake/sessions.
  app.use('*', async (c, next) => c.req.path.startsWith(cloudPrefix + '/adapt/') ? next() : c.notFound());
  app.route('/', studio);
  return app;
}
