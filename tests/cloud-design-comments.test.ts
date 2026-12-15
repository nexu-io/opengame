import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DesignProjects } from '../design-projects.ts';
import { buildDesignCommentBatchHandoff, designCommentsPrompt, type DesignComment, type DesignExportFormat, type DesignVersion } from '../shared/design-project.ts';
import type { DesignExportStore, DesignFileStore, DesignReceipt, DesignRecordStore, StoredDesignProject } from '../src/contracts/design-store.ts';

// Minimal valid 1x1 transparent PNG
const SAMPLE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG.toString('base64')}`;

function createMemoryCloudStores() {
  const projects = new Map<string, StoredDesignProject>();
  const versions = new Map<string, { currentVersionId: string | null; versions: DesignVersion[] }>();
  const commentsByProject = new Map<string, DesignComment[]>();
  const previewsByKey = new Map<string, Buffer>();
  const receipts = new Map<string, DesignReceipt>();
  const filesByProject = new Map<string, { revision: number; files: Map<string, Buffer> }>();

  const records: DesignRecordStore = {
    async list() { return Array.from(projects.values()); },
    async read(id) { return projects.get(id) ?? null; },
    async save(project) { projects.set(project.id, project); },
    async remove(id) { projects.delete(id); versions.delete(id); commentsByProject.delete(id); },
    async versions(id) { return versions.get(id) ?? { currentVersionId: null, versions: [] }; },
    async addVersion(id, version) {
      const log = versions.get(id) ?? { currentVersionId: null, versions: [] };
      log.versions.push(version);
      log.currentVersionId = version.id;
      versions.set(id, log);
    },
    async setCurrentVersion(id, versionId) {
      const log = versions.get(id) ?? { currentVersionId: null, versions: [] };
      log.currentVersionId = versionId;
      versions.set(id, log);
    },
    async comments(id) { return structuredClone(commentsByProject.get(id) ?? []); },
    async setComments(id, comments) { commentsByProject.set(id, structuredClone(comments)); },
    async readCommentPreview(id, commentId) { return previewsByKey.get(`${id}:${commentId}`) ?? null; },
    async saveCommentPreview(id, commentId, png) { previewsByKey.set(`${id}:${commentId}`, Buffer.from(png)); },
    async readReceipt(key) { return receipts.get(key) ?? null; },
    async writeReceipt(key, receipt) { if (!receipts.has(key)) receipts.set(key, receipt); },
    async withLock<T>(work: () => Promise<T>) { return work(); },
  };

  const files: DesignFileStore = {
    async snapshot(project) {
      const entry = filesByProject.get(project.id) ?? { revision: 1, files: new Map() };
      return {
        revision: String(entry.revision),
        files: Array.from(entry.files.entries()).map(([p, buf]) => ({
          path: p,
          size: buf.length,
          sha256: '0'.repeat(64),
          kind: p.endsWith('.html') ? 'html' as const : p.endsWith('.png') ? 'image' as const : 'text' as const,
        })),
      };
    },
    async revision(project) { return String(filesByProject.get(project.id)?.revision ?? 1); },
    async read(project, filePath) { return filesByProject.get(project.id)?.files.get(filePath) ?? null; },
    async create(project, initial) {
      filesByProject.set(project.id, { revision: 1, files: new Map(initial) });
      return { shelfProjectId: `shelf-${project.id}` };
    },
    async commit(project, change) {
      const entry = filesByProject.get(project.id) ?? { revision: 1, files: new Map() };
      if (String(entry.revision) !== change.basis) throw new Error('VERSION_CONFLICT');
      for (const [p, b] of change.puts) entry.files.set(p, b);
      for (const d of change.deletes) entry.files.delete(d);
      entry.revision += 1;
      filesByProject.set(project.id, entry);
      return this.snapshot(project);
    },
    async retain(_project, snapshot) { return { revision: snapshot.revision }; },
    async remove(project) { filesByProject.delete(project.id); },
    directory() { return undefined; },
  };

  const exportsStore: DesignExportStore = {
    async save() { return {}; },
    async read() { return null; },
    async latest(_id: string, _format: DesignExportFormat) { return null; },
    async removeProject() {},
  };

  return { records, files, exportsStore };
}

test('cloud design comments: stores PNG viewport snapshot and serves cloud fallback SVG without 501', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'od-cloud-comments-'));
  try {
    const stores = createMemoryCloudStores();
    const service = new DesignProjects(tmpDir);
    service.setStores({
      records: stores.records,
      files: stores.files,
      exports: stores.exportsStore,
      previewBase: id => `https://preview.example.com/design/raw/${id}/~t/om_dpt_tok/`,
    });

    const created = await service.create({ title: 'Cloud Page', scenario: 'prototype', requestId: 'req-create-1' });
    const anchor = {
      filePath: created.entry,
      viewport: { id: 'desktop' as const, width: 1280, height: 800 },
      slideIndex: 2,
      element: { selector: '#hero', tagName: 'h1', label: 'Hero Title', box: { x: 40, y: 80, width: 320, height: 64 } },
    };

    // 1. Comment created WITH captured PNG viewport snapshot
    const withPng = await service.createComment(created.id, {
      requestId: 'req-c1',
      text: 'Make heading larger',
      anchor,
      expectedRevision: created.revision,
      previewDataUrl: SAMPLE_PNG_DATA_URL,
    });
    assert.equal(withPng.comment.hasPreview, true);
    assert.equal(withPng.comment.sourceRevision, created.revision);

    const pngPreview = await service.renderCommentPreviewDetails(created.id, withPng.comment.id);
    assert.equal(pngPreview.contentType, 'image/png');
    assert.equal(pngPreview.slideIndex, 2);
    assert.deepEqual(pngPreview.image, SAMPLE_PNG);

    // 2. Comment created WITHOUT PNG snapshot still resolves cleanly in cloud (SVG fallback, no 501)
    const noPng = await service.createComment(created.id, {
      requestId: 'req-c2',
      text: 'Check spacing',
      anchor,
      expectedRevision: created.revision,
    });
    assert.equal(noPng.comment.hasPreview, undefined);

    const svgPreview = await service.renderCommentPreviewDetails(created.id, noPng.comment.id);
    assert.equal(svgPreview.contentType, 'image/svg+xml');
    assert.equal(svgPreview.slideIndex, 2);
    assert.match(svgPreview.image.toString('utf8'), /<svg[\s\S]*Slide 3[\s\S]*Hero Title/);

    // 3. Rejects non-PNG or malformed previewDataUrl
    await assert.rejects(
      service.createComment(created.id, {
        requestId: 'req-c3',
        text: 'Bad image',
        anchor,
        expectedRevision: created.revision,
        previewDataUrl: 'data:text/html;base64,PHNjcmlwdD4=',
      }),
      /previewDataUrl must be a base64 PNG data URL/,
    );

    // 4. Domain 1 <-> Domain 4 handoff: batch pending_review transition & openComments accounting
    const handoff = buildDesignCommentBatchHandoff(created, [withPng.comment, noPng.comment]);
    assert.deepEqual(handoff.commentIds, [withPng.comment.id, noPng.comment.id]);
    assert.ok(handoff.items[0]?.previewUrl?.includes(`/comments/${withPng.comment.id}/preview`));
    assert.equal(handoff.items[1]?.previewUrl, undefined);

    const promptText = designCommentsPrompt(created, [withPng.comment]);
    assert.match(promptText, /status=pending_review/);

    const batchRes = await service.updateCommentsStatus(created.id, [withPng.comment.id, noPng.comment.id], 'pending_review');
    assert.deepEqual(batchRes.updatedIds, [withPng.comment.id, noPng.comment.id]);
    assert.equal((await service.state(created.id)).openComments, 2, 'pending_review stays active until user resolves');

    const resolvedOne = await service.updateComment(created.id, withPng.comment.id, {
      status: 'resolved',
      expectedCommentRevision: batchRes.comments.find(c => c.id === withPng.comment.id)!.commentRevision,
    });
    assert.equal(resolvedOne.comment.status, 'resolved');
    assert.equal((await service.state(created.id)).openComments, 1);

    // 5. Atomic base64 image asset write alongside HTML (visual edit image upload)
    const writeRes = await service.write(created.id, {
      requestId: 'req-img-write-1',
      expectedRevision: created.revision,
      files: [
        { path: created.entry, content: '<!doctype html><html><body><img src="assets/visual-hero.png" /></body></html>' },
        { path: 'assets/visual-hero.png', content: SAMPLE_PNG.toString('base64'), encoding: 'base64' },
      ],
      summary: 'Visual image upload',
      source: 'manual',
    });
    assert.ok(writeRes.project.files.some(f => f.path === 'assets/visual-hero.png' && f.kind === 'image'));
    const writtenImg = await stores.files.read(created, 'assets/visual-hero.png');
    assert.deepEqual(writtenImg, SAMPLE_PNG);

    await assert.rejects(
      service.write(created.id, {
        requestId: 'req-img-write-bad',
        expectedRevision: writeRes.project.revision,
        files: [{ path: 'script.js', content: Buffer.from('alert(1)').toString('base64'), encoding: 'base64' }],
      }),
      /Base64 write is only supported for image assets/,
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
