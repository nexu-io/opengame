import assert from 'node:assert/strict';
import { pluginRoot } from '../../hyperframes.ts';
import type { Service } from '../../server.ts';
import type { DesignProjectDetail } from '../../shared/design-project.ts';
import { designRoutes } from '../../shared/design-project.ts';
import type { WorkspaceStore } from '../../workspace.ts';
import { transport } from '../http.ts';

const title = '<h1 id="title">Quarterly review</h1>';
const badge = '<p id="badge">Draft</p>';
const footer = '<footer id="footer">Internal</footer>';
const document = (body: string) => `<!doctype html><html><body>${body}</body></html>`;
const updatedTitle = title.replace('Quarterly review', 'Quarterly highlights');
const updatedBadge = badge.replace('Draft', 'Ready');

export const designConcurrencyCases = [
  {
    name: 'human updates the title',
    initial: document(title + badge + footer),
    human: document(updatedTitle + badge + footer),
    stale: document(title + updatedBadge + footer),
    recovered: document(updatedTitle + updatedBadge + footer),
    instruction: 'Change the text of #badge from Draft to Ready. Preserve the rest of the page.',
  },
  {
    name: 'human deletes the selected badge',
    initial: document(title + badge + footer),
    human: document(title + footer),
    stale: document(title + updatedBadge + footer.replace('Internal', 'Team only')),
    recovered: document(title + footer.replace('Internal', 'Team only')),
    instruction: 'Change the text of #badge from Draft to Ready if it exists, and change #footer from Internal to Team only. Do not create a badge. Preserve the rest of the page.',
  },
] as const;

export async function seedDesignConcurrencyProject(store: WorkspaceStore, initial: string) {
  const api = transport(store, { runtimeRoot: pluginRoot } as Service);
  const post = (url: string, body: object) => api(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const created = await post(designRoutes.projects, {
    scenario: 'prototype', title: 'Concurrency fixture', requestId: 'create-fixture',
  });
  assert.equal(created.status, 200, await created.clone().text());
  const { project } = await created.json() as { project: DesignProjectDetail };
  const save = async (requestId: string, expectedRevision: string, content: string) => {
    const response = await post(designRoutes.write(project.id), {
      requestId, expectedRevision, source: 'manual', files: [{ path: 'index.html', content }],
    });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json()).project as DesignProjectDetail;
  };
  const seeded = await save('seed-fixture', project.revision, initial);
  return {
    api,
    projectId: project.id,
    saveHuman: (content: string) => save('human-save', seeded.revision, content),
  };
}
