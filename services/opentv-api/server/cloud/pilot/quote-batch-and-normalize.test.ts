import assert from 'node:assert/strict';
import test from 'node:test';
import { Denied } from './access.ts';
import { isNonBillableQuotedNode, resolveQuoteBatchSelection } from './quotes.ts';
import { preprocessAuthorRequestBody } from '../routes/internal-canvas-normalize.ts';

test('OPEND-8556: resolveQuoteBatchSelection filters non-billable editor/director nodes out of mixed subset nodeIds', () => {
  const nodes = [
    { id: 'n-img', type: 'image', data: { label: 'Hero', model: 'opendesign:nano-banana-3' } },
    { id: 'n-vid', type: 'video', data: { label: 'Shot 1', model: 'opendesign:happywan' } },
    { id: 'n-vo', type: 'audio', data: { label: 'VO 1', model: 'opendesign:byteplus-tts-2' } },
    { id: 'n-edit', type: 'editor', data: { label: 'Final Stitch' } },
    { id: 'n-dir', type: 'director', data: { label: 'Director' } },
  ];

  assert.equal(isNonBillableQuotedNode(nodes[3]), true);
  assert.equal(isNonBillableQuotedNode(nodes[4]), true);
  assert.equal(isNonBillableQuotedNode(nodes[0]), false);

  // Mixed subset including an editor node skips n-edit without rejecting it for missing data.model
  const subset = resolveQuoteBatchSelection(nodes, { nodeIds: ['n-vid', 'n-vo', 'n-edit'] });
  assert.deepEqual(
    subset.selected.map(n => n.id),
    ['n-vid', 'n-vo'],
  );
  assert.deepEqual(subset.skippedNonBillableIds, ['n-edit']);
  assert.equal(subset.nodeScope, 'subset:n-vid,n-vo');

  // When remaining priced nodes cover all priced nodes on the canvas, canonical scope collapses to full-canvas (undefined)
  const fullWithEditor = resolveQuoteBatchSelection(nodes, { nodeIds: ['n-img', 'n-vid', 'n-vo', 'n-edit', 'n-dir'] });
  assert.equal(fullWithEditor.nodeScope, undefined);
  assert.deepEqual(
    fullWithEditor.selected.map(n => n.id),
    ['n-img', 'n-vid', 'n-vo'],
  );
  assert.deepEqual(fullWithEditor.skippedNonBillableIds, ['n-edit', 'n-dir']);
});

test('OPEND-8556: resolveQuoteBatchSelection rejects editor-only subsets with actionable non-billable message and still rejects unconfigured media nodes', () => {
  const nodes = [
    { id: 'n-img', type: 'image', data: { label: 'Hero', model: 'opendesign:nano-banana-3' } },
    { id: 'n-vo-missing', type: 'audio', data: { label: 'VO missing model' } },
    { id: 'n-edit', type: 'editor', data: { label: 'Final Stitch' } },
  ];

  // Editor-only subset explains clearly that editor nodes are non-billable (never suggests nano-banana-3)
  assert.throws(
    () => resolveQuoteBatchSelection(nodes, { nodeIds: ['n-edit'] }),
    (err: unknown) => {
      assert.ok(err instanceof Denied);
      assert.equal(err.status, 400);
      assert.equal(err.message, 'INVALID_BATCH');
      assert.match(err.detail ?? '', /non-billable structural\/editor/i);
      assert.doesNotMatch(err.detail ?? '', /nano-banana-3/);
      return true;
    },
  );

  // Audio/image/video node without data.model is STILL rejected cleanly
  assert.throws(
    () => resolveQuoteBatchSelection(nodes, { nodeIds: ['n-img', 'n-vo-missing', 'n-edit'] }),
    (err: unknown) => {
      assert.ok(err instanceof Denied);
      assert.equal(err.status, 400);
      assert.equal(err.message, 'INVALID_BATCH');
      assert.deepEqual(err.unpricedNodeIds, ['n-vo-missing']);
      assert.match(err.detail ?? '', /missing data\.model: n-vo-missing/);
      return true;
    },
  );

  // Unknown node ID is STILL rejected cleanly
  assert.throws(
    () => resolveQuoteBatchSelection(nodes, { nodeIds: ['n-img', 'ghost-id', 'n-edit'] }),
    (err: unknown) => {
      assert.ok(err instanceof Denied);
      assert.equal(err.status, 400);
      assert.deepEqual(err.missingNodeIds, ['ghost-id']);
      return true;
    },
  );
});

