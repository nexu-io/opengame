// Deterministic CI validator and Prism-package preflight for skills-v2/ and Pilot generalized System Prompt (L1+L2).
// Run from repo root: node --experimental-strip-types scripts/check-skills-v2.ts
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import {
  buildBusinessInstructions,
  buildCloudHostEnvironment,
  buildPilotInstructions,
  PILOT_INSTRUCTIONS_MAX_BYTES,
} from '../gateway/cloud/pilot/instructions.ts';
import {
  buildSkillPackage,
  CLOUD_SKILLS,
  frontMatterValue,
  SKILL_PACKAGE_SCHEMA,
} from './upload-cloud-skills.ts';

export const EXPECTED_SKILLS_V2 = [
  'brand',
  'game',
  'media',
  'poster',
  'ppt',
  'prototype',
  'publish',
  'video',
] as const;

const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]*$/;
const PRISM_PATH_RE = /^[a-z0-9][a-z0-9-]*\/[^\\]+$/;
const MAX_L3_DESCRIPTION_CHARS = 450;

export const FORBIDDEN_SKILL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'legacy openmotion_* tool', regex: /\bopenmotion_[a-z0-9_]+\b/gi },
  { label: 'hardcoded opendesign_* tool', regex: /\bopendesign_[a-z0-9_]+\b/gi },
  { label: 'legacy openmotion:// URI', regex: /openmotion:\/\//gi },
  { label: 'legacy opendesign:// URI', regex: /opendesign:\/\//gi },
  { label: 'Pilot internal tool name', regex: /\b(?:generate_media|list_media_models|read_skill|list_skills)\b/g },
  { label: 'host browser tool name', regex: /\b(?:ego-browser|agent-browser)\b/gi },
  { label: 'host API route leak', regex: /\/motion-api\//gi },
  { label: 'local loopback URL', regex: /\b(?:127\.0\.0\.1|localhost:\d+)\b/gi },
  { label: 'local env/secret leak', regex: /\b(?:(?:APP|MOTION|OPENMOTION|OPENDESIGN)_[A-Z0-9_]+|secrets\.json|forge\.py)\b/g },
  { label: 'legacy skill name', regex: /\bopenmotion-(?:game|design|video|media)\b/gi },
  { label: 'legacy od CLI command', regex: /\bod\s+(?:brand|design|game)\b/g },
  { label: 'local device script leak', regex: /\b(?:game_model_tools\.py|local_3d_generate\.py|forge_workers)\b/g },
  { label: 'raw replaced tool call artifact', regex: /\b(?:project file writing|project inspection|project file reading)\(action=/g },
];

type JsonSchemaNode = {
  type?: 'object' | 'array' | 'string' | 'integer';
  additionalProperties?: boolean;
  required?: readonly string[];
  properties?: Readonly<Record<string, JsonSchemaNode>>;
  items?: JsonSchemaNode;
  minItems?: number;
  minLength?: number;
  minimum?: number;
  pattern?: string;
};

/** Validates a value against a strict JSON Schema subset matching Prism's `SKILL_PACKAGE_SCHEMA`. */
export function validatePrismSchema(
  value: unknown,
  schema: JsonSchemaNode,
  jsonPath = '$',
): string[] {
  const errors: string[] = [];
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return [`${jsonPath}: expected object`];
    }
    const obj = value as Record<string, unknown>;
    const props = schema.properties ?? {};
    for (const req of schema.required ?? []) {
      if (!Object.hasOwn(obj, req) || obj[req] === undefined) {
        errors.push(`${jsonPath}: missing required property "${req}"`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(obj)) {
        if (!Object.hasOwn(props, key)) {
          errors.push(`${jsonPath}: unexpected property "${key}"`);
        }
      }
    }
    for (const [key, propSchema] of Object.entries(props)) {
      if (Object.hasOwn(obj, key) && obj[key] !== undefined) {
        errors.push(...validatePrismSchema(obj[key], propSchema, `${jsonPath}.${key}`));
      }
    }
    return errors;
  }
  if (schema.type === 'array') {
    if (!Array.isArray(value)) return [`${jsonPath}: expected array`];
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push(`${jsonPath}: array length ${value.length} < minItems ${schema.minItems}`);
    }
    if (schema.items) {
      for (let i = 0; i < value.length; i += 1) {
        errors.push(...validatePrismSchema(value[i], schema.items, `${jsonPath}[${i}]`));
      }
    }
    return errors;
  }
  if (schema.type === 'string') {
    if (typeof value !== 'string') return [`${jsonPath}: expected string`];
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push(`${jsonPath}: string length ${value.length} < minLength ${schema.minLength}`);
    }
    if (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)) {
      errors.push(`${jsonPath}: string does not match pattern ${schema.pattern}`);
    }
    return errors;
  }
  if (schema.type === 'integer') {
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return [`${jsonPath}: expected integer`];
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push(`${jsonPath}: integer ${value} < minimum ${schema.minimum}`);
    }
    return errors;
  }
  return errors;
}

