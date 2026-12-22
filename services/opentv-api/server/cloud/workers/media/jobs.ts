import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { z } from 'zod';
import { downloadCode } from '../../adapt-errors.ts';
import { downloadAdaptSource } from './adapt-source.ts';
import { projectAssets } from './assets.ts';
import type { Cue } from './captions.ts';
import { claim, finish, publish, type CanvasEditorBinding, type Output } from './db.ts';
import { download } from './fetch.ts';
import { encodeWindow, readerWindows, extractFrames, probe, stitch } from './ffmpeg.ts';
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
  z.object({
    ...scope,
    kind: z.enum(['stitch', 'export']),
    adaptFilm: z.boolean().optional(),
    canvasEditor: z.boolean().optional(),
    canvasId: id.optional(),
    runId: id.optional(),
    orderSeq: z.string().regex(/^\d+$/).optional(),
    idempotencyKey: id.optional(),
    clips: z.array(id).min(1),
    audio: z.array(id).max(16).default([]),
    bgmAudio: z.array(id).max(8).default([]),
    subtitles: z.array(cue).max(5000).default([]),
    voiceoverLines: z.array(z.string().max(1000)).max(64).default([]),
  }),
  build.extend(scope),
  render.extend(scope),
  z.object({ kind: z.literal('adapt_analyze'), readVideo: z.boolean().optional(), workspaceId,
    startSec: z.number().nonnegative().optional(), endSec: z.number().positive().optional(), sourceId: id,
    jobId: id.optional(), projectId: id.optional(),
    videoUrl: z.string().min(1).max(8192).optional(), blobSha256: z.string().regex(/^[a-f0-9]{64}$/).optional() }),
]);
export type MediaJob = z.input<typeof schema>;

function deriveVoiceoverCues(lines: string[], audioDurationsMs: number[], totalVideoMs: number): Cue[] {
  const cues: Cue[] = [];
  if (!lines.length || totalVideoMs <= 0) return cues;
  let cursor = 0;
  for (let i = 0; i < lines.length && cursor < totalVideoMs; i++) {
    const text = lines[i]?.trim();
    if (!text) continue;
    const rawDur = audioDurationsMs[i];
    const dur = Number.isFinite(rawDur) && rawDur > 200
      ? Math.round(rawDur)
      : Math.max(500, Math.round(totalVideoMs / lines.length));
    const start = Math.min(cursor, Math.max(0, totalVideoMs - 200));
    const end = Math.min(totalVideoMs, Math.max(start + 200, start + dur));
    cues.push({ start, end, text });
    cursor = end;
  }
  return cues;
}

export async function processMedia(db: Pool, store: MediaObjects, config: MediaConfig, input: MediaJob,
  retry = false, fetchFile = download) {
  const { workspaceId: ws, projectId, jobId } = envelope.parse(input);
  if (!!projectId !== !!jobId) throw new Error('Incomplete project job');
  const binding = projectId && jobId ? { workspaceId: ws, projectId, jobId } : undefined;
  let canvasEditor: CanvasEditorBinding | undefined;
  if (binding) await claim(db, binding);
  try {
    const job = schema.parse(input);
    if ((job.kind === 'stitch' || job.kind === 'export') && job.canvasEditor && job.canvasId && job.runId && job.orderSeq) {
      canvasEditor = { canvasId: job.canvasId, runId: job.runId, orderSeq: job.orderSeq };
    }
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
          file = await downloadAdaptSource(s, job.videoUrl!, fetchFile).catch(error => {
            throw new Error(downloadCode(error, s.signal));
          });
        }
        metadata = await probe(s, file).catch(error => {
          if (error instanceof Error && error.message === 'Invalid media') throw new Error('INVALID_MEDIA');
          throw error;
        });
        const offset = job.startSec ?? 0;
        const until = Math.min(job.endSec ?? metadata.duration, metadata.duration);
        if (offset >= until) throw new Error('Invalid source range');
        const { sheet, frames } = await extractFrames(s, file, metadata, offset, until);
        if (job.readVideo) {
          for (const [i, { start, end }] of readerWindows(until - offset).entries()) {
            const clip = await encodeWindow(s, file, offset + start, offset + end);
            if ((await stat(clip)).size > 6 * 1024 ** 2) throw new Error('Reader clip too large');
            await output('reader-' + i + '.mp4', clip, 'video/mp4');
          }
        }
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
          for (const clipId of job.clips) {
            const file = await asset(clipId);
            clips.push({ file, info: await probe(s, file) });
          }
          const audio: string[] = [];
          const audioDurationsMs: number[] = [];
          for (const audId of job.audio) {
            const file = await asset(audId);
            audio.push(file);
            if (!job.subtitles.length && job.voiceoverLines.length) {
              const info = await probe(s, file).catch(() => null);
              audioDurationsMs.push(info ? Math.round(info.duration * 1000) : 0);
            }
          }
          const bgmAudio: string[] = [];
          for (const bgmId of job.bgmAudio) bgmAudio.push(await asset(bgmId));
          const totalVideoMs = Math.round(clips.reduce((sum, c) => sum + c.info.duration, 0) * 1000);
          const resolvedCues = job.subtitles.length
            ? job.subtitles
            : deriveVoiceoverCues(job.voiceoverLines, audioDurationsMs, totalVideoMs);
          const result = await stitch(s, clips, audio, resolvedCues, bgmAudio);
          metadata = result.info;
          await output('video', result.file, 'video/mp4');
          // Make the film addressable after BullMQ expires its result.
          if (job.kind === 'stitch' && (job.adaptFilm || job.canvasEditor)) outputs.video.assetId = job.jobId;
          await output('cover', result.cover, 'image/jpeg');
        }
      }
      s.signal.throwIfAborted();
      const sourceId = job.kind === 'adapt_analyze' ? job.sourceId : undefined;
      await publish(db, ws, outputs, binding, sourceId, canvasEditor);
      // Migration 0003 stores status only. BullMQ carries the result manifest to consumers.
      return { workspaceId: ws, jobId, sourceId, outputs, metadata, canvasEditor };
    });
  } catch (error) {
    if (binding) {
      await finish(
        db,
        binding,
        retry ? 'queued' : 'failed',
        retry ? undefined : {
          errorCode: 'editor_stitch_failed',
          errorMessage: error instanceof Error ? error.message : 'Media stitch failed',
        },
        canvasEditor,
      );
    }
    throw error;
  }
}
