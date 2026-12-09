import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadLibrarySkills } from '../../shared/library-skill-catalog.ts';
import { CloudError } from '../../src/contracts/errors.ts';
import { randomUUID } from 'node:crypto';
import { findAttachableMotionProject, motionAttachmentCatalog, type MotionAttachmentCatalogSource } from '../../src/services/motion-attachment-catalog.ts';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const templates: MotionAttachmentCatalogSource['catalog'] = {
  async getTemplate(id: string) {
    if (id === 'tpl-1') return { title: 'Product launch' } as Awaited<ReturnType<MotionAttachmentCatalogSource['catalog']['getTemplate']>>;
    if (id === 'broken') throw new CloudError('STORAGE_ERROR', 'catalog database down', { status: 500 });
    if (id === 'BAD ID') throw new CloudError('INVALID_ARGUMENT', 'invalid template id', { status: 400 });
    throw new CloudError('NOT_FOUND', `Template '${id}' not found`, { status: 404 });
  },
};

describe('Skill and template lookup for cloud turn attachments (OPEND-6350)', () => {
  const lookup = motionAttachmentCatalog(() => ({ catalog: templates, runtimeRoot: ROOT }));

  it('names a library Skill by its title and a technique card by its technique', async () => {
    const library = (await loadLibrarySkills(ROOT, false))[0];
    assert.deepEqual(await lookup.skill(library.id), { title: library.title });
    const godot = await lookup.skill('godot');
    assert.ok(godot?.technique, 'godot is a Skills page technique card');
    assert.equal(typeof godot.title, 'string');
    assert.equal(await lookup.skill('no-such-skill'), null);
  });

  it('tells a missing template from a catalog failure', async () => {
    assert.deepEqual(await lookup.template('tpl-1'), { title: 'Product launch' });
    assert.equal(await lookup.template('gone'), null);
    assert.equal(await lookup.template('BAD ID'), null);
    await assert.rejects(lookup.template('broken'), /catalog database down/);
  });

  it('is unavailable, not empty, before the api binds its catalog', async () => {
    const unbound = motionAttachmentCatalog(() => undefined);
    for (const call of [unbound.skill('godot'), unbound.template('tpl-1')]) {
      await assert.rejects(call, (error: unknown) => error instanceof CloudError && error.status === 503);
    }
  });

  it('needs the Skills page cards in the runtime root, which the api image ships', async () => {
    const bare = await mkdtemp(path.join(tmpdir(), 'motion-catalog-'));
    try {
      const withoutCards = motionAttachmentCatalog(() => ({ catalog: templates, runtimeRoot: bare }));
      assert.equal(await withoutCards.skill('godot'), null);
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
    const dockerfile = await readFile(path.join(ROOT, 'deploy/Dockerfile.services'), 'utf8');
    const prodBase = dockerfile.slice(dockerfile.indexOf('AS prod-base'));
    assert.match(prodBase, /^COPY studio\/src\/motion\/skillCatalog\.ts \.\/studio\/src\/motion\/skillCatalog\.ts$/m);
    assert.match(prodBase, /^COPY library\/skills\/ \.\/library\/skills\/$/m);
  });
});

describe('Motion project lookup for cloud turn attachments (OPEND-6673)', () => {
  const connectionString = process.env.OPENMOTION_TEST_DATABASE_URL;

  it('finds only a project of the workspace that is not in the trash', { skip: !connectionString }, async () => {
    const { createDbHandle } = await import('../../src/db/client.ts');
    const { runMigrations } = await import('../../src/db/migrate.ts');
    await runMigrations({ connectionString });
    const { pool, db, close } = createDbHandle({ connectionString: connectionString! });
    const user = randomUUID(), workspace = randomUUID(), other = randomUUID(), session = randomUUID(), otherSession = randomUUID();
    const live = randomUUID(), trashed = randomUUID(), theirs = randomUUID();
    try {
      await pool.query('INSERT INTO users(id,oidc_sub,display_name) VALUES ($1,$2,$2)', [user, user]);
      for (const [id, sessionId] of [[workspace, session], [other, otherSession]]) {
        await pool.query('INSERT INTO workspaces(id,slug,name,owner_user_id) VALUES ($1,$2,$2,$3)', [id, id, user]);
        await pool.query("INSERT INTO sessions(id,workspace_id,title) VALUES ($1,$2,'test')", [sessionId, id]);
      }
      const insert = (id: string, workspaceId: string, sessionId: string, title: string, isTrashed = false) => pool.query(
        'INSERT INTO projects(id,workspace_id,session_id,title,revision,trashed,trashed_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [id, workspaceId, sessionId, title, '0'.repeat(64), isTrashed, isTrashed ? new Date() : null],
      );
      await insert(live, workspace, session, 'Promo cut');
      await insert(trashed, workspace, session, 'Old cut', true);
      await insert(theirs, other, otherSession, 'Their cut');

      assert.deepEqual(await findAttachableMotionProject(db, workspace, live), { title: 'Promo cut' });
      assert.equal(await findAttachableMotionProject(db, workspace, trashed), null, 'a project in the trash');
      assert.equal(await findAttachableMotionProject(db, workspace, theirs), null, 'a project of another workspace');
      assert.equal(await findAttachableMotionProject(db, workspace, randomUUID()), null, 'a project that does not exist');
      assert.equal(await findAttachableMotionProject(db, workspace, 'not-a-uuid'), null, 'a malformed ID');
    } finally {
      await close();
    }
  });
});
