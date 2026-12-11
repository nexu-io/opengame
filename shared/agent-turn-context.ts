/**
 * The per-turn state block (L4) appended to each OpenDesign Agent turn (OPEND-6489).
 *
 * `<opendesign_turn_context>` tells the Agent how the conversation started, whether clarification is restricted
 * for this turn, which options the user picked (genre, style and the like) and which projects are mounted where.
 * Every turn appends a fresh block and older blocks stay untouched in history, so the latest block is authoritative.
 * The block is shallow semantic XML within TURN_CONTEXT_MAX_BYTES. When it would not fit, descriptions are cut
 * first, then controls; the entry mode, clarification guard, options, projects, titles, mounts, statuses and
 * screenshots are always kept.
 */
import type { EntryMode, ProjectCategory, ReferenceOwnership, StudioId } from './agent-projects.ts';
import type { GameSelfTestOutcome } from './game-contract.ts';

/** Upper bound for the whole block, in UTF-8 bytes. */
export const TURN_CONTEXT_MAX_BYTES = 6144;
/** At most this many referenced projects are listed. */
export const TURN_CONTEXT_MAX_REFERENCES = 5;
/** At most this many screenshots are listed per project. */
export const TURN_CONTEXT_MAX_SCREENSHOTS = 3;
const TITLE_MAX_BYTES = 120;
const CONTROLS_MAX_BYTES = 160;

/**
 * Optional per-turn clarification guard emitted only when clarification or Choice Card rendering must be restricted.
 * Omitted on normal card-capable Turn 1 so the Agent decides freely per L1 instructions.
 * - `forbid`: ask zero clarifying questions and emit no Choice Card (evals, follow-up turns, active projects,
 *   templates/remixes, attachments, coding, or post-clarification turns).
 * - `no_card`: host cannot render a Choice Card (CLI/external clients or hosts without Choice Card UI); never emit
 *   a Choice Card block and only ask 1 short sentence on zero category cue in `super-agent` mode.
 */
export type TurnContextClarification = 'forbid' | 'no_card';

export type TurnClarificationGuardInput = {
  /** Hard-forbid conditions where asking any clarifying question is disallowed. */
  isEval?: boolean;
  failFastOnApproval?: boolean;
  isDirectTrack?: boolean;
  isCoding?: boolean;
  isPublishTurn?: boolean;
  hasActiveOrReferencedProjects?: boolean;
  hasAttachments?: boolean;
  isFollowUpTurn?: boolean;
  hasCompactedHistory?: boolean;
  /** Whether the client can render an interactive Choice Card. */
  supportsChoiceCard?: boolean;
};

/**
 * Resolves the optional L4 `<clarification>` guard shared across Cloud and Local turns:
 * - `forbid` for any hard-locked direct condition (evals, failFast, direct track, coding, publish, existing projects, attachments, follow-ups);
 * - `no_card` when the client cannot render Choice Cards;
 * - `undefined` (omitted from L4) on normal card-capable Turn 1 so the Agent decides freely per L1.
 */
export function resolveTurnClarificationGuard(input: TurnClarificationGuardInput): TurnContextClarification | undefined {
  if (
    input.isEval
    || input.failFastOnApproval
    || input.isDirectTrack
    || input.isCoding
    || input.isPublishTurn
    || input.hasActiveOrReferencedProjects
    || input.hasAttachments
    || input.isFollowUpTurn
    || input.hasCompactedHistory
  ) {
    return 'forbid';
  }
  return input.supportsChoiceCard === true ? undefined : 'no_card';
}

export type TurnContextProject = {
  studio: StudioId;
  category: ProjectCategory;
  id: string;
  title: string;
  /** The mounted directory path (sandbox or local workspace). Omitted when not directly mounted. */
  mount?: { path: string; writable: boolean; ownership?: ReferenceOwnership };
  status?: string;
  selfTest?: GameSelfTestOutcome;
  controls?: string;
  /** Project-relative paths; listed only when the project is mounted. */
  screenshots?: readonly string[];
  description?: string;
};

/** At most this many options are listed. */
export const TURN_CONTEXT_MAX_OPTIONS = 16;
const OPTION_MAX_BYTES = 80;

export type TurnContext = {
  /** Selected studio or fine-grained composer mode (default prior, never a hard lock over explicit user prompts). */
  entryMode: EntryMode;
  /** Optional clarification restriction; omitted on normal card-capable Turn 1. */
  clarification?: TurnContextClarification;
  /** The composer options sent with this turn, as the user saw them (e.g. "Platformer", "Pixel art", "9:16"). */
  options?: readonly string[];
  active?: TurnContextProject;
  /** In order of relevance; the first TURN_CONTEXT_MAX_REFERENCES are listed, sorted by ID. */
  references?: readonly TurnContextProject[];
  /**
   * The folder of the conversation's outputs project (OPEND-6755). Writable while the conversation has no project the
   * Agent may write: files saved there are shown in the conversation and their media listed in the library.
   * Read-only once it has one, holding what the Agent made earlier.
   */
  outputs?: { path: string; access: 'rw' | 'ro' };
};

const encoder = new TextEncoder();

