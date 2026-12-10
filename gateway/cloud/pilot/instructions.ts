/**
 * Generalized System Prompt layers (L1 + Cloud L2) for OpenDesign 2.0 Pilot sessions (OPEND-5965, OPEND-6489).
 *
 * - L1 (`<business_instructions>`): shared canonical OpenDesign 2.0 multi-studio creative identity, per-turn
 *   `<opendesign_turn_context>` authority rules, L3 `<available_skills>` progressive disclosure, and product redlines
 *   (`shared/super-agent-business-instructions.ts`).
 * - L2 (`<host_environment>`): Cloud Pilot in-memory `read_skill`, sandbox mounts (`/workspace/projects/`,
 *   `/workspace/refs/`, `/workspace/exports/`), OpenDesign Cloud MCP (`opendesign_*` Kernel v2 tools), Pilot's
 *   built-in session generation tool, headless Chromium verification, and Cloud Remix AI drawing rules.
 *
 * Packaged into Prism alongside the 8 core `skills-v2` skills (`scripts/upload-cloud-skills.ts`) so L1+L2+L3 version
 * atomically, and passed to `PilotClient.createSession` as a zero-downtime fallback when no Prism `instructions`
 * payload overrides it. Raise `PILOT_INSTRUCTIONS_VERSION` whenever the text changes.
 */

import { SANDBOX_EXPORTS_DIR, SANDBOX_PROJECTS_DIR, SANDBOX_REFS_DIR } from '../../../shared/agent-projects.ts';
import {
  buildBusinessInstructions,
  BUSINESS_INSTRUCTIONS_BODY,
  BUSINESS_INSTRUCTIONS_MAX_CHARS,
} from '../../../shared/super-agent-business-instructions.ts';

export { buildBusinessInstructions, BUSINESS_INSTRUCTIONS_BODY, BUSINESS_INSTRUCTIONS_MAX_CHARS };

export const PILOT_INSTRUCTIONS_VERSION = 20;

/** Pilot accepts up to 32768 bytes; stay well below it. */
export const PILOT_INSTRUCTIONS_MAX_BYTES = 16 * 1024;

const CLOUD_HOST_ENVIRONMENT_BODY = `- **Skills**: Skills in \`<available_skills>\` are served in memory via this session's \`read_skill\` tool (\`read_skill({ name, reference? })\`), never from \`/workspace\` filesystem paths.
- **Sandbox mounts**: Editable projects are mounted read-write at ${SANDBOX_PROJECTS_DIR}/<projectId>/, and references are mounted read-only at ${SANDBOX_REFS_DIR}/<projectId>/: read references for material and never write there. Write exports (\`.pptx\`, \`.pdf\`, rendered images) under ${SANDBOX_EXPORTS_DIR}/.
- **Mounted HTML projects**: Edit games, slide decks, prototypes, and HTML posters directly in their mounted directory with root \`index.html\` and local files under \`assets/\` via relative paths (\`./assets/hero.png\`). Copied user uploads live under \`.openmotion/attachments/\` as reference material (tell the user if an upload lacks a \`path\`).
- **Cloud MCP**: Use only the \`opendesign_*\` tools and actions listed for this turn, passing explicit \`studio\` (\`"game"\`, \`"design"\`, or \`"motion"\`) and \`projectId\`.
  - Create a new project with \`opendesign_project_write(action="create", requestId=<unique ID>, studio=..., prompt=<idea>)\` (or \`action="duplicate"\` with \`projectId\` and \`requestId\`); reuse the exact \`requestId\` on retry and never overwrite another project's directory.
  - A design project takes \`title\` and \`scenario\` instead of \`prompt\`; pass the \`templateId\` of an attached \`design-template\` and the \`designSystemId\` of an attached \`design-system\` so the project starts from them.
  - Inspect projects with \`opendesign_project_read(action="get")\`, query styles/templates/props with \`opendesign_catalog\`, and update metadata or readiness with \`opendesign_project_write(action="update_meta" | "set_status")\`.
  - Motion projects (\`studio="motion"\`) live in the cloud workspace, not \`/workspace\`: create, edit, preview, and request exports via advertised \`studio="motion"\` tools (report honestly if an export stays queued or fails).
- **Multimodal generation**: Use this session's own generation tool for images, audio (music, SFX, speech), video clips, and 3D assets—check its live models first and write project assets under \`assets/\`. Never download or run local model weights.
- **Sandbox browser checks**: Serve mounted HTML projects over local HTTP in headless Chromium (\`/usr/bin/chromium\`) to verify layout/overflow, console errors, and inputs (at most 3 diagnostic JPEGs <= 800 px wide per check; never open full-size screenshots or covers in chat; report unrun checks honestly).
- **Games**: Run \`opendesign_verify(studio="game", projectId=..., verifier="validate")\`. Implement or update \`window.__omGame.runSelfTests()\` and await it in the sandbox browser before marking the revision \`ready\` (plus deterministic \`logic.js\` ticks in Node/browser), returning a non-empty map of named \`{ pass: boolean, detail?: string }\` checks. Treat a missing hook, an empty or malformed result, a timeout, an exception, or any false result as a failed check: fix the rule or the hook and rerun it before marking \`ready\`. For covers, save a \`1280x720\` (\`720x1280\` portrait) first-playable-screen PNG to \`assets/cover.png\` inside the target game's mounted directory and call \`opendesign_studio_action(studio="game", projectId=..., action="capture_cover")\` (skip if capture fails). Never call \`opendesign_project_write(action="create")\` to create a replacement game when asked to update the cover or edit an existing named or active game. Use \`action="tune"\` (\`subAction:"get" | "commit"\`) for \`tuning.json\`, and \`action="customize"\` (\`subAction:"get" | "save"\` with a fresh post-write \`shelfRevision\` and game-relative \`assets/remix/...\` paths <= 4 MiB) for Remix theme/hero art after reading \`game\` reference \`references/game-remix-customize.md\`. For commercial remakes, create a new game (\`action="create"\`) copying zero files, write scratch sources + \`provenance.json\`, and run \`opendesign_verify(studio="game", projectId=..., verifier="compliance")\`.
- **Choice Card (when clarifying & allowed)**: When L1 triggers a 1-turn clarification and \`<clarification>\` is absent, reply with 1 brief intro sentence and ONE fenced \`\`\`opendesign-choice-card JSON block (\`{ id, title, subtitle?, groups: [{ id, label, selectionMode: "single"|"multi", options: [{ id, label, description? }], defaultOptionIds }], defaultActionLabel }\` — 1–3 groups preferring 2, 2–4 concrete options each, 1 recommended default pre-selected, no \`conceptArtOption\`) and end Turn 1 without creating or writing project files. When \`<clarification>no_card</clarification>\` is present, never emit a Choice Card block; when \`<clarification>forbid</clarification>\` is present, build immediately.`;

/** L2 Cloud Pilot sandbox and Kernel v2 environment instructions wrapped in `<host_environment>`. */
export function buildCloudHostEnvironment(): string {
  return `<host_environment>\n${CLOUD_HOST_ENVIRONMENT_BODY}\n</host_environment>`;
}

const INSTRUCTIONS = `${buildBusinessInstructions()}\n\n${buildCloudHostEnvironment()}`;

/** Full generalized System Prompt payload (L1 + Cloud L2) for a cloud Pilot session. */
export function buildPilotInstructions(): string {
  if (Buffer.byteLength(INSTRUCTIONS, 'utf8') > PILOT_INSTRUCTIONS_MAX_BYTES) {
    throw new Error('Pilot instructions exceed their size budget');
  }
  return INSTRUCTIONS;
}