function validateSkillFrontmatterYaml(content: string, skill: string, errors: string[]): void {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content)?.[1];
  if (!frontmatter) {
    errors.push(`${skill}/SKILL.md: missing YAML front matter`);
    return;
  }
  for (const rawLine of frontmatter.split(/\r?\n/)) {
    if (!rawLine.trim() || /^\s/.test(rawLine)) continue;
    const field = rawLine.match(/^([A-Za-z_][\w-]*):(?: (.*))?$/);
    if (!field) {
      errors.push(`${skill}/SKILL.md: front matter line is not a YAML key: ${rawLine}`);
      continue;
    }
    const value = (field[2] ?? '').trim();
    if (!value || /^[>|][+-]?$/.test(value) || /^'[^']*'$|^"(?:[^"\\]|\\.)*"$/.test(value)) continue;
    if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value) || /: | #|:$/.test(value)) {
      errors.push(`${skill}/SKILL.md: front matter "${field[1]}" is not a valid plain YAML value; use quotes or >-`);
    }
  }
}

async function walkMarkdown(dir: string, relBase = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...await walkMarkdown(full, rel));
    } else if (entry.isFile()) {
      assert(entry.name.endsWith('.md'), `Non-markdown file in skills-v2: ${rel}`);
      out.push(rel);
    }
  }
  return out;
}

const LINK_RE = /\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g;

