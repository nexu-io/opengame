import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixtures.ts';
import { transport } from './http.ts';
import { pluginRoot } from '../hyperframes.ts';
import { superAgentConversations, type SuperAgentConversations } from '../gateway/super-agent.ts';
import { superAgentRuntimeFor } from '../server.ts';
import type { Phase1Service } from '../phase1.ts';

/** Records the phase-1 dispatches a test observes; guarded writes must never appear here. */
function stubPhase1(dispatched: Array<{ name: string; args: Record<string, unknown> }>) {
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    dispatched.push({ name, args });
    return { ok: true, tool: name, projectId: args.projectId };
  };
  return { call, callKernel: call } as unknown as Phase1Service;
}

/**
 * Holds a local Super Agent turn open on one Motion project so the soft lock has something to observe.
 * The held turn never touches phase-1 itself; it only keeps `findActiveMotionProjectTurn` live.
 */
async function holdMotionTurn(service: SuperAgentConversations, projectId: string, projectTitle: string) {
  let started!: () => void;
  const turnStarted = new Promise<void>(resolve => { started = resolve; });
  service.options.resolveAgent = async () => '/fake/claude';
  service.options.runClaude = async ({ signal }) => {
    started();
    await new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Agent conversation stopped')), { once: true });
    });
  };
  const chat = await service.create({
    engine: 'claude',
    initialArtifact: { kind: 'motion-project', projectId, title: projectTitle },
  });
  await service.start(
    chat.id,
    { requestId: 'req-local-soft-lock-hold', text: 'Keep editing this Motion project' },
    { origin: 'http://127.0.0.1:4173', phase1: () => ({} as Phase1Service) },
  );
  await turnStarted;
  return chat;
}

