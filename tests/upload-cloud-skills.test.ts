import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildPilotInstructions } from '../gateway/cloud/pilot/instructions.ts';
import { validatePrismSchema } from '../scripts/check-skills-v2.ts';
import {
  buildSkillInstructions,
  buildSkillPackage,
  CLOUD_SKILLS,
  frontMatterValue,
  packageDigest,
  publishSkillPackage,
  SKILL_PACKAGE_LOCALE,
  SKILL_PACKAGE_SCHEMA,
  type SkillPackage,
} from '../scripts/upload-cloud-skills.ts';

const script = path.join(import.meta.dirname, '../scripts/upload-cloud-skills.ts');
const sha256 = (text: string) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

test('cloud Skill package carries bundled L1+L2 instructions and each Skill file in stable order', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cloud-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const game = '---\nname: sample-game\ndescription: "Build single-player browser games."\n---\n# Game\n';
  const media = '---\nname: sample-media\ndescription: >-\n  Run media\n  capabilities.\nlicense: MIT\n---\n';
  await mkdir(path.join(root, 'sample-game/references'), { recursive: true });
  await mkdir(path.join(root, 'sample-media'), { recursive: true });
  await writeFile(path.join(root, 'sample-game/SKILL.md'), game);
  await writeFile(path.join(root, 'sample-game/references/b.md'), 'b');
  await writeFile(path.join(root, 'sample-game/references/a.md'), 'a');
  await writeFile(path.join(root, 'sample-game/.DS_Store'), 'junk');
  await writeFile(path.join(root, 'sample-media/SKILL.md'), media);

  const customPrompt = '<business_instructions>\nL1\n</business_instructions>\n\n<host_environment>\nL2\n</host_environment>';
  const skillPackage = await buildSkillPackage(root, ['sample-game', 'sample-media'], { instructions: customPrompt });
  assert.deepEqual(skillPackage, {
    instructions: {
      content: customPrompt,
      sha256: sha256(customPrompt),
      size: Buffer.byteLength(customPrompt, 'utf8'),
    },
    skills: [
      {
        name: 'sample-game',
        description: 'Build single-player browser games.',
        files: [
          { path: 'sample-game/SKILL.md', content: game, sha256: sha256(game), size: Buffer.byteLength(game) },
          { path: 'sample-game/references/a.md', content: 'a', sha256: sha256('a'), size: 1 },
          { path: 'sample-game/references/b.md', content: 'b', sha256: sha256('b'), size: 1 },
        ],
      },
      {
        name: 'sample-media',
        description: 'Run media capabilities.',
        files: [
          { path: 'sample-media/SKILL.md', content: media, sha256: sha256(media), size: Buffer.byteLength(media) },
        ],
      },
    ],
  });
  assert.deepEqual(validatePrismSchema(skillPackage, SKILL_PACKAGE_SCHEMA), []);
  assert.equal(
    packageDigest(skillPackage),
    packageDigest(await buildSkillPackage(root, ['sample-game', 'sample-media'], { instructions: customPrompt })),
  );

  // Skill-only packages and Prism empty-version initializations `{ skills: [] }` remain schema-valid
  const skillOnly = await buildSkillPackage(root, ['sample-game'], { instructions: null });
  assert.equal('instructions' in skillOnly, false);
  assert.deepEqual(validatePrismSchema(skillOnly, SKILL_PACKAGE_SCHEMA), []);
  assert.deepEqual(validatePrismSchema({ skills: [] }, SKILL_PACKAGE_SCHEMA), []);
  assert.deepEqual(SKILL_PACKAGE_SCHEMA.required, ['skills']);

  // Malformed instructions fields fail schema validation
  assert.ok(
    validatePrismSchema({ instructions: { content: 'hi', sha256: 'bad', size: 2 }, skills: [] }, SKILL_PACKAGE_SCHEMA).length > 0,
  );

  await symlink(path.join(root, 'sample-game/SKILL.md'), path.join(root, 'sample-media/linked.md'));
  await assert.rejects(buildSkillPackage(root, ['sample-media']), /Symlinks are not packaged: sample-media\/linked\.md/);
  await rm(path.join(root, 'sample-media/linked.md'));
  await writeFile(path.join(root, 'sample-media/cover.png'), Buffer.from([0x89, 0x50, 0xff, 0xfe]));
  await assert.rejects(buildSkillPackage(root, ['sample-media']), /Only UTF-8 text files are packaged: sample-media\/cover\.png/);
});