test('OPEND-8556: preprocessAuthorRequestBody lifts targetHandle/sourceHandle cleanly on connect_nodes and strips extras on disconnect_nodes', () => {
  const out = preprocessAuthorRequestBody({
    operations: [
      // 1. Nested edge + top-level targetHandle (previously leaked targetHandle to strictObject)
      {
        op: 'connect_nodes',
        edge: { source: 'kf-1', target: 'shot-1' },
        targetHandle: 'first_frame',
        sourceHandle: 'out',
        label: 'start',
      },
      // 2. Flat sourceNodeId / targetNodeId + targetHandle (previously missed sourceNodeId/targetNodeId)
      {
        op: 'connect',
        sourceNodeId: 'kf-2',
        targetNodeId: 'shot-1',
        targetHandle: 'last_frame',
      },
      // 3. disconnect_nodes with extra targetHandle + alias keys
      {
        op: 'disconnect',
        sourceNodeId: 'kf-1',
        targetNodeId: 'shot-1',
        targetHandle: 'first_frame',
      },
    ],
  }) as { operations: Array<Record<string, unknown>> };

  assert.deepEqual(out.operations[0], {
    op: 'connect_nodes',
    edge: {
      source: 'kf-1',
      target: 'shot-1',
      sourceHandle: 'out',
      targetHandle: 'first_frame',
      label: 'start',
    },
  });
  assert.equal('targetHandle' in out.operations[0], false);

  assert.deepEqual(out.operations[1], {
    op: 'connect_nodes',
    edge: {
      source: 'kf-2',
      target: 'shot-1',
      targetHandle: 'last_frame',
    },
  });
  assert.equal('targetHandle' in out.operations[1], false);

  assert.deepEqual(out.operations[2], {
    op: 'disconnect_nodes',
    source: 'kf-1',
    target: 'shot-1',
  });
  assert.equal('targetHandle' in out.operations[2], false);
});

test('preprocessAuthorRequestBody lifts type/action op aliases cleanly without clobbering flat add_node node.type', () => {
  const out = preprocessAuthorRequestBody({
    operations: [
      { type: 'update_node', nodeId: 'shot-1', data: { prompt: 'Updated prompt' } },
      { type: 'add_edge', source: 'img-1', target: 'shot-1', targetHandle: 'first_frame' },
      { action: 'delete_node', nodeId: 'old-1' },
      { op: 'add_node', id: 'img-2', type: 'image', label: 'Hero', prompt: 'Neon rain' },
    ],
  }) as { operations: Array<Record<string, unknown>> };

  assert.deepEqual(out.operations[0], {
    op: 'update_node',
    nodeId: 'shot-1',
    data: { prompt: 'Updated prompt' },
  });
  assert.equal('type' in out.operations[0], false);

  assert.deepEqual(out.operations[1], {
    op: 'connect_nodes',
    edge: { source: 'img-1', target: 'shot-1', targetHandle: 'first_frame' },
  });
  assert.equal('type' in out.operations[1], false);

  assert.deepEqual(out.operations[2], { op: 'delete_node', nodeId: 'old-1' });
  assert.equal('action' in out.operations[2], false);

  assert.equal(out.operations[3].op, 'add_node');
  assert.equal((out.operations[3].node as { type?: string }).type, 'image');
});
