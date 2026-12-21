import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { z } from 'zod';
import { projectAssets } from './assets.ts';
import { claim, finish, publish, type Output } from './db.ts';
import { download } from './fetch.ts';
import { extractFrames, probe, stitch } from './ffmpeg.ts';
import type { MediaObjects } from './objects.ts';
import { withSandbox, type MediaConfig } from './runtime.ts';
import { build, render, sculta } from './sculta.ts';

const id = z.string().min(1).max(256);
const workspaceId = id.regex(/^[\w-]+$/);
const scope = { workspaceId, projectId: id, jobId: id };
const envelope = z.object({ workspaceId, projectId: id.optional(), jobId: id.optional() });
const cue = z.object({
  start: z.int().nonnegative(), end: z.int().positive(), text: z.string().max(4096),
}).refine(c => c.end > c.start);

// Queue inputs refer only to workspace assets. Cue times are in milliseconds.
const schema = z.discriminatedUnion('kind', [
  z.object({ ...scope, kind: z.literal('probe'), assetId: id }),
  z.object({ ...scope, kind: z.enum(['stitch', 'export']),
    clips: z.array(id).min(1), audio: z.array(id).max(16).default([]), subtitles: z.array(cue).max(5000).default([]) }),
  build.extend(scope),
  render.extend(scope),
  z.object({ kind: z.literal('adapt_analyze'), workspaceId, sourceId: id,
    jobId: id.optional(), projectId: id.optional(),
    videoUrl: z.string().min(1).max(8192).optional(), blobSha256: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
]);
export type MediaJob = z.input<typeof schema>;

export async function processMedia(db: Pool, store: MediaObjects, config: MediaConfig, input: MediaJob,
  retry = false, fetchFile = download) {
  const { workspaceId: ws, projectId, jobId } = envelope.parse(input);
  if (!!projectId !== !!jobId) throw new Error('Incomplete project job');
  const binding = projectId && jobId ? { workspaceId: ws, projectId, jobId } : undefined;
  if (binding) await claim(db, binding);
  try {
    const job = schema.parse(input);
    return await withSandbox(config, async s => {
      const outputs: Record<string, Output> = {};
      async function output(name: string, file: string, contentType: string) {
        const ref = await store.put(s, ws, file, contentType);
        outputs[name] = binding ? { ...ref, assetId: randomUUID() } : ref;
      }
      let metadata;
      if (job.kind === 'adapt_analyze') {
        if (!!job.videoUrl === !!job.blobSha256) throw new Error('Expected one Adapt source');
        let file: string;
        if (job.blobSha256) {
          const source = await db.query('SELECT size_bytes FROM tv_workspace_blobs WHERE workspace_id = $1 AND sha256 = $2',
            [ws, job.blobSha256]);
          if (!source.rowCount) throw new Error('Unknown Adapt source');
          file = await store.get(s, ws, job.blobSha256, 'source');
        } else {
          file = await fetchFile(s, job.videoUrl!, 'source', true);
        }
        metadata = await probe(s, file);
        const { sheet, frames } = await extractFrames(s, file, metadata);
        const type = metadata.format.startsWith('matroska') ? 'video/webm' : 'video/mp4';
        if (!job.blobSha256) await output('source', file, type);
        else outputs.source = { blobSha256: job.blobSha256, contentType: type, sizeBytes: (await stat(file)).size };
        await output('contact.jpg', sheet, 'image/jpeg');
        for (const frame of frames) await output(frame, join(s.dir, frame), 'image/jpeg');
      } else {
        if (!binding) throw new Error('Missing project job');
        const asset = projectAssets(s, db, store, binding, fetchFile);
        if (job.kind === 'probe') {
          metadata = await probe(s, await asset(job.assetId));
        } else if (job.kind === 'sculta-build' || job.kind === 'sculta-render') {
          const paired = job.kind === 'sculta-render' ? await asset(job.scriptAssetId, true) : undefined;
          const model = await sculta(s, job, paired);
          if (job.kind === 'sculta-build') {
            await output('glb', model.glb, 'model/gltf-binary');
            await output('script', model.script, 'text/plain');
          }
          for (const { angle, file } of model.previews) await output(angle, file, 'image/png');
        } else {
          if (job.clips.length > config.maxClips) throw new Error('Too many clips');
          const clips = [];
          for (const id of job.clips) {
            const file = await asset(id);
            clips.push({ file, info: await probe(s, file) });
          }
          const audio = [];
          for (const id of job.audio) audio.push(await asset(id));
          const result = await stitch(s, clips, audio, job.subtitles);
          metadata = result.info;
          await output('video', result.file, 'video/mp4');
          await output('cover', result.cover, 'image/jpeg');
        }
      }
      s.signal.throwIfAborted();
      const sourceId = job.kind === 'adapt_analyze' ? job.sourceId : undefined;
      await publish(db, ws, outputs, binding, sourceId);
      // Migration 0003 stores status only. BullMQ carries the result manifest to consumers.
      return { workspaceId: ws, jobId, sourceId, outputs, metadata };
    });
  } catch (error) {
    if (binding) await finish(db, binding, retry ? 'queued' : 'failed');
    throw error;
  }
}
