import assert from 'node:assert/strict';
import test from 'node:test';
import type { CanvasEdge, CanvasNode } from '../../../../../packages/opentv-shared/types.ts';
import { classifyNodeOverlap, findAutoReadyEditorNodeIds } from './quotes.ts';

function makeNode(
  id: string,
  type: CanvasNode['type'],
  data: Record<string, unknown>,
): CanvasNode {
  return {
    id,
    type,
    position: { x: 0, y: 0 },
    data: data as CanvasNode['data'],
  };
}

test('findAutoReadyEditorNodeIds skips editor on early stages and auto-includes it on the final stage (OPEND-8699)', () => {
  const nodes: CanvasNode[] = [
    makeNode('img-1', 'image', { model: 'nano-banana-3', status: 'completed', outputAssets: [{ id: 'a1', kind: 'image', relativePath: 'a1.png' }] }),
    makeNode('vid-1', 'video', { model: 'happywan', status: 'idle' }),
    makeNode('aud-1', 'audio', { model: 'byteplus-tts', status: 'idle' }),
    makeNode('editor-1', 'editor', { label: '终剪合成' }),
  ];
  const edges: CanvasEdge[] = [
    { id: 'e1', source: 'img-1', target: 'vid-1' },
    { id: 'e2', source: 'vid-1', target: 'editor-1' },
    { id: 'e3', source: 'aud-1', target: 'editor-1' },
  ];
  const renderableEditors = new Set(['editor-1']);

  // Stage 1: only quoting img-1 while vid-1 and aud-1 are still idle -> editor-1 must NOT run yet.
  assert.deepEqual(
    findAutoReadyEditorNodeIds({ nodes, edges }, new Set(['img-1']), renderableEditors),
    [],
  );

  // Partial Stage 2: quoting vid-1 while aud-1 is still idle -> editor-1 must NOT run yet.
  assert.deepEqual(
    findAutoReadyEditorNodeIds({ nodes, edges }, new Set(['vid-1']), renderableEditors),
    [],
  );

  // Final stage: img-1 already completed, quoting vid-1 + aud-1 -> editor-1 MUST auto-enqueue!
  assert.deepEqual(
    findAutoReadyEditorNodeIds({ nodes, edges }, new Set(['vid-1', 'aud-1']), renderableEditors),
    ['editor-1'],
  );

  // If img-1 was marked stale, it is not completed -> editor-1 waits.
  const staleNodes = nodes.map((n) => (n.id === 'img-1' ? { ...n, data: { ...n.data, stale: true } } : n));
  assert.deepEqual(
    findAutoReadyEditorNodeIds({ nodes: staleNodes, edges }, new Set(['vid-1', 'aud-1']), renderableEditors),
    [],
  );
});

test('classifyNodeOverlap distinguishes active, completed, and unfinished nodes (OPEND-8697)', () => {
  const nodes = [
    makeNode('img-done', 'image', { model: 'nano-banana-3', status: 'completed', outputAssets: [{ id: 'a1' }] }),
    makeNode('img-stale', 'image', { model: 'nano-banana-3', status: 'completed', stale: true, outputAssets: [{ id: 'a2' }] }),
    makeNode('vid-active-db', 'video', { model: 'happywan', status: 'idle' }),
    makeNode('vid-running-ui', 'video', { model: 'happywan', status: 'running' }),
    makeNode('vid-idle', 'video', { model: 'happywan', status: 'idle' }),
  ];
  const all = new Set(nodes.map((n) => n.id));
  const overlap = classifyNodeOverlap(nodes, all, new Set(['vid-active-db']));
  assert.deepEqual(overlap.activeNodeIds, ['vid-active-db', 'vid-running-ui']);
  assert.deepEqual(overlap.completedNodeIds, ['img-done']);
  assert.deepEqual(overlap.unfinishedNodeIds, ['img-stale', 'vid-idle']);

  // Full coverage case (18 completed + 21 active = 0 unfinished).
  const coveredOnly = new Set(['img-done', 'vid-active-db', 'vid-running-ui']);
  const covered = classifyNodeOverlap(nodes, coveredOnly, new Set(['vid-active-db']));
  assert.equal(covered.unfinishedNodeIds.length, 0);
  assert.equal(covered.activeNodeIds.length, 2);
  assert.equal(covered.completedNodeIds.length, 1);
});
