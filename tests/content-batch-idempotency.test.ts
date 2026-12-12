import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ContentBatchService, type BatchExecutionHost } from '../gateway/content-batch.ts';

async function withBatchService(run: (service: ContentBatchService) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), 'opengame-batch-idempotency-'));
  const service = new ContentBatchService(dir);
  try {
    await run(service);
  } finally {
    await service.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('ContentBatchService rejects duplicate explicit item ids and duplicate pipeline step ids', () =>
  withBatchService(async service => {
    await assert.rejects(
      () =>
        service.create({
          title: 'Duplicate explicit item ids',
          mode: 'mcp-pipeline',
          pipeline: [{ id: 'step1', tool: 'openmotion_create_project', arguments: {} }],
          items: [
            { id: 'dup', label: 'First' },
            { id: 'dup', label: 'Second' },
          ],
        }),
      /INVALID_ARGUMENT:.*Duplicate item id/i,
    );

    const sharedPrefix = 'x'.repeat(80);
    await assert.rejects(
      () =>
        service.create({
          title: 'Post-truncation duplicate item ids',
          mode: 'mcp-pipeline',
          pipeline: [{ id: 'step1', tool: 'openmotion_create_project', arguments: {} }],
          items: [
            { id: `${sharedPrefix}-a`, label: 'First' },
            { id: `${sharedPrefix}-b`, label: 'Second' },
          ],
        }),
      /INVALID_ARGUMENT:.*Duplicate item id/i,
    );

    await assert.rejects(
      () =>
        service.create({
          title: 'Duplicate step ids',
          mode: 'mcp-pipeline',
          pipeline: [
            { id: 'create', tool: 'openmotion_create_project', arguments: {} },
            { id: 'create', tool: 'openmotion_get_project', arguments: {} },
          ],
          items: [{ id: 'only', label: 'Only' }],
        }),
      /INVALID_ARGUMENT:.*Duplicate pipeline step id/i,
    );
  }));

test('ContentBatchService avoids fallback item-N collisions with explicit item ids', () =>
  withBatchService(async service => {
    const host: BatchExecutionHost = {
      callMcpTool: async (_tool, args) => ({
        projectId: `proj-${String(args.title)}`,
      }),
      runAgentOptimization: async () => ({ chatId: 'chat-unused' }),
    };

    const { batch } = await service.create(
      {
        title: 'Mixed explicit and default item ids',
        mode: 'mcp-pipeline',
        concurrency: 2,
        pipeline: [
          {
            id: 'create',
            tool: 'openmotion_create_project',
            arguments: { title: '{{item.label}}' },
          },
        ],
        items: [
          { id: 'item-2', label: 'Alpha' },
          { label: 'Beta' },
        ],
        autoStart: true,
        wait: true,
      },
      host,
    );

    assert.equal(batch.state, 'completed');
    assert.equal(batch.counts.completed, 2);
    assert.equal(batch.counts.pending, 0);
    assert.equal(new Set(batch.items.map(item => item.id)).size, 2);
    assert.equal(batch.items[0].id, 'item-2');
    assert.equal(batch.items[0].state, 'completed');
    assert.equal(batch.items[0].outputs[0]?.id, 'proj-Alpha');
    assert.equal(batch.items[1].state, 'completed');
    assert.equal(batch.items[1].outputs[0]?.id, 'proj-Beta');
  }));

test('ContentBatchService derives distinct downstream requestIds for items sharing an 8-char prefix or sanitized chars', () =>
  withBatchService(async service => {
    const seenRequestIds = new Map<string, string>();
    const host: BatchExecutionHost = {
      callMcpTool: async (_tool, args) => {
        seenRequestIds.set(String(args.title), String(args.requestId));
        return { projectId: `proj-${String(args.title)}` };
      },
      runAgentOptimization: async () => ({ chatId: 'chat-unused' }),
    };

    const { batch } = await service.create(
      {
        title: 'Distinct derived requestIds',
        mode: 'mcp-pipeline',
        concurrency: 2,
        pipeline: [
          {
            id: 'create',
            tool: 'openmotion_create_project',
            arguments: { title: '{{item.label}}' },
          },
        ],
        items: [
          { id: 'campaign-alpha', label: 'Campaign Alpha' },
          { id: 'campaign-beta', label: 'Campaign Beta' },
          { id: 'item/1', label: 'Slash Item' },
          { id: 'item:1', label: 'Colon Item' },
        ],
        autoStart: true,
        wait: true,
      },
      host,
    );

    assert.equal(batch.state, 'completed');
    assert.equal(seenRequestIds.size, 4);
    for (const reqId of seenRequestIds.values()) {
      assert.match(reqId, /^[\w-]{1,100}$/);
    }
    assert.equal(new Set(seenRequestIds.values()).size, 4);
  }));

test('ContentBatchService preserves requestId idempotency for Object.prototype property names', () =>
  withBatchService(async service => {
    for (const requestId of ['__proto__', 'constructor', 'toString']) {
      const first = await service.create({
        requestId,
        title: `Prototype key ${requestId}`,
        mode: 'mcp-pipeline',
        pipeline: [{ id: 'create', tool: 'openmotion_create_project', arguments: {} }],
        items: [{ id: 'v1', label: 'Variant 1' }],
      });
      assert.equal(first.replayed, false);

      const second = await service.create({
        requestId,
        title: `Prototype key ${requestId} retry`,
        mode: 'mcp-pipeline',
        pipeline: [{ id: 'create', tool: 'openmotion_create_project', arguments: {} }],
        items: [{ id: 'v1', label: 'Variant 1' }],
      });
      assert.equal(second.replayed, true, `expected requestId "${requestId}" to replay`);
      assert.equal(second.batch.id, first.batch.id);
    }
  }));
