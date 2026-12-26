import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { prepareDramaFinish, resolveDramaCanvas } from '../../src/services/workflow-app-drama-finish.ts';
import { createFfmpegWorkflowAppStitcher } from '../../src/services/workflow-app-stitcher.ts';

function hasMediaRuntime() {
  const filters = spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' });
  return filters.stdout?.includes(' ass ') && spawnSync('ffprobe', ['-version']).status === 0 &&
    spawnSync('python3', ['-I', '-B', '-c', 'import numpy']).status === 0;
}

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
    if (!hasMediaRuntime()) {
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

  it('sizes a portrait delivery from the first portrait clip regardless of the opening orientation', () => {
    const wide = { width: 1280, height: 720 };
    const portrait = { width: 1080, height: 1920 };
    const expected = { ...portrait, portrait: true };
    assert.deepEqual(resolveDramaCanvas([wide, portrait], '9:16'), expected);
    assert.deepEqual(resolveDramaCanvas([portrait, wide], '9:16'), expected);
    assert.deepEqual(resolveDramaCanvas([wide, wide], '9:16'), { width: 720, height: 1280, portrait: true });
    assert.deepEqual(resolveDramaCanvas([wide, portrait]), { ...wide, portrait: false });
  });

  it('keeps both edges of wide shots and fills portrait deliveries with the same dimmed frame', async t => {
    if (!hasMediaRuntime()) {
      t.skip('requires the worker-media runtime with FFmpeg, libass, ffprobe and NumPy');
      return;
    }
    const clip = (source: string) => execFileSync('ffmpeg', [
      '-loglevel', 'error', '-f', 'lavfi', '-i', source, '-t', '1', '-c:v', 'libx264', '-threads', '1',
      '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1',
    ], { timeout: 15000 });
    // Wide gray frame with white edge markers. Cropping the subject loses both markers.
    const wide = clip('color=c=gray:s=320x180:r=24,drawbox=0:0:40:180:white:fill,drawbox=280:0:40:180:white:fill');
    const portrait = clip('color=c=blue:s=270x480:r=24');
    const objects = new Map<string, Buffer>();
    const stitcher = createFfmpegWorkflowAppStitcher({
      async putObject(key, body) {
        assert.ok(Buffer.isBuffer(body));
        objects.set(key, body);
      },
    });
    for (const sources of [[wide, portrait], [wide], [wide, wide]]) {
      const clips = sources.map((buffer, i) => ({ index: i + 1, buffer }));
      const shots = clips.map(({ index }) => ({ index, durationSec: 1, dialogue: 'Full frame' }));
      const result = await stitcher.stitchDramaAd({
        workspaceId: 'w', runId: 'portrait', srt: '', clips, finish: { shots, aspectRatio: '9:16' },
      });
      const [w, h] = sources.includes(portrait) ? [270, 480] : [180, 320];
      for (const key of [result.roughCut!.storageKey, result.cleanStorageKey, result.finalStorageKey]) {
        const input = objects.get(key)!;
        const size = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries',
          'stream=width,height', '-of', 'csv=p=0', 'pipe:0'], { input, timeout: 15000 });
        assert.equal(size.toString().trim(), `${w},${h}`);
        const frame = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-ss', '0.5',
          '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { input, timeout: 15000 });
        const center = w * h / 2;
        assert.ok(frame[center + 6] > 220 && frame[center + w - 7] > 220);
        assert.ok(frame[center + w / 2] > 110);
        const background = frame[20 * w + w / 2];
        assert.ok(background > 30 && background < 110);
        if (key === result.finalStorageKey) {
          assert.ok(frame.subarray(w * h * .68).some(px => px > 190), 'captions remain clear below the subject');
        }
      }
    }
  });
});
