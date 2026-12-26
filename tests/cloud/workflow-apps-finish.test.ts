import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { prepareDramaFinish } from '../../src/services/workflow-app-drama-finish.ts';
import { createFfmpegWorkflowAppStitcher } from '../../src/services/workflow-app-stitcher.ts';

describe('drama ad post-production', () => {
  const silent = { index: 1, durationSec: 2, dialogue: '', lines: [] };
  const spoken = {
    index: 2, durationSec: 3, dialogue: 'Speaker: fallback',
    lines: [{ startSec: 0.1, speaker: '主持人', text: '现在下单这款经典礼盒只要￥99.90元。' }],
  };
  it('follows the actual clip order and duration while preserving dialogue and prices', () => {
    const timeline = prepareDramaFinish({ shots: [spoken, silent], keywords: ['经典礼盒'] }, [1, 2]);
    assert.equal(timeline.duration, 5);
    assert.deepEqual(timeline.scenes[0].lines, []);
    assert.equal(timeline.cues[0].start, 2.1);
    assert.equal(timeline.cues.at(-1)?.end, 5);
    const text = timeline.cues.map(c => c.text).join('\n');
    assert.ok(text.includes('￥99.90元'));
    assert.ok(text.includes('经典礼盒'));
    assert.equal(text.replaceAll('\n', ''), spoken.lines[0].text);
  });

  it('rejects missing or duplicate clips and impossible shot timing', () => {
    assert.throws(() => prepareDramaFinish({ shots: [] }, []));
    assert.throws(() => prepareDramaFinish({ shots: [silent, spoken] }, [1, 1]));
    assert.throws(() => prepareDramaFinish({ shots: [spoken] }, [1]));
    assert.throws(() => prepareDramaFinish({
      shots: [{ ...spoken, lines: [{ ...spoken.lines[0], startSec: 3 }] }],
    }, [2]));
  });

  it('renders rough, balanced and captioned cuts with one silent source and one spoken source', async t => {
    const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
    if (!filters.stdout?.includes(' ass ') || spawnSync('ffprobe', ['-version']).status !== 0 ||
        spawnSync('python3', ['-I', '-B', '-c', 'import numpy']).status !== 0) {
      t.skip('requires the worker-media runtime with FFmpeg, libass, ffprobe and NumPy');
      return;
    }
    const clip = (sound: boolean) => execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=s=360x640:r=24',
      ...(sound ? ['-f', 'lavfi', '-i', 'sine=frequency=440', '-c:a', 'aac'] : []),
      '-t', '2', '-c:v', 'libx264', '-threads', '1', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
    ], { timeout: 15000 });
    const objects = new Map<string, Buffer>();
    const stitcher = createFfmpegWorkflowAppStitcher({
      async putObject(key, body) {
        assert.ok(Buffer.isBuffer(body));
        objects.set(key, body);
      },
    });
    const result = await stitcher.stitchDramaAd({
      workspaceId: 'w', runId: 'test', srt: 'old timing',
      clips: [{ index: 2, buffer: clip(true) }, { index: 1, buffer: clip(false) }],
      finish: { shots: [silent, { index: 2, durationSec: 2, dialogue: 'Try this.' }] },
    });
    assert.equal(result.durationSec, 4);
    assert.match(result.alignedSrt!, /00:00:02,000 --> 00:00:04,000\nTry this\./);
    assert.equal(objects.size, 3);
    const clean = objects.get(result.cleanStorageKey)!;
    const final = objects.get(result.finalStorageKey)!;
    assert.ok(clean.length && final.length);
    assert.notDeepEqual(objects.get(result.roughCut!.storageKey), clean);
    assert.notDeepEqual(clean, final);
    const frame = (input: Buffer) => execFileSync('ffmpeg', [
      '-loglevel', 'error', '-i', 'pipe:0', '-ss', '3', '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1',
    ], { input, timeout: 15000 });
    assert.ok(!frame(clean).some(px => px > 128));
    assert.ok(frame(final).some(px => px > 128));
  });
});
