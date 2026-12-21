import { setTimeout as delay } from 'node:timers/promises';
import { Queue, QueueEvents, Worker } from 'bullmq';
import type { Pool } from 'pg';
import { z } from 'zod';
import { standaloneApiPrefix } from '../../../../../../packages/opentv-shared/api-prefix.ts';
import type { WorkspaceActor } from '../../../../../../packages/opentv-shared/cloud-contracts.ts';
import { amr } from '../../auth/amr.ts';
import { redis } from '../../runtime.ts';
import { blobKey } from '../../storage/index.ts';
import { download } from '../../workers/media/fetch.ts';
import type { MediaJob, processMedia } from '../../workers/media/jobs.ts';
import { objects } from '../../workers/media/objects.ts';
import { mediaConfig, withSandbox } from '../../workers/media/runtime.ts';
import { stores } from '../assets/media.ts';
import { execute, failed, type Services, type Ticket } from './jobs.ts';

const suggestions = 'suggestions [{id,title,genreTag,hookPitch,characterShifts:string[],keptStructure,visualStyle,recommendedKind,recommendedVideoModel}]';
const shot = '{index:number,title,sceneId,characterIds:string[],durationSec:number,camera,visualPrompt,motionPrompt,dialogue}';
const draft = 'adaptedTitle, logline, recommendedVideoModel, genreTag, visualStyle, recommendedKind, aspectRatio, ' +
  'characters [{id,name,role,description,visualPrompt,voiceStyle}], scenes [{id,name,description,visualPrompt}], shots [' + shot + ']';
const instructions = {
  adapt_analyze: 'Analyze the story or video contact sheet. Return logline, viralFormula {openingHook,coreConflict,turningPoint,pacingNote}, ' +
    'characters [{id,name,archetype,appearance,motivation,arc}], relationships [{from,to,label,tension}], ' +
    'beats [{index,timeRange,durationSec,stage,summary,camera,emotion}], ' + suggestions,
  adapt_regenerate_suggestions: 'Propose new adaptations respecting the exclusions. Return ' + suggestions,
  adapt_draft_script: 'Write a short drama based on the requested direction. Return ' + draft,
  adapt_replan: 'Replan the supplied script for the requested model. Return ' + draft,
  adapt_revise_shot: 'Revise just the requested shot in the script. Return ' + shot,
};

