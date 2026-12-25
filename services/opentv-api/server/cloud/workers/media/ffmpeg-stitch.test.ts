import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { captions, hexToAssColor } from './captions.ts';
import {
  buildStitchFilterGraph,
  parseFrameRate,
  resolveStitchFps,
  type Probe,
  type StitchAudioTrackInput,
  type StitchClipInput,
} from './ffmpeg.ts';
import { buildResolvedStitchPlan } from '../../routes/projects/stitch-plan.ts';

function videoClip(file: string, duration = 5, overrides: Partial<Probe> = {}, extra: Partial<StitchClipInput> = {}): StitchClipInput {
  return {
    file,
    info: {
      width: 720,
      height: 1280,
      duration,
      hasAudio: true,
      format: 'mov,mp4,m4a,3gp,3g2,mj2',
      isImage: false,
      fps: 24,
      ...overrides,
    },
    ...extra,
  };
}

describe('OPEND-8740 & OPEND-8745 cloud FFmpeg stitcher filtergraph & captions', () => {
  it('parses rational frame rates and preserves 24fps instead of forcing 25fps', () => {
    assert.equal(parseFrameRate('24/1'), 24);
    assert.equal(parseFrameRate('24000/1001'), 24);
    assert.equal(parseFrameRate('30000/1001'), 30);
    assert.equal(parseFrameRate('25/1'), 25);
    assert.equal(parseFrameRate('0/0'), undefined);

    const clips = [videoClip('shot1.mp4', 5, { fps: 24 }), videoClip('shot2.mp4', 5, { fps: 24 })];
    assert.equal(resolveStitchFps(clips), 24);

    const plan = buildStitchFilterGraph(clips, [], []);
    assert.equal(plan.fps, 24);
    assert.ok(plan.filters.some(f => f.includes('fps=24')));
    assert.ok(!plan.filters.some(f => f.includes('fps=25')));
  });

  it('applies exact adelay offsets per audio track, mutes raw clip audio by default, ducks BGM under VO, and normalizes to -14 LUFS', () => {
    const clips = [videoClip('shot1.mp4', 6), videoClip('shot2.mp4', 6)];
    const audioTracks: StitchAudioTrackInput[] = [
      { file: 'vo1.mp3', startSec: 0.4, role: 'vo', volume: 1 },
      { file: 'vo2.mp3', startSec: 6.5, role: 'vo', volume: 1 },
      { file: 'bgm.mp3', startSec: 0, role: 'bgm', volume: 0.35 },
      { file: 'sfx.mp3', startSec: 3.25, role: 'sfx', reverb: 'underwater' },
    ];

    const plan = buildStitchFilterGraph(clips, audioTracks, [], { duckBgm: true, targetLufs: -14 });
    const graph = plan.filters.join(';');

    // Raw video clip audio MUST be muted by default when external tracks exist (no [0:a:0] / [original])
    assert.ok(!graph.includes('[0:a:0]'), 'raw video audio should be muted by default when external tracks exist');
    assert.ok(!graph.includes('[1:a:0]'), 'raw video audio should be muted by default when external tracks exist');

    // Exact millisecond adelay for each non-zero startSec track
    assert.ok(graph.includes('adelay=400|400'), 'vo1 should start at 400ms');
    assert.ok(graph.includes('adelay=6500|6500'), 'vo2 should start at 6500ms');
    assert.ok(graph.includes('adelay=3250|3250'), 'sfx should start at 3250ms');
    assert.ok(graph.includes('lowpass=f=850'), 'underwater reverb filter should be applied');

    // BGM sidechain ducking under VO
    assert.ok(graph.includes('asplit=2[vo_sc][vo_mix]'), 'VO bus should split to sidechain key');
    assert.ok(graph.includes('[bgm_raw][vo_sc]sidechaincompress='), 'BGM should duck via sidechaincompress');

    // Must use normalize=0 so amix doesn't crush loudness to -25 LUFS, followed by loudnorm I=-14
    assert.ok(graph.includes('normalize=0'), 'amix must disable automatic 1/N attenuation');
    assert.ok(graph.includes('loudnorm=I=-14:TP=-1.5:LRA=7'), 'master bus must normalize to -14 LUFS');
  });

  it('supports xfade transitions with accurate totalDuration and keeps clip audio with anti-pop fades when requested', () => {
    const clips = [
      videoClip('s1.mp4', 5),
      videoClip('s2.mp4', 5, {}, { transitionIn: 'dissolve', transitionDurationSec: 0.5 }),
      videoClip('s3.mp4', 4, {}, { transitionIn: 'fadeblack', transitionDurationSec: 0.4 }),
    ];
    const plan = buildStitchFilterGraph(clips, [], [], { keepClipAudio: true, vignette: true });
    const graph = plan.filters.join(';');

    assert.equal(Math.round(plan.totalDuration * 100) / 100, 13.1);
    assert.ok(graph.includes('xfade=transition=fade:duration=0.5:offset=4.5'));
    assert.ok(graph.includes('xfade=transition=fadeblack:duration=0.4:offset=9.1'));
    assert.ok(graph.includes('vignette=PI/5'));
    assert.ok(graph.includes('[0:a:0]') && graph.includes('afade=t=in:st=0:d=0.02'));
  });

  it('renders styled ASS subtitles with speaker colors/tags and title/episode/ending overlay cards', () => {
    assert.equal(hexToAssColor('#FFD700'), '&H0000D7FF&');
    assert.equal(hexToAssColor('invalid'), undefined);

    const ass = captions(
      [
        { start: 400, end: 2800, text: '东海怒涛，不可轻渡。', speaker: 'jingwei' },
        { start: 3000, end: 5200, text: '木石虽微，终填沧海！', speaker: 'nuwa', color: '#88CCFF', tag: '女娃' },
      ],
      720,
      1280,
      {
        preset: 'guofeng',
        speakerStyles: { jingwei: { color: '#F5C16C', tag: '精卫' } },
        overlayCards: [
          { kind: 'title', startMs: 0, endMs: 2600, title: '精卫·衔石', subtitle: '山海经短剧', episode: '第 1 集', style: 'guofeng' },
          { kind: 'ending', startMs: 57000, endMs: 60000, title: '未完待续', subtitle: '下集：西山衔木', style: 'guofeng' },
        ],
      },
    );

    assert.ok(ass.includes('Style: TitleCard,'));
    assert.ok(ass.includes('Style: EpisodeBadge,'));
    assert.ok(ass.includes('Style: EndingCard,'));
    assert.ok(ass.includes('【精卫】东海怒涛，不可轻渡。'));
    assert.ok(ass.includes('{\\fad(120,120)\\c&H006CC1F5&}【精卫】'));
    assert.ok(ass.includes('{\\fad(120,120)\\c&H00FFCC88&}【女娃】'));
    assert.ok(ass.includes('精卫·衔石'));
    assert.ok(ass.includes('第 1 集'));
    assert.ok(ass.includes('未完待续'));
  });

  it('buildResolvedStitchPlan preserves timeline startSec, roles, transitions, and packaging for cloud stitch', () => {
    const vid1Uuid = '11111111-1111-4111-8111-111111111111';
    const vo1Uuid = '22222222-2222-4222-8222-222222222222';
    const bgm1Uuid = '33333333-3333-4333-8333-333333333333';
    const plan = buildResolvedStitchPlan({
      nodes: [
        { id: 'v1', type: 'video', data: { outputAssets: [{ id: vid1Uuid, relativePath: `${vid1Uuid}.mp4` }] } },
        { id: 'v2', type: 'video', data: { outputAssets: [{ id: 'a-v2.mp4', relativePath: 'a-v2.mp4' }] } },
        { id: 'vo1', type: 'audio', data: { mode: 'text-to-speech', outputAssets: [{ id: vo1Uuid, relativePath: `${vo1Uuid}.mp3` }] } },
        { id: 'bgm1', type: 'audio', data: { mode: 'text-to-music', outputAssets: [{ id: bgm1Uuid, relativePath: `${bgm1Uuid}.mp3` }] } },
        {
          id: 'ed1',
          type: 'editor',
          data: {
            editorTimeline: {
              fps: 24,
              keepClipAudio: false,
              clips: [
                { track: 'video', sourceNodeId: 'v1', startSec: 0 },
                { track: 'video', sourceNodeId: 'v2', startSec: 5, transitionIn: 'dissolve', transitionDurationSec: 0.5 },
                { track: 'audio-vo', sourceNodeId: 'vo1', startSec: 1.2, volume: 1 },
                { track: 'audio-bgm', sourceNodeId: 'bgm1', startSec: 0, volume: 0.3 },
              ],
              subtitles: [{ startSec: 1.2, endSec: 4.0, text: '一句旁白', speaker: 'narrator' }],
            },
            packaging: {
              duckBgm: true,
              targetLufs: -14,
              titleCard: { title: '山海经', episode: '第一集', style: 'guofeng' },
            },
          },
        },
      ],
      edges: [],
      nodeId: 'ed1',
    });

    assert.deepEqual(plan.clips, [vid1Uuid, 'a-v2.mp4']);
    assert.equal(plan.clipConfigs[1].transitionIn, 'dissolve');
    assert.equal(plan.audioTracks.length, 2);
    assert.equal(plan.audioTracks[0].assetId, bgm1Uuid);
    assert.equal(plan.audioTracks[0].role, 'bgm');
    assert.equal(plan.audioTracks[0].startSec, 0);
    assert.equal(plan.audioTracks[1].assetId, vo1Uuid);
    assert.equal(plan.audioTracks[1].role, 'vo');
    assert.equal(plan.audioTracks[1].startSec, 1.2);
    assert.equal(plan.packaging.fps, 24);
    assert.equal(plan.packaging.keepClipAudio, false);
    assert.equal(plan.packaging.duckBgm, true);
    assert.equal(plan.packaging.titleCard?.title, '山海经');
    assert.equal(plan.subtitles.length, 1);
    assert.equal(plan.subtitles[0].start, 1200);
    assert.equal(plan.subtitles[0].speaker, 'narrator');
  });

  it('OPEND-9139: preserves 5-shot vertical column, label, and edge order when node IDs are scrambled', () => {
    // 1. Vertical column layout (S1..S5 stacked top-to-bottom with slight horizontal jitter and scrambled IDs)
    const verticalPlan = buildResolvedStitchPlan({
      nodes: [
        { id: 'v-zeta', type: 'video', position: { x: 960, y: 0 }, data: { label: 'S1 办公室甩锅', outputAssets: [{ id: 's1.mp4', relativePath: 's1.mp4' }] } },
        { id: 'v-echo', type: 'video', position: { x: 956, y: 300 }, data: { label: 'S2 被逼进电梯', outputAssets: [{ id: 's2.mp4', relativePath: 's2.mp4' }] } },
        { id: 'v-alpha', type: 'video', position: { x: 964, y: 600 }, data: { label: 'S3 停电拍门求救', outputAssets: [{ id: 's3.mp4', relativePath: 's3.mp4' }] } },
        { id: 'v-delta', type: 'video', position: { x: 958, y: 900 }, data: { label: 'S4 掏录音笔', outputAssets: [{ id: 's4.mp4', relativePath: 's4.mp4' }] } },
        { id: 'v-beta', type: 'video', position: { x: 962, y: 1200 }, data: { label: 'S5 反转定格', outputAssets: [{ id: 's5.mp4', relativePath: 's5.mp4' }] } },
        { id: 'ed1', type: 'editor', position: { x: 1400, y: 600 }, data: {} },
      ],
      edges: [
        { source: 'v-beta', target: 'ed1' },
        { source: 'v-alpha', target: 'ed1' },
        { source: 'v-zeta', target: 'ed1' },
        { source: 'v-delta', target: 'ed1' },
        { source: 'v-echo', target: 'ed1' },
      ],
      nodeId: 'ed1',
    });
    assert.deepEqual(verticalPlan.clips, ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4', 's5.mp4']);
    assert.deepEqual(verticalPlan.clipConfigs.map(c => c.assetId), ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4', 's5.mp4']);

    // 2. Missing coordinates: falls back to leading shot labels (S1..S5) rather than alphabetical ID sort
    const labelPlan = buildResolvedStitchPlan({
      nodes: [
        { id: 'v-zeta', type: 'video', data: { label: 'S1 办公室甩锅', outputAssets: [{ id: 's1.mp4', relativePath: 's1.mp4' }] } },
        { id: 'v-echo', type: 'video', data: { label: 'S2 被逼进电梯', outputAssets: [{ id: 's2.mp4', relativePath: 's2.mp4' }] } },
        { id: 'v-alpha', type: 'video', data: { label: 'S3 停电拍门求救', outputAssets: [{ id: 's3.mp4', relativePath: 's3.mp4' }] } },
        { id: 'v-delta', type: 'video', data: { label: 'S4 掏录音笔', outputAssets: [{ id: 's4.mp4', relativePath: 's4.mp4' }] } },
        { id: 'v-beta', type: 'video', data: { label: 'S5 反转定格', outputAssets: [{ id: 's5.mp4', relativePath: 's5.mp4' }] } },
        { id: 'ed1', type: 'editor', data: {} },
      ],
      edges: [
        { source: 'v-alpha', target: 'ed1' },
        { source: 'v-beta', target: 'ed1' },
        { source: 'v-zeta', target: 'ed1' },
        { source: 'v-delta', target: 'ed1' },
        { source: 'v-echo', target: 'ed1' },
      ],
      nodeId: 'ed1',
    });
    assert.deepEqual(labelPlan.clips, ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4', 's5.mp4']);

    // 3. Missing coordinates & labels: preserves original upstream edge order instead of scrambling by node ID
    const edgeOrderPlan = buildResolvedStitchPlan({
      nodes: [
        { id: 'v-zeta', type: 'video', data: { outputAssets: [{ id: 's1.mp4', relativePath: 's1.mp4' }] } },
        { id: 'v-echo', type: 'video', data: { outputAssets: [{ id: 's2.mp4', relativePath: 's2.mp4' }] } },
        { id: 'v-alpha', type: 'video', data: { outputAssets: [{ id: 's3.mp4', relativePath: 's3.mp4' }] } },
        { id: 'v-delta', type: 'video', data: { outputAssets: [{ id: 's4.mp4', relativePath: 's4.mp4' }] } },
        { id: 'v-beta', type: 'video', data: { outputAssets: [{ id: 's5.mp4', relativePath: 's5.mp4' }] } },
        { id: 'ed1', type: 'editor', data: {} },
      ],
      edges: [
        { source: 'v-zeta', target: 'ed1' },
        { source: 'v-echo', target: 'ed1' },
        { source: 'v-alpha', target: 'ed1' },
        { source: 'v-delta', target: 'ed1' },
        { source: 'v-beta', target: 'ed1' },
      ],
      nodeId: 'ed1',
    });
    assert.deepEqual(edgeOrderPlan.clips, ['s1.mp4', 's2.mp4', 's3.mp4', 's4.mp4', 's5.mp4']);
  });
});
