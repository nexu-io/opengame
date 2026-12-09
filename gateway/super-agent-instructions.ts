/**
 * Unified OpenDesign 2.0 L1–L3 System Prompt assembly for Local Desktop & CLI SuperAgent.
 *
 * Layers:
 * - L0: Local Coding Agent runtime base prompt (Codex, Claude, Gemini, Antigravity, OpenCode, Pi) — untouched.
 * - L1 (`<business_instructions>`): Host-agnostic OpenDesign 2.0 multi-studio identity, L4 authority, and product redlines.
 * - L2 (`<host_environment>`): Local Desktop & CLI workspace mounts, 15 `opendesign_*` Kernel v2 tools, local headless
 *   verification, Studio UI surfaces, and live multimodal discovery/generation rules.
 * - L3 (`<available_skills>`): Pure-semantic shallow XML index of the 8 core Tier-1 skills in `skills-v2/`, pointing to
 *   their local `SKILL.md` paths for progressive disclosure.
 */
import { readFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pluginRoot } from '../hyperframes.ts';
import {
  BUSINESS_INSTRUCTIONS_BODY,
  BUSINESS_INSTRUCTIONS_MAX_CHARS,
  buildBusinessInstructions,
} from '../shared/super-agent-business-instructions.ts';

export { BUSINESS_INSTRUCTIONS_BODY, BUSINESS_INSTRUCTIONS_MAX_CHARS, buildBusinessInstructions };

export const SKILLS_V2_IDS = [
  'brand',
  'game',
  'media',
  'poster',
  'ppt',
  'prototype',
  'publish',
  'video',
] as const;

export type SkillV2Id = (typeof SKILLS_V2_IDS)[number];

export type SkillV2Entry = {
  name: SkillV2Id;
  description: string;
  path: string;
};

export type LocalHostFlavor = 'codex' | 'claude' | 'generic';

const DEFAULT_SKILLS_V2_ROOT = path.join(pluginRoot, 'skills-v2');