test('front matter name must match the Skill directory', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'cloud-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'renamed'));
  await writeFile(path.join(root, 'renamed/SKILL.md'), '---\nname: other\ndescription: x\n---\n');
  await assert.rejects(buildSkillPackage(root, ['renamed']), /Skill name must match its directory/);
  assert.equal(frontMatterValue('---\nname: \'quoted\'\n---\n', 'name'), 'quoted');
});

test('dry run writes the 8 skills-v2 package with generalized L1+L2 instructions and --publish needs a version', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cloud-skills-out-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = path.join(dir, 'package.json');
  const dry = spawnSync(process.execPath, ['--experimental-strip-types', script, '--out', out], { encoding: 'utf8' });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /Prism resource: 01306d95-1eac-45cd-a2f4-35759cd20c0d/);
  assert.match(dry.stdout, /Instructions: \d+ bytes/);
  assert.match(dry.stdout, /Dry run: nothing was uploaded\./);

  const skillPackage = JSON.parse(await readFile(out, 'utf8')) as SkillPackage;
  assert.deepEqual(validatePrismSchema(skillPackage, SKILL_PACKAGE_SCHEMA), []);
  assert.deepEqual(
    skillPackage.skills.map(skill => skill.name),
    ['brand', 'game', 'media', 'poster', 'ppt', 'prototype', 'publish', 'video'],
  );
  assert.deepEqual(skillPackage.skills.map(skill => skill.name), [...CLOUD_SKILLS]);
  assert.deepEqual(skillPackage.instructions, buildSkillInstructions(buildPilotInstructions()));

  for (const skill of skillPackage.skills) {
    for (const file of skill.files) {
      const source = path.join('skills-v2', file.path);
      const bytes = await readFile(source);
      assert.equal(file.content, bytes.toString('utf8'));
      assert.equal(file.sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(file.size, bytes.byteLength);
      assert.doesNotMatch(file.content, /\bopenmotion_[a-z0-9_]+\b/i);
    }
  }

  const publishSkill = skillPackage.skills.find(skill => skill.name === 'publish')!;
  const publishEntry = publishSkill.files.find(file => file.path === 'publish/SKILL.md')!.content;
  for (const reference of ['crazygames', 'xiaohongshu-minitool', 'openpaas-runtime3', 'playgama']) {
    const relative = `references/${reference}.md`;
    assert.ok(publishEntry.includes(`](${relative})`), `Expected publish/SKILL.md to link ${relative}`);
    assert.ok(publishSkill.files.some(file => file.path === `publish/${relative}`));
  }

  const published = spawnSync(process.execPath, ['--experimental-strip-types', script, '--publish', '--out', out], { encoding: 'utf8' });
  assert.equal(published.status, 1);
  assert.match(published.stderr, /Expected --version with --publish/);
});

const RESOURCE = '01306d95-1eac-45cd-a2f4-35759cd20c0d';
const SAMPLE: SkillPackage = {
  instructions: buildSkillInstructions('<business_instructions>\ntest\n</business_instructions>'),
  skills: [{ name: 'sample', description: 'd', files: [{ path: 'sample/SKILL.md', content: 'x', sha256: sha256('x'), size: 1 }] }],
};

// A fake Prism CLI: answers queries from `state`, records every write with its command JSON.
function fakePrism(state: { schemas: { id: string; state: string; schema_json: unknown }[]; delivery?: string[]; existing?: { id: string; state: string } }) {
  const writes: { args: readonly string[]; body?: Record<string, unknown> }[] = [];
  const delivery = [...(state.delivery ?? ['succeeded'])];
  let revision = 1;
  let created = state.existing ? { ...state.existing, semantic_version: '' } : undefined;
  const run = async (args: readonly string[]) => {
    const fileArg = args.indexOf('--file');
    const body = fileArg >= 0 ? JSON.parse(await readFile(args[fileArg + 1], 'utf8')) as Record<string, unknown> : undefined;
    if (args[1] === 'query') {
      if (body!.kind === 'schemas') return { items: state.schemas.map(({ id, state: s }) => ({ id, state: s })) };
      if (body!.kind === 'schema') return { schema: state.schemas.find(schema => schema.id === body!.id) };
      if (body!.kind === 'versions') return { items: created ? [{ ...created, semantic_version: body!.search }] : [] };
      if (body!.kind === 'version') return { items: [{ id: body!.id, edit_revision: revision }] };
      if (body!.kind === 'publication') return { publication: { id: body!.id, generation: 3, delivery_status: delivery.shift() ?? 'pending' } };
      throw new Error(`unexpected query ${String(body!.kind)}`);
    }
    assert.ok(args.includes('--receipt'));
    writes.push({ args, body });
    revision += 1;
    if (args[2] === 'create') created = { id: args[args.indexOf('--version-id') + 1], state: 'editing', semantic_version: '' };
    if (body?.operation === 'publish-dev') return { result: { id: 'pub-1', deliverId: 'pub-1' } };
    return { result: {} };
  };
  return { run, writes };
}

