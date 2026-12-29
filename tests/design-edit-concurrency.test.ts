import assert from 'node:assert/strict';
import test from 'node:test';
import { DesignError } from '../design-projects.ts';
import { pluginRoot } from '../hyperframes.ts';
import { Phase1Service } from '../phase1.ts';
import { designRoutes } from '../shared/design-project.ts';
import { fixture } from './fixtures.ts';
import { designConcurrencyCases, seedDesignConcurrencyProject } from './fixtures/design-concurrency.ts';

for (const profile of ['legacy', 'kernel'] as const) {
  for (const scenario of designConcurrencyCases) {
    test(`Design ${profile} write rejects a stale snapshot when the ${scenario.name}`, () =>
      fixture(async store => {
        const { api, projectId, saveHuman } = await seedDesignConcurrencyProject(store, scenario.initial);
        const service = new Phase1Service(store, pluginRoot, {
          origin: () => 'http://127.0.0.1:4173',
          nativeUrl: () => undefined,
          openProject: async () => {},
          mutation: task => task(),
          cancel: async (_projectId, jobId) => ({ id: jobId, state: 'cancelled' }),
        });
        const file = { projectId, path: 'index.html' };
        const read = () => profile === 'legacy'
          ? service.call('openmotion_design_edit', { action: 'read_file', ...file })
          : service.callKernel('opendesign_file_read', { studio: 'design', ...file });
        const write = (requestId: string, expectedRevision: string, content: string) => {
          const args = { projectId, requestId, expectedRevision, files: [{ path: file.path, content }] };
          return profile === 'legacy'
            ? service.call('openmotion_design_edit', { action: 'write', ...args })
            : service.callKernel('opendesign_file_write', { action: 'write', studio: 'design', ...args });
        };
        const history = async () => {
          const response = await api(designRoutes.versions(projectId));
          assert.equal(response.status, 200);
          return response.json();
        };

        const observed = await read();
        assert.equal(observed.content, scenario.initial);
        const human = await saveHuman(scenario.human);
        assert.notEqual(human.revision, observed.revision);
        const humanHistory = await history();
        assert.equal(humanHistory.currentVersionId, human.versionId);

        await assert.rejects(
          () => write('stale-agent-draft', observed.revision, scenario.stale),
          (error: unknown) => {
            assert(error instanceof DesignError);
            assert.equal(error.code, 'VERSION_CONFLICT');
            assert.equal(error.status, 409);
            assert.match(error.message, /Re-read the affected files/);
            assert.match(error.message, /If a target was removed, leave it removed/);
            assert.match(error.message, /new requestId/);
            return true;
          },
        );
        assert.deepEqual(await history(), humanHistory);

        const fresh = await read();
        assert.equal(fresh.revision, human.revision);
        assert.equal(fresh.content, scenario.human);
        const saved = await write('rebased-agent-draft', fresh.revision, scenario.recovered);
        const persisted = await read();
        assert.equal(persisted.content, scenario.recovered);
        assert.equal(persisted.revision, saved.project.revision);
        const finalHistory = await history();
        assert.equal(finalHistory.currentVersionId, saved.project.versionId);
        assert.deepEqual(finalHistory.versions.slice(1), humanHistory.versions);
      }, false));
  }
}
