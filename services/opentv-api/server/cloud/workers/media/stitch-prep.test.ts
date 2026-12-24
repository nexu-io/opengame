import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { Pool } from 'pg';
import { projectAssets } from './assets.ts';
import { probe, stitch } from './ffmpeg.ts';
import { mapWithConcurrency, processMedia, stitchProgressKey, type StitchProgressUpdate } from './jobs.ts';
import type { MediaObjects } from './objects.ts';
import { mediaConfig, withSandbox, type Sandbox } from './runtime.ts';

const execFileAsync = promisify(execFile);

function findFfmpegBins(): { ffmpeg: string; ffprobe: string } | null {
  try {
    const ffmpeg = execFileSync('which', ['ffmpeg'], { encoding: 'utf8', timeout: 3000 }).trim();
    const ffprobe = execFileSync('which', ['ffprobe'], { encoding: 'utf8', timeout: 3000 }).trim();
    if (!ffmpeg || !ffprobe) return null;
    return { ffmpeg, ffprobe };
  } catch {
    // fail-open: skip real-ffmpeg integration test in environments without ffmpeg/ffprobe installed.
    return null;
  }
}

describe('cloud media stitch preparation and encoding defaults', () => {
  it('defaults stitchPreset to fast, validates OPENTV_FFMPEG_PRESET, and defaults prep concurrency to 4', () => {
    const defaults = mediaConfig({});
    assert.equal(defaults.stitchPreset, 'fast');
    assert.equal(defaults.stitchPrepConcurrency, 4);

    const custom = mediaConfig({ OPENTV_FFMPEG_PRESET: 'veryfast', OPENTV_STITCH_PREP_CONCURRENCY: '6' });
    assert.equal(custom.stitchPreset, 'veryfast');
    assert.equal(custom.stitchPrepConcurrency, 6);

    assert.throws(() => mediaConfig({ OPENTV_FFMPEG_PRESET: 'invalid-preset' }), /Invalid FFMPEG_PRESET/);
  });

  it('allocates distinct scratch filenames and deduplicates concurrent projectAssets fetches', async () => {
    const requestedNames: string[] = [];
    const fetchedBlobs: string[] = [];
    let failOnce = true;

    const db = {
      async query(_sql: string, params?: unknown[]) {
        const candidates = params?.[2] as string[];
        const id = candidates[0];
        if (id === 'flaky' && failOnce) {
          failOnce = false;
          throw new Error('transient db error');
        }
        return {
          rows: [{ asset_id: id, blob_sha256: `sha-${id}`, remote_cdn_url: null }],
          rowCount: 1,
        };
      },
    } as unknown as Pool;

    const store = {
      async get(_s: Sandbox, _ws: string, sha: string, name: string) {
        requestedNames.push(name);
        fetchedBlobs.push(sha);
        await new Promise(resolve => setTimeout(resolve, 15));
        return `/tmp/sandbox/${name}`;
      },
    } as unknown as MediaObjects;

    const sandbox = { dir: '/tmp/sandbox', config: mediaConfig({}), signal: new AbortController().signal } as unknown as Sandbox;
    const resolveAsset = projectAssets(sandbox, db, store, {
      workspaceId: 'ws_1',
      projectId: 'proj_1',
      jobId: 'job_1',
    });

    const [a1, a2, b1, c1] = await Promise.all([
      resolveAsset('clip-a'),
      resolveAsset('clip-a'),
      resolveAsset('clip-b'),
      resolveAsset('clip-c'),
    ]);

    assert.equal(a1, a2);
    assert.equal(new Set([a1, b1, c1]).size, 3);
    assert.equal(new Set(requestedNames).size, 3);
    assert.deepEqual(fetchedBlobs.sort(), ['sha-clip-a', 'sha-clip-b', 'sha-clip-c']);

    // Failed fetches must not poison the inflight cache for subsequent retries
    await assert.rejects(() => resolveAsset('flaky'), /transient db error/);
    const recovered = await resolveAsset('flaky');
    assert.match(recovered, /^\/tmp\/sandbox\/input-\d+$/);
  });

  it('runs mapWithConcurrency up to the bounded limit and stops on error or abort', async () => {
    let active = 0;
    let peak = 0;
    const order: number[] = [];

    await mapWithConcurrency([0, 1, 2, 3, 4, 5], 3, new AbortController().signal, async item => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 15));
      order.push(item);
      active -= 1;
    });

    assert.equal(peak, 3);
    assert.equal(order.length, 6);

    const aborted = new AbortController();
    aborted.abort(new Error('cancelled'));
    await assert.rejects(
      () => mapWithConcurrency([1, 2], 2, aborted.signal, async () => {}),
      /cancelled/,
    );
  });

  it('aborts sibling workers and restores sandbox disk budget cleanly when one concurrent download fails', async () => {
    const config = mediaConfig({ OPENTV_WORKER_TMP_MAX_BYTES: '1048576' });
    const initialBudget = config.disk.available;
    let siblingSettled = false;

    await assert.rejects(
      () =>
        withSandbox(config, async s => {
          await mapWithConcurrency(
            ['slow', 'boom'],
            2,
            s.signal,
            async item => {
              if (item === 'boom') {
                await new Promise(resolve => setTimeout(resolve, 10));
                throw new Error('download boom');
              }
              try {
                await s.save('input-0', (async function* () {
                  yield new Uint8Array(4096);
                  await new Promise(resolve => setTimeout(resolve, 500));
                  yield new Uint8Array(4096);
                })());
              } finally {
                siblingSettled = true;
              }
            },
            err => s.cancel?.(err),
          );
        }),
      /download boom/,
    );

    assert.equal(siblingSettled, true, 'sibling worker must settle before withSandbox tears down');
    assert.equal(config.disk.available, initialBudget, 'disk budget must be restored without leaks');
  });

  it('does not shrink accounted bytes when trackFiles measure overlaps active save streams', async () => {
    const config = mediaConfig({ OPENTV_WORKER_TMP_MAX_BYTES: '65536' });
    const initialBudget = config.disk.available;
    let releaseStream!: () => void;
    const streamGate = new Promise<void>(resolve => {
      releaseStream = resolve;
    });

    await withSandbox(config, async s => {
      const saving = s.save('streamed.bin', (async function* () {
        yield new Uint8Array(16384);
        await streamGate;
        yield new Uint8Array(16384);
      })());

      // Wait briefly so the first chunk is accounted while stream is still open
      await new Promise(resolve => setTimeout(resolve, 15));
      const budgetBeforeTrack = config.disk.available;
      assert.ok(budgetBeforeTrack <= initialBudget - 16384);

      await s.trackFiles(async () => {
        releaseStream();
        await saving;
        return 'ok';
      });
      assert.equal(config.disk.available, initialBudget - 32768);
    });

    assert.equal(config.disk.available, initialBudget);
  });

  it('passes -c:v libx264 -preset <stitchPreset> when running cloud ffmpeg stitch', async () => {
    const calls: Array<{ binary: string; args: string[] }> = [];
    const config = mediaConfig({ OPENTV_FFMPEG_PRESET: 'fast', OPENTV_FFMPEG_THREADS: '2' });
    const sandbox = {
      dir: '/tmp/sandbox',
      config,
      signal: new AbortController().signal,
      async run(binary: string, args: string[]) {
        calls.push({ binary, args });
        if (binary === config.ffprobe) {
          return JSON.stringify({
            format: { duration: '6.0', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
            streams: [
              { codec_type: 'video', width: 720, height: 1280, duration: '6.0' },
              { codec_type: 'audio', duration: '6.0' },
            ],
          });
        }
        return '';
      },
    } as unknown as Sandbox;

    await stitch(
      sandbox,
      [
        { file: '/tmp/sandbox/input-0', info: { width: 720, height: 1280, duration: 3, hasAudio: true, format: 'mov,mp4', isImage: false } },
        { file: '/tmp/sandbox/input-1', info: { width: 720, height: 1280, duration: 3, hasAudio: true, format: 'mov,mp4', isImage: false } },
      ],
      [],
      [],
    );

    const encodeCall = calls.find(c => c.binary === config.ffmpeg && c.args.includes('libx264'));
    assert.ok(encodeCall, 'expected ffmpeg encode call with libx264');
    const codecIdx = encodeCall.args.indexOf('libx264');
    assert.equal(encodeCall.args[codecIdx + 1], '-preset');
    assert.equal(encodeCall.args[codecIdx + 2], 'fast');
  });

  it('uses lossless stream-copy fast-path on homogeneous MP4 clips and skips libx264 re-encode', async (t) => {
    const bins = findFfmpegBins();
    if (!bins) {
      t.skip('ffmpeg/ffprobe unavailable');
      return;
    }
    const config = mediaConfig({ FFMPEG_PATH: bins.ffmpeg, FFPROBE_PATH: bins.ffprobe });
    await withSandbox(config, async s => {
      const clip0 = join(s.dir, 'input-0');
      const clip1 = join(s.dir, 'input-1');
      await execFileAsync(bins.ffmpeg, [
        '-y', '-f', 'lavfi', '-i', 'color=c=red:s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-f', 'mp4', clip0,
      ]);
      await execFileAsync(bins.ffmpeg, [
        '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640:d=2:r=24',
        '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=48000:duration=2',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-ac', '2', '-f', 'mp4', clip1,
      ]);

      const info0 = await probe(s, clip0);
      const info1 = await probe(s, clip1);
      const calls: Array<{ binary: string; args: string[] }> = [];
      const spied: Sandbox = {
        ...s,
        async run(binary: string, args: string[]) {
          calls.push({ binary, args });
          return s.run(binary, args);
        },
      };

      const res = await stitch(spied, [{ file: clip0, info: info0 }, { file: clip1, info: info1 }], [], []);
      assert.equal(res.info.hasAudio, true);
      assert.ok(Math.abs(res.info.duration - 4) <= 0.25, `expected ~4s duration, got ${res.info.duration}`);
      assert.ok((await stat(res.file)).size > 1000);
      assert.ok((await stat(res.cover)).size > 100);

      const copyCall = calls.find(c => c.binary === config.ffmpeg && c.args.includes('copy') && c.args.includes('concat'));
      assert.ok(copyCall, 'expected lossless -f concat -c copy fast-path call');
      assert.equal(copyCall.args.includes('-safe') && copyCall.args[copyCall.args.indexOf('-safe') + 1], '1');
      assert.equal(calls.some(c => c.binary === config.ffmpeg && c.args.includes('libx264')), false);
    });
  });

  it('falls back to normalized libx264 re-encode when stream-copy duration verification fails', async () => {
    const config = mediaConfig({ OPENTV_FFMPEG_PRESET: 'veryfast', OPENTV_FFMPEG_THREADS: '2' });
    await withSandbox(config, async s => {
      const calls: Array<{ binary: string; args: string[] }> = [];
      let probeCalls = 0;
      const mocked: Sandbox = {
        ...s,
        async run(binary: string, args: string[]) {
          calls.push({ binary, args });
          if (binary === config.ffprobe) {
            probeCalls += 1;
            // First ffprobe (after stream copy) simulates truncated 3s output; second (after re-encode) returns full 6s.
            const duration = probeCalls === 1 ? '3.0' : '6.0';
            return JSON.stringify({
              format: { duration, format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
              streams: [
                { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 720, height: 1280, duration },
                { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, duration },
              ],
            });
          }
          return '';
        },
      };

      const homogeneousInfo = {
        width: 720,
        height: 1280,
        duration: 3,
        hasAudio: true,
        format: 'mov,mp4,m4a,3gp,3g2,mj2',
        isImage: false,
        videoCodec: 'h264',
        pixFmt: 'yuv420p',
        frameRate: '24/1',
        videoTimeBase: '1/12288',
      };
      const res = await stitch(
        mocked,
        [
          { file: join(s.dir, 'input-0'), info: homogeneousInfo },
          { file: join(s.dir, 'input-1'), info: homogeneousInfo },
        ],
        [],
        [],
      );
      assert.equal(res.info.duration, 6);
      assert.ok(calls.some(c => c.binary === config.ffmpeg && c.args.includes('copy') && c.args.includes('concat')));
      assert.ok(calls.some(c => c.binary === config.ffmpeg && c.args.includes('libx264')));
    });
  });

  it('skips stream-copy fast-path when transitions, filters, trims, or explicit targetLufs are requested', async () => {
    const config = mediaConfig({ OPENTV_FFMPEG_PRESET: 'fast', OPENTV_FFMPEG_THREADS: '2' });
    await withSandbox(config, async s => {
      const homogeneousInfo = {
        width: 720,
        height: 1280,
        duration: 3,
        hasAudio: true,
        format: 'mov,mp4,m4a,3gp,3g2,mj2',
        isImage: false,
        fps: 24,
        videoCodec: 'h264',
        pixFmt: 'yuv420p',
        frameRate: '24/1',
        videoTimeBase: '1/12288',
      };
      const runCase = async (
        clips: Array<{ file: string; info: typeof homogeneousInfo; transitionIn?: 'dissolve'; filterPreset?: 'cinema'; trimStartSec?: number }>,
        packaging?: { targetLufs?: number },
        expectedDuration = 6,
      ) => {
        const calls: Array<{ binary: string; args: string[] }> = [];
        const mocked: Sandbox = {
          ...s,
          async run(binary: string, args: string[]) {
            calls.push({ binary, args });
            if (binary === config.ffprobe) {
              return JSON.stringify({
                format: { duration: String(expectedDuration), format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
                streams: [
                  { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 720, height: 1280, duration: String(expectedDuration) },
                  { codec_type: 'audio', duration: String(expectedDuration) },
                ],
              });
            }
            return '';
          },
        };
        await stitch(mocked, clips, [], [], packaging);
        assert.equal(calls.some(c => c.binary === config.ffmpeg && c.args.includes('concat')), false);
        assert.ok(calls.some(c => c.binary === config.ffmpeg && c.args.includes('libx264')));
      };

      await runCase(
        [
          { file: join(s.dir, 'input-0'), info: homogeneousInfo },
          { file: join(s.dir, 'input-1'), info: homogeneousInfo, transitionIn: 'dissolve' },
        ],
        undefined,
        5.5,
      );
      await runCase(
        [
          { file: join(s.dir, 'input-0'), info: homogeneousInfo, filterPreset: 'cinema' },
          { file: join(s.dir, 'input-1'), info: homogeneousInfo },
        ],
      );
      await runCase(
        [
          { file: join(s.dir, 'input-0'), info: homogeneousInfo, trimStartSec: 0.5 },
          { file: join(s.dir, 'input-1'), info: homogeneousInfo },
        ],
        undefined,
        5.5,
      );
      await runCase(
        [
          { file: join(s.dir, 'input-0'), info: homogeneousInfo },
          { file: join(s.dir, 'input-1'), info: homogeneousInfo },
        ],
        { targetLufs: -14 },
      );
    });
  });

  it('OPEND-8763: processMedia reports monotonic staged stitch progress and ignores progress callback errors', async () => {
    const bins = findFfmpegBins();
    if (!bins) return;
    assert.equal(stitchProgressKey('ws-1', 'job-9'), 'tv:stitch:progress:ws-1:job-9');

    const config = {
      ...mediaConfig({
        OPENTV_FFMPEG_PRESET: 'ultrafast',
        OPENTV_FFMPEG_THREADS: '2',
      }),
      ffmpeg: bins.ffmpeg,
      ffprobe: bins.ffprobe,
    };

    // Generate two tiny real 1s clips inside a temporary sandbox so processMedia exercises all 5 stages end-to-end
    const clipBuffers: Buffer[] = [];
    await withSandbox(config, async s => {
      const { readFile } = await import('node:fs/promises');
      for (let i = 0; i < 2; i += 1) {
        const out = join(s.dir, `src-${i}.mp4`);
        await execFileAsync(bins.ffmpeg, [
          '-y',
          '-f', 'lavfi', '-i', `color=c=${i === 0 ? 'blue' : 'red'}:s=320x240:r=24:d=1`,
          '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1',
          '-shortest',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast',
          '-c:a', 'aac',
          out,
        ]);
        clipBuffers.push(await readFile(out));
      }
    });

    const shaA = 'a'.repeat(64);
    const shaB = 'b'.repeat(64);
    const blobBytes = new Map<string, Buffer>([
      [shaA, clipBuffers[0]],
      [shaB, clipBuffers[1]],
    ]);

    const queryFn = async (sql: string, params?: unknown[]) => {
      const text = sql.replace(/\s+/g, ' ').trim();
      if (text === 'BEGIN' || text === 'COMMIT' || text === 'ROLLBACK') return { rows: [], rowCount: 0 };
      if (text.includes("UPDATE tv_jobs SET status = 'running'")) return { rows: [{ job_id: 'job-progress-1' }], rowCount: 1 };
      if (text.startsWith('UPDATE tv_jobs SET status =')) return { rows: [{ status: 'succeeded' }], rowCount: 1 };
      if (text.includes('SELECT asset_id, blob_sha256, remote_cdn_url FROM tv_project_assets')) {
        const candidates = (params?.[2] as string[]) ?? [];
        if (candidates.includes('remote/clip-a.mp4')) {
          return { rows: [{ asset_id: 'remote/clip-a.mp4', blob_sha256: shaA, remote_cdn_url: null }], rowCount: 1 };
        }
        if (candidates.includes('remote/clip-b.mp4')) {
          return { rows: [{ asset_id: 'remote/clip-b.mp4', blob_sha256: shaB, remote_cdn_url: null }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }
      return { rows: [], rowCount: 1 };
    };
    const db = {
      query: queryFn,
      async connect() {
        return { query: queryFn, release() {} };
      },
    } as unknown as Pool;

    const { writeFile, stat: fsStat } = await import('node:fs/promises');
    const store: MediaObjects = {
      async get(s, _ws, sha, name) {
        const file = join(s.dir, name);
        await writeFile(file, blobBytes.get(sha)!);
        return file;
      },
      async put(_s, _ws, file, contentType) {
        const st = await fsStat(file);
        return { blobSha256: 'c'.repeat(64), contentType, sizeBytes: st.size };
      },
    };

    const updates: StitchProgressUpdate[] = [];
    let shouldThrowOnce = true;
    const res = await processMedia(
      db,
      store,
      config,
      {
        kind: 'stitch',
        workspaceId: 'ws_1',
        projectId: 'proj_1',
        jobId: 'job-progress-1',
        standaloneExport: true,
        clips: ['remote/clip-a.mp4', 'remote/clip-b.mp4'],
      },
      false,
      undefined,
      async update => {
        updates.push(update);
        if (shouldThrowOnce) {
          shouldThrowOnce = false;
          throw new Error('transient redis failure');
        }
      },
    );

    assert.ok(res.outputs.video);
    const stages = updates.map(u => u.stage);
    assert.ok(stages.includes('downloading'));
    assert.ok(stages.includes('probing'));
    assert.ok(stages.includes('encoding'));
    assert.ok(stages.includes('uploading'));
    assert.ok(stages.includes('finalizing'));
    for (let i = 1; i < updates.length; i += 1) {
      assert.ok(
        updates[i].progress >= updates[i - 1].progress,
        `progress must be monotonic: ${JSON.stringify(updates)}`,
      );
    }
    assert.equal(updates[0].progress, 12);
    assert.equal(updates.at(-1)?.progress, 95);
  });
});