test('publish stops before any write when no published Schema matches', async () => {
  for (const schemas of [[], [{ id: 's1', state: 'in_review', schema_json: SKILL_PACKAGE_SCHEMA }], [{ id: 's2', state: 'published', schema_json: { type: 'object' } }]]) {
    const prism = fakePrism({ schemas });
    await assert.rejects(publishSkillPackage(SAMPLE, { resourceId: RESOURCE, version: '1.0.0', run: prism.run }), /no published Schema equal to SKILL_PACKAGE_SCHEMA/);
    assert.equal(prism.writes.length, 0);
  }
});

test('publish creates the version, stores the package and publishes it to dev/default', async () => {
  const schema = JSON.parse(JSON.stringify(SKILL_PACKAGE_SCHEMA));
  const prism = fakePrism({ schemas: [{ id: 'schema-1', state: 'published', schema_json: schema }], delivery: ['pending', 'succeeded'] });
  const result = await publishSkillPackage(SAMPLE, { resourceId: RESOURCE, version: '1.2.0', run: prism.run, pollMs: 1 });
  assert.equal(prism.writes.length, 3);
  const [create, contents, publish] = prism.writes;
  assert.deepEqual(create.args.slice(0, 6), ['resources', 'versions', 'create', RESOURCE, '--version', '1.2.0']);
  const versionId = create.args[create.args.indexOf('--version-id') + 1];
  assert.match(versionId, /^ver_[0-9a-f]{32}$/);
  assert.deepEqual(contents.body, {
    operation: 'replace-contents', resourceId: RESOURCE, type: 'version', versionId, schemaId: 'schema-1', expectedRevision: 2,
    contents: { [SKILL_PACKAGE_LOCALE]: JSON.stringify(SAMPLE) },
  });
  assert.deepEqual(publish.body, { operation: 'publish-dev', resourceId: RESOURCE, channel: 'default', versionId, expectedRevision: 3 });
  assert.deepEqual(result, { resourceId: RESOURCE, version: '1.2.0', versionId, schemaId: 'schema-1', publicationId: 'pub-1', generation: 3 });
});

test('publish resumes an editing version with the same number and refuses a released one', async () => {
  const schemas = [{ id: 'schema-1', state: 'published', schema_json: SKILL_PACKAGE_SCHEMA }];
  const resumed = fakePrism({ schemas, existing: { id: 'ver_' + 'a'.repeat(32), state: 'editing' } });
  const result = await publishSkillPackage(SAMPLE, { resourceId: RESOURCE, version: '1.0.0', run: resumed.run, pollMs: 1 });
  assert.equal(result.versionId, 'ver_' + 'a'.repeat(32));
  assert.deepEqual(resumed.writes.map(write => write.body?.operation ?? write.args[2]), ['replace-contents', 'publish-dev']);

  const released = fakePrism({ schemas, existing: { id: 'ver_' + 'b'.repeat(32), state: 'released' } });
  await assert.rejects(publishSkillPackage(SAMPLE, { resourceId: RESOURCE, version: '1.0.0', run: released.run }), /already released/);
  assert.equal(released.writes.length, 0);
});

test('publish reports a failed dev delivery', async () => {
  const prism = fakePrism({ schemas: [{ id: 'schema-1', state: 'published', schema_json: SKILL_PACKAGE_SCHEMA }], delivery: ['failed'] });
  await assert.rejects(publishSkillPackage(SAMPLE, { resourceId: RESOURCE, version: '1.0.0', run: prism.run, pollMs: 1 }), /failed to deliver/);
});
