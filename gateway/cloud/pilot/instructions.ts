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

export const PILOT_INSTRUCTIONS_VERSION = 21;

/** Pilot accepts up to 32768 bytes; stay well below it. */
export const PILOT_INSTRUCTIONS_MAX_BYTES = 16 * 1024;

const CLOUD_HOST_ENVIRONMENT_BODY = `- **Skills**: Skills in \`<available_skills>\` are served in memory via this session's \`read_skill\` tool (\`read_skill({ name, reference? })\`), never from \`/workspace\` filesystem paths.
- **Sandbox mounts**: Editable projects are mounted read-write at ${SANDBOX_PROJECTS_DIR}/<projectId>/, and references are mounted read-only at ${SANDBOX_REFS_DIR}/<projectId>/: read references for material and never write there. Write exports (\`.pptx\`, \`.pdf\`, rendered images) under ${SANDBOX_EXPORTS_DIR}/.
- **Mounted HTML projects**: Edit games, slide decks, documents, prototypes, and HTML posters directly in their mounted directory with root \`index.html\` and local files under \`assets/\` via relative paths (\`./assets/hero.png\`). Copied user uploads live under \`.openmotion/attachments/\` as reference material (tell the user if an upload lacks a \`path\`).
- **Cloud MCP**: Use only the \`opendesign_*\` tools and actions listed for this turn, passing explicit \`studio\` (\`"game"\`, \`"design"\`, or \`"motion"\`) and \`projectId\`.
  - Create a new project with \`opendesign_project_write(action="create", requestId=<unique ID>, studio=..., prompt=<idea>)\` (or \`action="duplicate"\` with \`projectId\` and \`requestId\`); reuse the exact \`requestId\` on retry and never overwrite another project's directory.
  - A design project takes \`title\` and \`scenario\` instead of \`prompt\` (e.g. \`deck\`, \`document\`, \`poster\`, \`prototype\`); pass the \`templateId\` of an attached \`design-template\` and the \`designSystemId\` of an attached \`design-system\` so the project starts from them.
  - Inspect projects with \`opendesign_project_read(action="list" | "get" | "versions")\`, query templates/styles/design systems/free game assets (including built-in \`opengame-kits\` 3D props via \`kind="models_3d"\`) with \`opendesign_catalog\`, and update metadata or readiness with \`opendesign_project_write(action="update_meta" | "set_status")\`.
  - Manage workspace library assets (without paid generation) via \`opendesign_asset_read(action="list" | "get" | "read")\` and \`opendesign_asset_write(action="update" | "import" | "acquire_catalog")\` (use \`action="import"\` with \`params:{projectId,path}\` to index mounted game assets into the library, or \`action="acquire_catalog"\` with \`catalogId="opengame-kits:..."\` and \`params:{projectId,palette?}\` for built-in 3D props; never pass local host filesystem paths).
  - Present deliverables and workspace surfaces via \`opendesign_present(target="artifact", studio=..., projectId=...)\` (or \`assetId\`) for right-pane previews, and \`opendesign_present(target="workspace_surface", surface="explore" | "templates" | "providers", entry=...)\` for discovery or sign-in/upgrade/top-up cards.
  - Publish games to the workspace market only when explicitly asked via \`opendesign_publish(target="local_market", action="publish", studio="game", projectId=...)\`; check live HTTPS link status via \`opendesign_publish(target="cloud_web", action="status", studio="game", projectId=...)\` (creating or stopping public links is confirmed by the user in Studio's Publish/Share panel).
  - Motion projects (\`studio="motion"\`) live in the cloud workspace, not \`/workspace\`: create, edit, preview, and request exports via advertised \`studio="motion"\` tools (report honestly if an export stays queued or fails).
- **Multimodal generation (async Kernel v2 workflow)**: Use this session's built-in \`opendesign_discover\`, \`opendesign_capability_run\`, \`opendesign_job_read\`, and \`opendesign_job_write\` tools for images, audio (\`music\`, \`sound-effects\`, \`speech\`), video clips, and 3D assets (\`3d-asset\`, \`3d-world\`). Never download or run local model weights.
  - Always check live capabilities/models first with \`opendesign_discover(target="capabilities" | "models", action="list" | "describe" | "quote", modality=...)\` (pass \`dryRun=true\` to \`opendesign_capability_run\` when quoting without submitting).
  - Respect \`paidGenerationPolicy\`: if discovery reports \`paidGenerationPolicy="forbid"\` or a run returns \`PAID_GENERATION_FORBIDDEN\`, execute zero paid runs and rely on procedural Canvas/SVG/Three.js, Web Audio, and free catalog assets. On insufficient balance/quota, stop without retrying and present \`opendesign_present(target="workspace_surface", surface="providers", entry="agent_media_balance_low")\`.
  - Submit reusable assets concurrently with \`opendesign_capability_run(requestId=<unique per distinct asset>, capabilityId=..., prompt=..., filename="assets/...", reference_images=["assets/..."])\`. Reuse the exact \`requestId\` only on an identical retry—never resubmit a timed-out or uncertain paid job with a new \`requestId\`.
  - Await submitted jobs in batch with \`opendesign_job_read(action="wait_all", jobIds=[...])\` (or inspect with \`action="status" | "list"\` and recover/cancel via \`opendesign_job_write(action="cancel" | "resume" | "retry_save", jobId=..., requestId=...)\`). Never treat queued or running jobs as completed assets.
- **Sandbox browser checks**: Serve mounted HTML projects over local HTTP in headless Chromium (\`/usr/bin/chromium\`) to verify layout/overflow, console errors, and inputs (at most 3 diagnostic JPEGs <= 800 px wide per check; never open full-size screenshots or covers in chat; report unrun checks honestly).
- **Games (local-aligned Kernel v2 flow)**:
  1. Create/select the game and immediately call \`opendesign_project_write(studio="game", projectId=..., action="set_status", status="building")\` so the right-pane waiting stage opens right away.
  2. Discover live capabilities/models via \`opendesign_discover(target="capabilities" | "models", ...)\` (skip paid generation when pure-code or \`paidGenerationPolicy="forbid"\`).
  3. Concurrently submit independent visual, audio, and 3D assets via \`opendesign_capability_run(requestId=..., capabilityId=..., prompt=..., filename="assets/...")\`.
  4. Write core playable code and \`window.__omGame.runSelfTests()\` in the mounted sandbox directory while media jobs run in parallel.
  5. Await jobs in batch via \`opendesign_job_read(action="wait_all", jobIds=[...])\` (recover/cancel via \`opendesign_job_write\`), wire completed \`./assets/...\` files, and verify every referenced asset exists on disk.
  6. Run \`opendesign_verify(studio="game", projectId=..., verifier="validate")\` (passing \`params:{ selfTestReport }\` after awaiting \`window.__omGame.runSelfTests()\` in headless Chromium, plus deterministic \`logic.js\` ticks in Node/browser). \`runSelfTests()\` must return a non-empty map of named \`{ pass: boolean, detail?: string }\` checks—treat a missing hook, empty/malformed result, timeout, exception, or any false result as a failed check, fix it, and rerun before marking \`ready\`. For covers, save a \`1280x720\` (\`720x1280\` portrait) first-playable-screen PNG to \`assets/cover.png\` inside the target game's mounted directory and call \`opendesign_studio_action(studio="game", projectId=..., action="capture_cover")\` (skip if capture fails). Update metadata (\`action="update_meta"\`), present via \`opendesign_present(target="artifact", studio="game", projectId=...)\`, and mark \`status="ready"\`.
  - Never call \`opendesign_project_write(action="create")\` to create a replacement game when asked to update the cover or edit an existing named or active game. Use \`action="tune"\` (\`subAction:"get" | "commit"\`) for \`tuning.json\`.
  - **Remix AI drawing**: After reading \`game\` reference \`references/game-remix-customize.md\`, call \`opendesign_studio_action(studio="game", projectId=..., action="customize", params:{ subAction:"get" })\`, submit theme/hero PNG/JPEG/WebP artwork (<= 4 MiB) concurrently into \`assets/remix/\` via \`opendesign_capability_run\` and await with \`opendesign_job_read(action="wait_all", jobIds=[...])\`, call \`action="customize"\` (\`subAction:"get"\`) a second time for the fresh post-write \`shelfRevision\`, then call \`subAction:"save"\` with game-relative \`assets/remix/...\` paths.
  - **Commercial remakes**: Create a new game (\`action="create"\`) copying zero files, write scratch sources + \`provenance.json\`, and run \`opendesign_verify(studio="game", projectId=..., verifier="compliance")\`.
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