test('OPEND-6424: local /motion-api/phase1/call obeys the Super Agent soft lock', async () => {
  await fixture(async store => {
    const projectId = store.projectId;
    const before = await store.get();
    const dispatched: Array<{ name: string; args: Record<string, unknown> }> = [];
    const context = { runtimeRoot: pluginRoot, phase1: stubPhase1(dispatched) };
    const request = transport(store, context);
    const phase1Call = (name: string, args: Record<string, unknown> = {}) => request('/motion-api/phase1/call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, arguments: args }),
    });
    const service = superAgentConversations(store);
    try {
      const chat = await holdMotionTurn(service, projectId, 'Soft Lock Motion');
      assert.deepEqual(service.findActiveMotionProjectTurn(projectId), { chatId: chat.id, state: 'running' });

      // Project-writing tools are rejected with the shared 409 envelope before any dispatch, including
      // the legacy `motion_*` aliases an older Studio bundle can still send.
      const blockedWrites: Array<[string, Record<string, unknown>, string]> = [
        ['openmotion_assets_use', { action: 'import_to_project', assetId: 'asset-1', versionId: 'ver-1' }, 'assets import'],
        ['openmotion_assets_use', { action: 'install_component', name: 'hero-title' }, 'assets install'],
        ['motion_assets_use', { action: 'import_to_project', assetId: 'asset-1', versionId: 'ver-1' }, 'legacy assets import'],
        ['openmotion_assets', { action: 'install_component', name: 'hero-title' }, 'compat assets install'],
        ['openmotion_manage_project', { action: 'trash' }, 'manage trash'],
        ['motion_manage_project', { action: 'delete' }, 'legacy manage delete'],
        ['openmotion_manage_project', { action: 'rename', title: 'Window B' }, 'manage rename'],
        ['motion_edit_project', { instruction: 'stale window' }, 'legacy edit'],
        ['openmotion_restore_version', { versionId: 'ver-1' }, 'restore version'],
        ['openmotion_import_assets', { items: [] }, 'import assets'],
      ];
      for (const [name, args, label] of blockedWrites) {
        const blocked = await phase1Call(name, { ...args, projectId, requestId: 'req-window-b' });
        assert.equal(blocked.status, 409, label);
        const body = await blocked.json();
        assert.equal(body.code, 'PROJECT_AGENT_ACTIVE', label);
        assert.equal(body.applied, false, label);
        assert.equal(
          body.error,
          name.endsWith('manage_project') && args.action === 'rename'
            ? 'Super Agent is updating this project. Wait for the run to finish before renaming.'
            : 'Super Agent is updating this project. Wait for the run to finish before editing.',
          label,
        );
        // The local Studio bundle reads the top level; the cloud bridge nests the same turn under `details`.
        assert.deepEqual(body.activeAgentTurn, { chatId: chat.id, state: 'running' }, label);
        assert.deepEqual(body.details.activeAgentTurn, { chatId: chat.id, state: 'running' }, label);
      }
      assert.equal(dispatched.length, 0, 'blocked writes must never reach the phase-1 dispatcher');
      assert.deepEqual(await store.get(), before, 'blocked writes must not mutate the project');

      // A write naming another project stays allowed while this turn holds a different one.
      const unrelated = await phase1Call('openmotion_manage_project', {
        action: 'trash',
        projectId: crypto.randomUUID(),
        requestId: 'req-other-project',
      });
      assert.equal(unrelated.status, 200);
      dispatched.length = 0;

      // Read-only tools on the locked project keep working while the Agent holds the turn.
      for (const [name, args, label] of [
        ['openmotion_assets_use', { action: 'list' }, 'assets list'],
        ['openmotion_manage_project', { action: 'info', projectId }, 'manage info'],
        ['openmotion_get_project', { projectId }, 'get project'],
      ] as Array<[string, Record<string, unknown>, string]>) {
        const allowed = await phase1Call(name, args);
        assert.equal(allowed.status, 200, label);
      }
      assert.deepEqual(dispatched.map(entry => entry.name), [
        'openmotion_assets_use',
        'openmotion_manage_project',
        'openmotion_get_project',
      ]);
      dispatched.length = 0;

      // The local server's own project routes expose the same envelope while the turn is live.
      const blockedRename = await request(`/motion-api/projects/${projectId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'Window B' }),
      });
      assert.equal(blockedRename.status, 409);
      const renameBody = await blockedRename.json();
      assert.equal(renameBody.code, 'PROJECT_AGENT_ACTIVE');
      assert.deepEqual(renameBody.details.activeAgentTurn, { chatId: chat.id, state: 'running' });
      const blockedSave = await request('/motion-api/project', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedRevision: before.revision, files: [{ path: 'notes.md', content: 'stale' }] }),
      });
      assert.equal(blockedSave.status, 409);
      assert.deepEqual((await blockedSave.json()).details.activeAgentTurn, { chatId: chat.id, state: 'running' });

      // The Agent's own runtime path is in-process (`superAgentRuntimeFor(...).phase1()`), so it never
      // crosses this bridge and keeps writing while it holds the turn.
      const agentPhase1 = superAgentRuntimeFor(store, context, 'http://127.0.0.1:4173').phase1();
      const agentWrite = await agentPhase1.call('openmotion_edit_project', { projectId, requestId: 'req-agent' }) as { ok?: boolean };
      assert.equal(agentWrite.ok, true);
      assert.equal(dispatched.at(-1)?.name, 'openmotion_edit_project');
      dispatched.length = 0;

      // Once the turn ends the same browser write reaches the dispatcher again.
      await service.stop(chat.id, 'Test finished', 'cancelled');
      assert.equal(service.findActiveMotionProjectTurn(projectId), null);
      const unlocked = await phase1Call('openmotion_manage_project', { action: 'trash', projectId, requestId: 'req-window-b' });
      assert.equal(unlocked.status, 200);
      assert.deepEqual(dispatched.map(entry => entry.name), ['openmotion_manage_project']);
    } finally {
      await service.close();
    }
  });
});