export function services(db: Pool, env: NodeJS.ProcessEnv, media: Services['media'], request = fetch): Services {
  const api = amr(env, request);
  const config = mediaConfig({ ...env, OPENTV_UPLOAD_MAX_BYTES: String(20 * 1024 ** 2) });
  function store() {
    const result = stores.get(db);
    if (!result) throw new Error('Missing application storage');
    return result;
  }
  async function call(actor: WorkspaceActor, ticket: Ticket, path: string, data?: object) {
    const link = path.startsWith('/v1/');
    const base = new URL((link && env.AMR_LINK_INTERNAL_URL) || env.AMR_API_INTERNAL_URL!);
    if (!['https:', 'http:'].includes(base.protocol) || base.href !== base.origin + '/') throw new Error('Invalid AMR origin');
    const response = await request(new URL(path, base), {
      method: data ? 'POST' : 'GET', redirect: 'error', body: JSON.stringify(data),
      signal: AbortSignal.timeout(link ? 210000 : 15000),
      headers: {
        'x-internal-token': env.AMR_INTERNAL_TOKEN!, 'x-workspace-team-id': actor.workspaceId,
        'x-workspace-member-id': actor.memberId, 'x-workspace-role': actor.role,
        'Idempotency-Key': ticket.jobId, 'Content-Type': 'application/json',
      },
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Adapt generation rejected');
    }
    return response.json();
  }
  return {
    media,
    async authorize({ workspaceId, sessionHash }) {
      const { rows: [session] } = await db.query(`SELECT auth_user_id,app_user_id FROM tv_auth_sessions
        WHERE workspace_id=$1 AND session_sha256=$2 AND revoked_at IS NULL AND expires_at>now()`, [workspaceId, sessionHash]);
      const live = session && await api.membership(session.auth_user_id, workspaceId);
      if (!live || live.appUserId !== session.app_user_id) throw new Error('Access revoked');
      return live;
    },
    async generate(ticket, actor, context, sheet) {
      if (ticket.kind === 'adapt_cast_generate') throw new Error('Expected text job');
      const content: object[] = [{ type: 'text', text: JSON.stringify(context) }];
      if (sheet) content.push({ type: 'image_url', image_url: { url: await store().signGet(blobKey(actor.workspaceId, sheet)) } });
      const model = env.OPENTV_ADAPT_MODEL || 'google/gemini-3.8-flash';
      const result = await call(actor, ticket, '/v1/chat/completions', {
        model, response_format: { type: 'json_object' }, messages: [
          { role: 'system', content: 'Return JSON only in the source language. Use one-based shot indices. ' +
            'recommendedKind is short-drama or comic-drama. Never include URLs. ' + instructions[ticket.kind] },
          { role: 'user', content },
        ],
      });
      return { ...z.record(z.string(), z.unknown()).parse(JSON.parse(result.choices[0].message.content)), modelUsed: model };
    },
    async cast(ticket, actor) {
      const { description, imageModel, styleHint, aspectRatio } = ticket.input;
      const path = standaloneApiPrefix + '/v1/media/images/';
      const task = await call(actor, ticket, path + 'generations', {
        model: String(imageModel).replace(/^opendesign:/, ''), prompt: [description, styleHint].filter(Boolean).join('\n'),
        output: { aspect_ratio: aspectRatio ?? '3:4', resolution: '1K' },
      });
      const id = z.string().min(1).parse(task.task_id);
      const deadline = Date.now() + 180000;
      while (Date.now() < deadline) {
        const status = await call(actor, ticket, path + 'tasks/' + encodeURIComponent(id));
        if (status.status === 'succeeded') {
          const url = z.url().parse(status.assets[0].url);
          return withSandbox(config, async sandbox => {
            const file = await download(sandbox, url, 'cast', false);
            return objects(store(), env.S3_BUCKET!).put(sandbox, actor.workspaceId, file, 'image/png');
          });
        }
        if (!['queued','pending','running','processing','submitted'].includes(status.status)) break;
        await delay(2000);
      }
      throw new Error('Image generation unavailable');
    },
  };
}

// The existing gen consumer accepts video orders only. Use a separate BullMQ
// consumer for Adapt, sharing the API pool and forwarding all FFmpeg to Lane C.
export function startQueue(db: Pool, env: NodeJS.ProcessEnv, request = fetch, prefix = 'bull') {
  const connection = redis(env);
  const producer = { prefix, connection: { ...connection, maxRetriesPerRequest: 1 } };
  const name = 'tv-worker-gen-adapt';
  const queue = new Queue<Ticket>(name, producer);
  const media = new Queue<MediaJob, Awaited<ReturnType<typeof processMedia>>>('tv-worker-media', producer);
  const events = new QueueEvents(media.name, { connection, prefix });
  const handlers = services(db, env, async ({ ref, workspaceId, jobId }) => {
    const sourceId = 'media-' + jobId;
    const task = await media.add('adapt_analyze', { kind: 'adapt_analyze', workspaceId, sourceId,
      blobSha256: ref?.sha, videoUrl: ref?.videoUrl }, { jobId, removeOnComplete: 100, removeOnFail: 100 });
    const result = await task.waitUntilFinished(events, 960000);
    if (result.workspaceId !== workspaceId || result.sourceId !== sourceId) throw new Error('Media scope mismatch');
    return result.outputs;
  }, request);
  const worker = new Worker<Ticket>(name, async job => {
    // Never re-submit a paid request after losing the worker lock.
    if (job.attemptsStarted > 1) return failed(db, job.data);
    return execute(db, job.data, handlers);
  }, { connection, prefix, concurrency: 4 });
  const unavailable = () => console.error('Adapt queue unavailable');
  queue.on('error', unavailable);
  media.on('error', unavailable);
  events.on('error', unavailable);
  worker.on('error', unavailable);
  async function close() {
    await worker.close();
    await Promise.all([queue.close(), events.close(), media.close()]);
  }
  return {
    close, worker,
    async enqueue(ticket: Ticket) {
      await queue.add(ticket.kind, ticket, { jobId: ticket.jobId, removeOnComplete: true, removeOnFail: true });
    },
  };
}