function bytes(text: string): number {
  return encoder.encode(text).length;
}

/** Cuts `text` to at most `maxBytes` UTF-8 bytes without splitting a character. */
function clip(text: string, maxBytes: number): string {
  if (bytes(text) <= maxBytes) return text;
  let out = '';
  let used = 0;
  for (const char of text) {
    used += bytes(char);
    if (used > maxBytes) break;
    out += char;
  }
  return out;
}

function escape(text: string): string {
  return text.replaceAll('\0', '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

function joinPath(mount: string, relative: string): string {
  return `${mount.replace(/\/+$/, '')}/${relative.replace(/^\/+/, '')}`;
}

type Optional = { controls?: string; description?: string };

function renderProject(tag: 'active_project' | 'project', project: TurnContextProject, optional: Optional, indent: string): string {
  const inner = `${indent}  `;
  const lines = [`${indent}<${tag} studio="${escape(project.studio)}" category="${escape(project.category)}" id="${escape(project.id)}">`,
    `${inner}<title>${escape(clip(project.title, TITLE_MAX_BYTES))}</title>`];
  const { mount } = project;
  if (mount) {
    const ownership = !mount.writable && mount.ownership ? ` access="${escape(mount.ownership)}"` : '';
    lines.push(`${inner}<mount writable="${mount.writable}"${ownership}>${escape(mount.path)}</mount>`);
  }
  if (project.status) lines.push(`${inner}<status>${escape(project.status)}</status>`);
  if (project.selfTest) lines.push(`${inner}<self_test>${escape(project.selfTest)}</self_test>`);
  if (optional.controls) lines.push(`${inner}<controls>${escape(optional.controls)}</controls>`);
  const screenshots = mount ? (project.screenshots ?? []).slice(0, TURN_CONTEXT_MAX_SCREENSHOTS) : [];
  if (screenshots.length) lines.push(`${inner}<screenshots>${escape(screenshots.map(item => joinPath(mount!.path, item)).join(', '))}</screenshots>`);
  if (optional.description) lines.push(`${inner}<description>${escape(optional.description)}</description>`);
  lines.push(`${indent}</${tag}>`);
  return lines.join('\n');
}

/** Renders the L4 block for one turn. */
export function renderTurnContext(context: TurnContext): string {
  const options = (context.options ?? []).map(item => clip(item.replaceAll('\0', '').trim(), OPTION_MAX_BYTES)).filter(Boolean)
    .slice(0, TURN_CONTEXT_MAX_OPTIONS);
  const head = [
    `<entry_mode>${escape(context.entryMode)}</entry_mode>`,
    ...(context.clarification ? [`<clarification>${escape(context.clarification)}</clarification>`] : []),
    ...(options.length ? [`<requested_options>${options.map(item => `<option>${escape(item)}</option>`).join('')}</requested_options>`] : []),
    ...(context.outputs?.access === 'rw'
      ? [`<outputs path="${escape(context.outputs.path)}">Save the images, audio, video and other files you make for the user in this folder, not in another sandbox directory: the user sees them in the conversation and in Assets.</outputs>`]
      : context.outputs
        ? [`<outputs path="${escape(context.outputs.path)}" access="ro">Files you made for the user earlier in this conversation, read-only.</outputs>`]
        : []),
  ];
  const references = (context.references ?? []).slice(0, TURN_CONTEXT_MAX_REFERENCES)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!context.active && !references.length) return `<opendesign_turn_context>${head.join('')}</opendesign_turn_context>`;

  const projects = [...(context.active ? [context.active] : []), ...references];
  const optional: Optional[] = projects.map(project => ({
    controls: project.controls ? clip(project.controls.replaceAll('\0', ''), CONTROLS_MAX_BYTES) : undefined,
    description: project.description?.replaceAll('\0', '') || undefined,
  }));
  const render = () => {
    const lines = ['<opendesign_turn_context>', ...head.map(line => `  ${line}`)];
    let index = 0;
    if (context.active) lines.push(renderProject('active_project', context.active, optional[index++], '  '));
    if (references.length) {
      lines.push('  <referenced_projects>');
      for (const reference of references) lines.push(renderProject('project', reference, optional[index++], '    '));
      lines.push('  </referenced_projects>');
    }
    lines.push('</opendesign_turn_context>');
    return lines.join('\n');
  };

  // Shorten descriptions from the last project backwards, then drop controls the same way.
  for (const field of ['description', 'controls'] as const) {
    for (let index = optional.length - 1; index >= 0; index--) {
      const value = optional[index][field];
      if (!value) continue;
      if (bytes(render()) <= TURN_CONTEXT_MAX_BYTES) return render();
      if (field === 'controls') {
        optional[index][field] = undefined;
        continue;
      }
      // Escaping can make the rendered text longer than the value, so cut again until the block fits or nothing is left.
      let kept = value;
      for (let over = bytes(render()) - TURN_CONTEXT_MAX_BYTES; kept && over > 0; over = bytes(render()) - TURN_CONTEXT_MAX_BYTES) {
        kept = clip(kept, bytes(kept) - over);
        optional[index][field] = kept || undefined;
      }
    }
  }
  return render();
}