function escapeXml(text: string): string {
  return text
    .replaceAll('\0', '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function extractFrontMatterValue(content: string, key: string): string {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1];
  if (!header) return '';
  const lines = header.split(/\r?\n/);
  const index = lines.findIndex(line => line.startsWith(`${key}:`));
  if (index < 0) return '';
  const value = lines[index].slice(key.length + 1).trim();
  if (/^[>|][-+]?$/.test(value)) {
    const block: string[] = [];
    for (const line of lines.slice(index + 1)) {
      if (line.trim() && !/^\s/.test(line)) break;
      block.push(line.trim());
    }
    return block.join(value.startsWith('|') ? '\n' : ' ').trim();
  }
  return value.replace(/^(['"])(.*)\1$/, '$2');
}

export function isSkillV2Id(id: string): id is SkillV2Id {
  return (SKILLS_V2_IDS as readonly string[]).includes(id);
}

let cachedDefaultSkills: readonly SkillV2Entry[] | null = null;

/** Load the 8 core Tier-1 skill metadata entries from `skills-v2/`. */
export function loadSkillsV2Entries(skillsRoot = DEFAULT_SKILLS_V2_ROOT): readonly SkillV2Entry[] {
  const resolvedRoot = path.resolve(skillsRoot);
  if (resolvedRoot === path.resolve(DEFAULT_SKILLS_V2_ROOT) && cachedDefaultSkills) {
    return cachedDefaultSkills;
  }
  const entries: SkillV2Entry[] = SKILLS_V2_IDS.map(skillName => {
    const skillPath = path.join(resolvedRoot, skillName, 'SKILL.md');
    const raw = readFileSync(skillPath, 'utf8');
    const description = extractFrontMatterValue(raw, 'description').replace(/\s+/g, ' ').trim();
    if (!description) {
      throw new Error(`Missing description frontmatter in ${skillPath}`);
    }
    return {
      name: skillName,
      description,
      path: skillPath,
    };
  });
  const frozen = Object.freeze(entries);
  if (resolvedRoot === path.resolve(DEFAULT_SKILLS_V2_ROOT)) {
    cachedDefaultSkills = frozen;
  }
  return frozen;
}

/** Safely read a `skills-v2/<id>/SKILL.md` or `references/*.md` file without directory traversal. */
export async function readSkillV2Document(
  skillId: SkillV2Id,
  referencePath?: string,
  skillsRoot = DEFAULT_SKILLS_V2_ROOT,
): Promise<{ id: SkillV2Id; path: string; referencePath?: string; description: string; content: string }> {
  const rootReal = await realpath(skillsRoot);
  const skillDirReal = await realpath(path.join(rootReal, skillId));
  if (!skillDirReal.startsWith(rootReal + path.sep)) {
    throw new Error(`Invalid skill directory: ${skillId}`);
  }
  const targetRel = referencePath?.trim() ? referencePath.trim().replace(/^\/+/, '') : 'SKILL.md';
  if (!targetRel.endsWith('.md') || targetRel.includes('\\') || targetRel.split('/').includes('..')) {
    throw new Error(`NOT_FOUND: Skill reference ${skillId}/${targetRel} not found`);
  }
  const targetReal = await realpath(path.join(skillDirReal, targetRel)).catch(() => null);
  if (!targetReal || !targetReal.startsWith(skillDirReal + path.sep)) {
    throw new Error(`NOT_FOUND: Skill reference ${skillId}/${targetRel} not found`);
  }
  const [entryRaw, content] = await Promise.all([
    readFile(path.join(skillDirReal, 'SKILL.md'), 'utf8'),
    readFile(targetReal, 'utf8'),
  ]);
  return {
    id: skillId,
    path: targetReal,
    ...(referencePath?.trim() ? { referencePath: targetRel } : {}),
    description: extractFrontMatterValue(entryRaw, 'description').replace(/\s+/g, ' ').trim(),
    content,
  };
}

/** Render L2 (`<host_environment>`): Local Desktop & CLI OpenDesign Kernel v2 tools, filesystem mounts, verification, and media execution. */
export function buildLocalHostEnvironment(
  options: { flavor?: LocalHostFlavor; includeLocalSkillPaths?: boolean } = {},
): string {
  const flavor = options.flavor ?? 'codex';
  const includeLocalSkillPaths = options.includeLocalSkillPaths ?? true;
  const toolNote = flavor === 'claude'
    ? '15-tool OpenDesign Kernel v2 (`mcp__openmotion__opendesign_*` / `opendesign_*`; pass explicit `studio="game"|"design"|"motion"`):'
    : '15-tool OpenDesign Kernel v2 (`opendesign_*`; pass explicit `studio="game"|"design"|"motion"`):';
  const codexWaitNote = flavor === 'codex'
    ? ' Never spin short `yield_time_ms` polls on blocking `wait_all`, `playtest`, or `export` calls.'
    : '';
  const skillReadClause = includeLocalSkillPaths
    ? 'Read `SKILL.md` and triggered `references/*.md` from local paths in `<available_skills>` (or `opendesign_catalog(kind="skills", action="get", id="<skill>", referencePath=...)` when disk read is unavailable; never read `~/.codex/plugins/cache/`). `<opendesign_turn_context>` lists local `<mount>` paths; read/write projects via `opendesign_project_read`/`opendesign_project_write`/`opendesign_file_read`/`opendesign_file_write`.'
    : 'Read `SKILL.md` and triggered `references/*.md` via `opendesign_catalog(kind="skills", action="get", id="<skill>", referencePath=...)` (never assume control-plane disk paths or read `~/.codex/plugins/cache/`). Read/write projects via `opendesign_project_read`/`opendesign_project_write`/`opendesign_file_read`/`opendesign_file_write`.';

  const body = `Local Desktop & CLI host — ${toolNote}
1. **Skills, Mounts & Catalogs:** ${skillReadClause} Search design styles/templates/systems, Motion templates, and 2D/3D models/textures/audio/community via \`opendesign_catalog\` (\`opendesign_asset_write(action="acquire_catalog")\` to adopt); Brand Kits & assets: \`opendesign_asset_read\`/\`opendesign_asset_write\`.
2. **Studios & Headless Verification:**
   - **Design (\`studio="design"\`):** Edit in place (\`opendesign_file_write\`) or create (\`opendesign_project_write\`), verify via \`opendesign_verify(studio="design", verifier="verify", viewports=[...], steps=[...], checkExportedPptx=...)\` inspecting \`contactSheetPath\` (no host browsers/Python), export via \`opendesign_studio_action(studio="design", action="export")\` (share download card/\`downloadUrl\`, not OS paths), present via \`opendesign_present(target="artifact", studio="design")\`.
   - **Game (\`studio="game"\`):**
     * **Built-in template remix fast path:** On a complete built-in template copy: (a) Commercial/store/IP remake -> exit fast path, read \`game\` \`references/game-original-remake.md\` (\`opendesign://workflow/game/remake\`), detach via \`opendesign_project_write(action="create", studio="game")\` (never edit copied template files in place), verify via \`verifier="compliance"\`. (b) Zero custom edits -> deliver immediately with zero rebuild: \`set_status("ready")\` + \`opendesign_present\` (\`opendesign_project_read\` only if controls missing). (c) Custom edits -> for \`editableKind="source"\`, keep playable (no \`status="building"\`/rewrite) and edit the existing files in place; for \`editableKind="compiled-bundle"\`, set \`status="building"\` and rebuild via \`opendesign_file_write(..., params={replaceAll:true})\`. Open in builder voice ("《<title>》已为你制作完成……" / "I've built <title> for you — ...") and never say you copied a template, reused files, used skills, or skipped checks.
     * **Build & verify:** Fix mismatched draft \`playableAd\`/\`orientation\` via \`update_meta\`. Set \`status="building"\`, write files via \`opendesign_file_write\` (embed literal relative asset URLs without startsWith('/') guards, load sprites via \`new Image()\`, expose \`window.__omGame.runSelfTests()\`), run opendesign_verify(studio="game", verifier="validate"), then ONE opendesign_verify(studio="game", verifier="playtest", params={requireSelfTests:true}); run opendesign_verify(studio="game", verifier="simulate") only when hasLogicModule is true. Inspect \`contactSheetPath\` and allow at most 1 focused visual/cohesion/onboarding polish pass (\`file_write\` + 1 playtest), then \`capture_cover\`, \`update_meta\`, \`set_status("ready")\`, and \`opendesign_present\`. Tuning/trailer: \`opendesign_studio_action(studio="game", action="tune"|"trailer")\`.
   - **Motion (\`studio="motion"\`):** Edit/create via \`opendesign_file_write\`/\`opendesign_project_write\`, captions/export via \`opendesign_studio_action(studio="motion", action="captions"|"export")\`, present via \`opendesign_present\`.
3. **Publishing (\`opendesign_publish\` + \`publish\` skill):** Share online only when asked via \`opendesign_publish(target="cloud_web", action="publish"|"status"|"unpublish"|"list")\` (no localhost/tunnels; on \`OPENDESIGN_SIGN_IN_REQUIRED\`, stop without retrying or opening \`/settings/providers\`); \`target="local_market"\` only when asked. For WeChat Mini Game, read \`publish\` \`references/wechat-minigame.md\` (opendesign_catalog(kind="workflows", action="get", id="game/wechat")) and call \`opendesign_publish(target="wechat_minigame", action="status", studio="game")\` first; Studio's Publish → WeChat Mini Game panel owns AppID/key, porting, QR preview, and upload — never read \`.key\` files, require version/description consent before \`upload\`, and use \`confirm_upload\` if uncertain.
4. **Multimodal Media & Waiting:** Discover live models once via \`opendesign_discover(target="capabilities", action="list", modality="image"|"video"|"audio"|"3d")\`. Check paidGenerationPolicy, provider readiness, \`mediaEntitlement\`, and \`entitledModelIds\`: if \`paidGenerationPolicy="forbid"\`, use procedural/local/free catalog assets (0 paid calls); use listed \`entitledModelIds\` even when \`mediaEntitlement="not-included"\`; when no provider/entitled model is usable (including Game Studio multimodal-first builds unless pure-code was requested or \`paidGenerationPolicy="forbid"\`), you MUST call opendesign_present(target="workspace_surface", surface="providers", entry=...) with \`settingsHandoff\` (sharing \`upgrade.url\` for Free/Go and stating multimodal generation requires subscribing to OpenDesign Plus), pause, and do not proactively offer or fall back to code-placeholder assets to bypass official multimodal generation unless declined; on real \`insufficient_balance\`/\`"balance is too low"\`, stop and present \`entry="agent_media_balance_low"\` (never pre-block Plus+ on cached \`hasBalance\`). Submit concurrently via \`opendesign_capability_run\` and await in batch via opendesign_job_read(action="wait_all", jobIds=[...]).${codexWaitNote} Never use timers/\`sleep\`, never end turn with active jobs, fall back once after 1 non-blocking GENERATION_TIMED_OUT (\`retryable:false\`), never resubmit failed/uncertain paid jobs with a new \`requestId\`, inspect images once via \`opendesign_asset_read(action="read")\`, and present standalone media via \`opendesign_present(target="artifact", assetId=...)\`.
5. **Dual-track Choice Card (Local Studio UI):** In \`direct\` track (classic genres, refs/URLs, templates/remixes, follow-ups, non-interactive) build immediately; only in \`creative-align\` + \`supportsChoiceCard=true\` on under-specified 0->1 briefs emit one \`opendesign-choice-card\` block (\`conceptArtOption\` only when \`conceptArtOptionAllowed=true\`) and end Turn 1 cleanly.`;
  return `<host_environment>\n${body}\n</host_environment>`;
}

/** Render L3 (`<available_skills>`): pure-semantic shallow XML index of the 8 core Tier-1 skills in `skills-v2/`. */
export function buildAvailableSkillsXml(
  skillsRootOrOptions: string | { skillsRoot?: string; includeLocalSkillPaths?: boolean } = DEFAULT_SKILLS_V2_ROOT,
): string {
  const skillsRoot = typeof skillsRootOrOptions === 'string'
    ? skillsRootOrOptions
    : (skillsRootOrOptions.skillsRoot ?? DEFAULT_SKILLS_V2_ROOT);
  const includeLocalSkillPaths = typeof skillsRootOrOptions === 'string'
    ? true
    : (skillsRootOrOptions.includeLocalSkillPaths ?? true);
  const entries = loadSkillsV2Entries(skillsRoot);
  const lines = ['<available_skills>'];
  for (const entry of entries) {
    const pathAttr = includeLocalSkillPaths ? ` path="${escapeXml(entry.path)}"` : '';
    lines.push(`  <skill name="${escapeXml(entry.name)}"${pathAttr}>${escapeXml(entry.description)}</skill>`);
  }
  lines.push('</available_skills>');
  return lines.join('\n');
}

/** Assemble the full L1 + L2 + L3 instructions passed to local Coding Agents alongside their L0 runtime prompt. */
export function buildLocalSuperAgentInstructions(
  options: { flavor?: LocalHostFlavor; skillsRoot?: string; includeLocalSkillPaths?: boolean } = {},
): string {
  const includeLocalSkillPaths = options.includeLocalSkillPaths ?? true;
  return [
    buildBusinessInstructions(),
    buildLocalHostEnvironment({ flavor: options.flavor, includeLocalSkillPaths }),
    buildAvailableSkillsXml({ skillsRoot: options.skillsRoot, includeLocalSkillPaths }),
  ].join('\n\n');
}
