import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasDocument, CanvasNode } from '../../opentv-shared/types.ts';
import {
  buildInitialTimelineFromCanvas,
  computeTimelineDuration,
  findUpstreamPosterAsset,
  resolveAudioTrackKind,
} from '../web/src/components/workbenches/videoeditor/timelineUtils.ts';
import { canPreviewTemplateCanvas } from '../web/src/components/home/templateHelpers.ts';

function makeNode(partial: Partial<CanvasNode> & Pick<CanvasNode, 'id' | 'type'>): CanvasNode {
  return {
    id: partial.id,
    type: partial.type,
    position: partial.position ?? { x: 0, y: 0 },
    data: {
      label: partial.id,
      status: 'completed',
      ...(partial.data ?? {}),
    },
  };
}

test('OPEND-8708: BGM audio nodes with data.role="bgm" or music model route to A2 (audio-bgm) at 0s instead of A1 after dialogue', () => {
  const videoNode = makeNode({
    id: 'v-1',
    type: 'video',
    position: { x: 200, y: 0 },
    data: {
      label: 'Shot 1',
      durationSec: 10,
      outputAssets: [{ id: 'a-v1', kind: 'video', relativePath: 'v1.mp4', name: 'v1.mp4', durationSec: 10 }],
    },
  });
  const voNode = makeNode({
    id: 'vo-1',
    type: 'audio',
    position: { x: 220, y: 100 },
    data: {
      label: 'VO 1',
      mode: 'text-to-speech',
      model: 'doubao-tts',
      outputAssets: [{ id: 'a-vo1', kind: 'audio', relativePath: 'vo1.mp3', name: 'vo1.mp3', durationSec: 8 }],
    },
  });
  const bgmByRole = makeNode({
    id: 'bgm-1',
    type: 'audio',
    position: { x: 300, y: 200 },
    data: {
      label: 'BGM',
      role: 'bgm',
      model: 'elevenlabs-music-v2',
      durationSec: 10,
      outputAssets: [{ id: 'a-bgm1', kind: 'audio', relativePath: 'bgm1.mp3', name: 'bgm1.mp3', durationSec: 10 }],
    },
  });
  const sfxByRole = makeNode({
    id: 'sfx-1',
    type: 'audio',
    position: { x: 320, y: 300 },
    data: {
      label: 'SFX',
      role: 'sfx',
      outputAssets: [{ id: 'a-sfx1', kind: 'audio', relativePath: 'sfx1.mp3', name: 'sfx1.mp3', durationSec: 2 }],
    },
  });
  const editorNode = makeNode({
    id: 'editor-1',
    type: 'editor',
    position: { x: 600, y: 0 },
    data: { label: 'Final Cut', aspectRatio: '9:16' },
  });

  assert.equal(resolveAudioTrackKind(bgmByRole), 'audio-bgm');
  assert.equal(resolveAudioTrackKind(sfxByRole), 'audio-sfx');
  assert.equal(resolveAudioTrackKind(voNode), 'audio-vo');

  const canvas: CanvasDocument = {
    id: 'c1',
    projectId: 'p1',
    name: 'Canvas 1',
    createdAt: '2026-12-23T00:00:00Z',
    updatedAt: '2026-12-23T00:00:00Z',
    nodes: [videoNode, voNode, bgmByRole, sfxByRole, editorNode],
    edges: [
      { id: 'e1', source: 'v-1', target: 'editor-1' },
      { id: 'e2', source: 'vo-1', target: 'editor-1' },
      { id: 'e3', source: 'bgm-1', target: 'editor-1' },
      { id: 'e4', source: 'sfx-1', target: 'editor-1' },
    ],
  };

  const timeline = buildInitialTimelineFromCanvas('editor-1', canvas, 'p1');
  const bgmClip = timeline.clips.find((c) => c.sourceNodeId === 'bgm-1');
  const voClip = timeline.clips.find((c) => c.sourceNodeId === 'vo-1');
  const sfxClip = timeline.clips.find((c) => c.sourceNodeId === 'sfx-1');

  assert.equal(voClip?.track, 'audio-vo');
  assert.equal(voClip?.startSec, 0);
  assert.equal(bgmClip?.track, 'audio-bgm');
  assert.equal(bgmClip?.startSec, 0);
  assert.equal(bgmClip?.volume, 0.25);
  assert.equal(sfxClip?.track, 'audio-sfx');
  // Total duration matches video+BGM (10s), NOT 8s + 10s = 18s with black tail!
  assert.equal(computeTimelineDuration(timeline), 10);
});

test('OPEND-8704: findUpstreamPosterAsset resolves keyframe image from inputAssets or upstream image node', () => {
  const kf = makeNode({
    id: 'kf-1',
    type: 'image',
    data: {
      label: 'KF 1',
      outputAssets: [{ id: 'img-1', kind: 'image', relativePath: 'kf1.png', name: 'kf1.png' }],
    },
  });
  const vidFromEdge = makeNode({
    id: 'v-1',
    type: 'video',
    data: {
      label: 'V1',
      outputAssets: [{ id: 'vid-1', kind: 'video', relativePath: 'v1.mp4', name: 'v1.mp4' }],
    },
  });
  const vidFromInput = makeNode({
    id: 'v-2',
    type: 'video',
    data: {
      label: 'V2',
      inputAssets: [{ id: 'img-in', kind: 'image', relativePath: 'in2.png', name: 'in2.png' }],
      outputAssets: [{ id: 'vid-2', kind: 'video', relativePath: 'v2.mp4', name: 'v2.mp4' }],
    },
  });
  const canvas: Pick<CanvasDocument, 'nodes' | 'edges'> = {
    nodes: [kf, vidFromEdge, vidFromInput],
    edges: [{ id: 'e1', source: 'kf-1', target: 'v-1' }],
  };

  assert.equal(findUpstreamPosterAsset(canvas, 'v-1')?.relativePath, 'kf1.png');
  assert.equal(findUpstreamPosterAsset(canvas, 'v-2')?.relativePath, 'in2.png');
  assert.equal(findUpstreamPosterAsset(canvas, 'missing'), undefined);
});

test('OPEND-8696: canPreviewTemplateCanvas hides Preview Canvas for agent-remix or 0-node empty templates', () => {
  assert.equal(
    canPreviewTemplateCanvas({
      serverTemplateId: 'tpl-empty',
      workflowMode: 'agent-remix',
      hasBundle: false,
      nodeCount: 0,
    }),
    false,
  );
  assert.equal(
    canPreviewTemplateCanvas({
      serverTemplateId: 'tpl-zero-official',
      isOfficial: true,
      hasBundle: false,
      nodeCount: 0,
    }),
    false,
  );
  assert.equal(
    canPreviewTemplateCanvas({
      serverTemplateId: 'tpl-real-canvas',
      workflowMode: 'canvas',
      hasBundle: true,
      nodeCount: 12,
    }),
    true,
  );
  assert.equal(
    canPreviewTemplateCanvas({
      serverTemplateId: undefined,
      hasBundle: true,
      nodeCount: 12,
    }),
    false,
  );
});
