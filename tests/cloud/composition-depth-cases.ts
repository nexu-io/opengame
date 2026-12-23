import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';
import { workspaceBlobKey } from '../../src/infra/storage.ts';
import { commitProjectEdit } from '../../src/services/project-edit.ts';
import { ProjectFilesService } from '../../src/services/project-files-service.ts';
import { fileContentVersion, sha256Hex } from '../../src/studio/index.ts';
import { hydrateSnapshotFilesToDir } from '../../src/workers/render-export.ts';
import { buildProjectApiPath } from '../../studio/src/utils/projectRouting.ts';
import type { createStudioTestEnv as studioFixture } from './studio-diskless.test.ts';

export function registerCompositionDepthCases(createStudioTestEnv: typeof studioFixture) {
  for (const [name, compositionPath, error] of [
    ['an unmounted render entry with a relative path', './compositions/deep.html', /nested too deeply/],
    ['a missing render entry', './missing.html', /INVALID_PATH/],
  ] as const) {
    it('rejects ' + name + ' during hydration', async () => {
      const projectDir = await mkdtemp(path.join(os.tmpdir(), 'om-test-entry-'));
      try {
        const { storage, auth: { workspaceId } } = createStudioTestEnv();
        const files = [];
        for (const [file, html] of Object.entries({
          'index.html': '<main></main>',
          'compositions/deep.html': '<div>'.repeat(1001) + '</div>'.repeat(1001),
        })) {
          const digest = sha256Hex(html);
          await storage.putObject(workspaceBlobKey(workspaceId, digest), html, 'text/html');
          files.push({ path: file, blobScope: 'workspace' as const, sha256: digest, sizeBytes: html.length, mimeType: 'text/html' });
        }
        await assert.rejects(hydrateSnapshotFilesToDir({
          storage, workspaceId, projectDir, compositionPath, files,
        }), error);
      } finally {
        await rm(projectDir, { recursive: true, force: true });
      }
    });
  }

  for (const operation of ['split', 'insert', 'text patch'] as const) {
    it('rejects overdeep HTML before stamping for ' + operation, async (t) => {
      const env = createStudioTestEnv({ programmatic: true });
      const { projectId } = await env.workspace.createProject(env.auth);
      const path = 'index.html';
      const html = '<main data-composition-id="root" data-duration="8">' +
        '<img data-hf-id="clip" data-start="0" data-duration="4">' +
        '<div>'.repeat(1001) + '</div>'.repeat(1001) + '</main>';
      await env.files.commitChanges(env.auth, { projectId, ops: [
        { op: 'upsert_text', path, content: html },
        { op: 'upsert_text', path: 'child.html', content: '<main data-composition-id="child" data-duration="2"></main>' },
      ] });
      const expectedVersion = fileContentVersion(html);
      if (operation === 'text patch') {
        const files = new ProjectFilesService({ db: env.db, storage: env.storage, textPatchWrites: true });
        t.mock.method(files, 'commitTextEdits', () => { throw new Error('Unexpected text commit'); });
        await assert.rejects(commitProjectEdit(files, env.auth, projectId,
          { kind: 'moveClip', compositionPath: path, hfId: 'clip', start: 1 }, randomUUID(),
          { source: 'studio', versions: { [path]: expectedVersion }, writeToken: randomUUID() }), /nested too deeply/);
      } else {
        const split = operation === 'split';
        const route = split ? 'split-batch' : 'insert-composition/' + path;
        const body = split ? { files: [{ path, expectedVersion,
          targets: [{ target: { hfId: 'clip' }, splitTime: 2, elementStart: 0, elementDuration: 4 }] }] }
          : { sourcePath: 'child.html', expectedVersion, start: 2, track: 0 };
        const response = await env.studioApp.request(buildProjectApiPath(projectId, 'file-mutations/' + route), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        assert.equal(response.status, 400);
        assert.match(await response.text(), /nested too deeply/);
      }
      assert.equal((await env.files.readTextFile(env.auth, projectId, path))!.content, html);
    });
  }
}