export async function checkSkillsV2(options: { quiet?: boolean } = {}): Promise<void> {
  const root = path.resolve(import.meta.dirname, '..');
  const skillsRoot = path.join(root, 'skills-v2');

  assert.deepEqual(
    [...CLOUD_SKILLS],
    [...EXPECTED_SKILLS_V2],
    `CLOUD_SKILLS in upload-cloud-skills.ts must match EXPECTED_SKILLS_V2 (${EXPECTED_SKILLS_V2.join(', ')})`,
  );

  // Ensure the retired Pilot-only game-skill.md override does not reappear.
  let legacyOverrideExists = false;
  try {
    await access(path.join(root, 'gateway/cloud/pilot/game-skill.md'));
    legacyOverrideExists = true;
  } catch {
    legacyOverrideExists = false;
  }
  assert.equal(legacyOverrideExists, false, 'Retired gateway/cloud/pilot/game-skill.md must not exist; package skills-v2/game/SKILL.md directly');

  const dirs = (await readdir(skillsRoot, { withFileTypes: true }))
    .filter(e => e.isDirectory() && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort();

  assert.deepEqual(
    dirs,
    [...EXPECTED_SKILLS_V2].sort(),
    `Expected exact 8 core skills (${EXPECTED_SKILLS_V2.join(', ')}), got: ${dirs.join(', ')}`,
  );

  const errors: string[] = [];
  let totalFiles = 0;
  let l3CatalogBytes = 0;

  for (const skillName of dirs) {
    assert(SKILL_NAME_RE.test(skillName), `Invalid skill directory name: ${skillName}`);
    const skillDir = path.join(skillsRoot, skillName);
    const relFiles = await walkMarkdown(skillDir);
    if (!relFiles.includes('SKILL.md')) {
      errors.push(`${skillName}: missing SKILL.md`);
      continue;
    }

    const skillMd = await readFile(path.join(skillDir, 'SKILL.md'), 'utf8');
    validateSkillFrontmatterYaml(skillMd, skillName, errors);
    const fmName = frontMatterValue(skillMd, 'name');
    const fmDesc = frontMatterValue(skillMd, 'description');
    if (fmName !== skillName) {
      errors.push(`${skillName}/SKILL.md: front matter name "${fmName}" !== "${skillName}"`);
    }
    if (!fmDesc) {
      errors.push(`${skillName}/SKILL.md: empty front matter description`);
    } else if (fmDesc.length > MAX_L3_DESCRIPTION_CHARS) {
      errors.push(`${skillName}/SKILL.md: description ${fmDesc.length} chars > ${MAX_L3_DESCRIPTION_CHARS}`);
    }
    l3CatalogBytes += Buffer.byteLength(`  <skill name="${skillName}" path="${skillName}/SKILL.md">${fmDesc}</skill>\n`, 'utf8');

    const skillFileSet = new Set(relFiles);
    const referencedFromEntry = new Set<string>();

    for (const rel of relFiles) {
      totalFiles++;
      const fullPath = path.join(skillDir, rel);
      const content = await readFile(fullPath, 'utf8');
      const prismPath = `${skillName}/${rel}`;
      if (!PRISM_PATH_RE.test(prismPath)) {
        errors.push(`${prismPath}: fails Prism path regex`);
      }

      for (const { label, regex } of FORBIDDEN_SKILL_PATTERNS) {
        regex.lastIndex = 0;
        const matches = content.match(regex);
        if (matches && matches.length > 0) {
          const uniq = [...new Set(matches)].slice(0, 5).join(', ');
          errors.push(`${prismPath}: contains forbidden ${label}: ${uniq}`);
        }
      }

      LINK_RE.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LINK_RE.exec(content)) !== null) {
        const href = m[1].trim();
        if (/^(?:https?:|mailto:|#)/i.test(href)) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), href));
        if (rel === 'SKILL.md') referencedFromEntry.add(resolved);
        const absTarget = path.resolve(path.dirname(fullPath), href);
        const relToSkillsRoot = path.relative(skillsRoot, absTarget).split(path.sep).join('/');
        const relToSkill = path.relative(skillDir, absTarget).split(path.sep).join('/');
        if (!relToSkill.startsWith('..')) {
          if (!skillFileSet.has(relToSkill)) {
            errors.push(`${prismPath}: broken link -> ${href} (resolved ${relToSkill})`);
          }
        } else {
          try {
            await readFile(path.join(skillsRoot, relToSkillsRoot), 'utf8');
          } catch {
            errors.push(`${prismPath}: broken cross-skill link -> ${href}`);
          }
        }
      }
    }

    for (const rel of relFiles) {
      if (rel === 'SKILL.md' || rel === 'PROVENANCE.md') continue;
      if (!referencedFromEntry.has(rel)) {
        errors.push(`${skillName}/${rel}: orphan reference file not linked from ${skillName}/SKILL.md`);
      }
    }
  }

  // Validate L1 (<business_instructions>) and Cloud L2 (<host_environment>) contracts.
  const l1 = buildBusinessInstructions();
  const l2 = buildCloudHostEnvironment();
  const fullInstructions = buildPilotInstructions();
  if (!l1.startsWith('<business_instructions>\n') || !l1.endsWith('\n</business_instructions>')) {
    errors.push('gateway/cloud/pilot/instructions.ts: L1 must be wrapped in <business_instructions>...</business_instructions>');
  }
  if (!l2.startsWith('<host_environment>\n') || !l2.endsWith('\n</host_environment>')) {
    errors.push('gateway/cloud/pilot/instructions.ts: L2 must be wrapped in <host_environment>...</host_environment>');
  }
  if (fullInstructions !== `${l1}\n\n${l2}`) {
    errors.push('gateway/cloud/pilot/instructions.ts: buildPilotInstructions() must join L1 and L2 with a blank line');
  }
  const instructionsBytes = Buffer.byteLength(fullInstructions, 'utf8');
  if (instructionsBytes > PILOT_INSTRUCTIONS_MAX_BYTES) {
    errors.push(`gateway/cloud/pilot/instructions.ts: instructions size ${instructionsBytes} > ${PILOT_INSTRUCTIONS_MAX_BYTES}`);
  }
  const legacyToolMatches = fullInstructions.match(/\bopenmotion_[a-z0-9_]+\b/gi);
  if (legacyToolMatches?.length) {
    errors.push(`gateway/cloud/pilot/instructions.ts: contains legacy openmotion_* tool names: ${[...new Set(legacyToolMatches)].join(', ')}`);
  }
  const legacyPilotMediaMatches = fullInstructions.match(/\b(?:generate_media|list_media_models)\b/g);
  if (legacyPilotMediaMatches?.length) {
    errors.push(`gateway/cloud/pilot/instructions.ts: contains retired Pilot media tool names: ${[...new Set(legacyPilotMediaMatches)].join(', ')}`);
  }
  const legacySkillMatches = fullInstructions.match(/\bopenmotion-(?:game|design|video|media)\b/gi);
  if (legacySkillMatches?.length) {
    errors.push(`gateway/cloud/pilot/instructions.ts: contains retired legacy skill names: ${[...new Set(legacySkillMatches)].join(', ')}`);
  }
  if (/Do not make 3D models or video/i.test(fullInstructions)) {
    errors.push('gateway/cloud/pilot/instructions.ts: still contains outdated 3D/video ban');
  }

  // Validate real `buildSkillPackage` output (and Prism empty-version initialization) against `SKILL_PACKAGE_SCHEMA`.
  const skillPackage = await buildSkillPackage(skillsRoot, CLOUD_SKILLS);
  for (const schemaErr of validatePrismSchema(skillPackage, SKILL_PACKAGE_SCHEMA)) {
    errors.push(`SKILL_PACKAGE_SCHEMA(full package): ${schemaErr}`);
  }
  for (const emptyErr of validatePrismSchema({ skills: [] }, SKILL_PACKAGE_SCHEMA)) {
    errors.push(`SKILL_PACKAGE_SCHEMA(empty version init): ${emptyErr}`);
  }
  const skillOnlyPackage = await buildSkillPackage(skillsRoot, CLOUD_SKILLS, { instructions: null });
  for (const skillOnlyErr of validatePrismSchema(skillOnlyPackage, SKILL_PACKAGE_SCHEMA)) {
    errors.push(`SKILL_PACKAGE_SCHEMA(skill-only package): ${skillOnlyErr}`);
  }

  if (!skillPackage.instructions) {
    errors.push('buildSkillPackage: missing bundled instructions payload');
  } else {
    const expectedSha = createHash('sha256').update(Buffer.from(fullInstructions, 'utf8')).digest('hex');
    if (skillPackage.instructions.content !== fullInstructions) {
      errors.push('buildSkillPackage: instructions.content does not match buildPilotInstructions()');
    }
    if (skillPackage.instructions.size !== instructionsBytes) {
      errors.push(`buildSkillPackage: instructions.size ${skillPackage.instructions.size} !== ${instructionsBytes}`);
    }
    if (skillPackage.instructions.sha256 !== expectedSha) {
      errors.push('buildSkillPackage: instructions.sha256 mismatch');
    }
  }

  if (!options.quiet) {
    const prismJson = JSON.stringify(skillPackage);
    console.log(`Checked ${dirs.length} skills, ${totalFiles} markdown files, and L1+L2 instructions (${instructionsBytes} bytes).`);
    console.log(`L3 <available_skills> XML catalog size: ${l3CatalogBytes} bytes (~${Math.ceil(l3CatalogBytes / 4)} tokens).`);
    console.log(`Full Prism SKILL_PACKAGE_SCHEMA JSON size: ${(Buffer.byteLength(prismJson, 'utf8') / 1024).toFixed(1)} KB.`);
    for (const s of skillPackage.skills) {
      const kb = (s.files.reduce((acc, f) => acc + f.size, 0) / 1024).toFixed(1);
      console.log(`  - ${s.name.padEnd(10)} | ${String(s.files.length).padStart(2)} files | ${kb.padStart(6)} KB | L3 desc ${s.description.length} chars`);
    }
  }

  if (errors.length > 0) {
    if (!options.quiet) {
      console.error(`\nFAILED with ${errors.length} error(s):`);
      for (const err of errors) console.error('  ✗ ' + err);
    }
    throw new Error(`skills-v2 check failed with ${errors.length} error(s):\n${errors.join('\n')}`);
  }
  if (!options.quiet) {
    console.log('\nPASS: L1+L2 instructions, all 8 skills-v2 entries, Tier-3 references, and Prism SKILL_PACKAGE_SCHEMA passed.');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  checkSkillsV2().catch(err => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
