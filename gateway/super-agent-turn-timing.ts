/**
 * Turn timing for the conversation's turn events (OPEND-6244).
 *
 * A turn is timed from the user's click: the page reports how long it took from the click to the turn request
 * (`clientPrepMs`), and the server adds the time from accepting the request to each point of a cloud turn. The sum
 * leaves out only the time the request and the pushed updates spend on the network.
 */
import type { PilotTurnMilestone } from './cloud/pilot/run.ts';

/** Upper bound of the page-reported time from the click to the request; larger values are clamped to it. */
export const CLIENT_PREP_MS_MAX = 120_000;

/** Upper bound of the tracking schema's integer fields. */
const FIELD_MS_MAX = 86_400_000;

/** What started a turn: the user's message, a queued message sent after the previous turn, or a message that interrupted it. */
export type SuperAgentTriggerSource = 'user' | 'queued' | 'steer';

export type TurnTiming = {
  /** The turn's requestId, shared by its start and result events. */
  runId: string;
  triggerSource?: SuperAgentTriggerSource;
  /** `performance.now()` when the server accepted the request; absent for a turn picked up after a restart. */
  acceptedAt?: number;
  clientPrepMs?: number;
  marks: Partial<Record<PilotTurnMilestone, number>>;
};

/** The page-reported time from the click to the request, clamped to 0–CLIENT_PREP_MS_MAX; absent when not a number. */
export function clientPrepMs(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return Math.round(Math.min(CLIENT_PREP_MS_MAX, Math.max(0, value)));
}

export function acceptTurn(
  runId: string,
  triggerSource: SuperAgentTriggerSource,
  rawClientPrepMs: unknown,
  acceptedAt: number = performance.now(),
): TurnTiming {
  const prep = clientPrepMs(rawClientPrepMs);
  return { runId, triggerSource, acceptedAt, ...(prep !== undefined ? { clientPrepMs: prep } : {}), marks: {} };
}

/** Records the first time a turn reaches a point; later calls for the same point are ignored. */
export function markTurn(timing: TurnTiming | undefined, milestone: PilotTurnMilestone, at: number = performance.now()): void {
  if (timing && timing.marks[milestone] === undefined) timing.marks[milestone] = at;
}

/** Milliseconds since the click (or since acceptance when the page did not report the click). */
export function sinceClickMs(timing: TurnTiming, at: number): number | undefined {
  if (timing.acceptedAt === undefined) return undefined;
  return Math.min(FIELD_MS_MAX, Math.max(0, Math.round((timing.clientPrepMs ?? 0) + at - timing.acceptedAt)));
}

const MILESTONE_FIELDS = {
  session_ready: 'session_ready_ms',
  input_sent: 'input_sent_ms',
  first_event: 'first_event_ms',
  first_content: 'first_content_ms',
} as const satisfies Record<PilotTurnMilestone, string>;

/** The result event's pairing and timing fields. A point the turn never reached is left out, not sent as 0. */
export function turnTimingFields(timing: TurnTiming | undefined): {
  run_id?: string;
  trigger_source?: SuperAgentTriggerSource;
  session_ready_ms?: number;
  input_sent_ms?: number;
  first_event_ms?: number;
  first_content_ms?: number;
} {
  if (!timing) return {};
  const fields: ReturnType<typeof turnTimingFields> = {
    run_id: timing.runId,
    ...(timing.triggerSource ? { trigger_source: timing.triggerSource } : {}),
  };
  for (const [milestone, field] of Object.entries(MILESTONE_FIELDS) as [PilotTurnMilestone, typeof MILESTONE_FIELDS[PilotTurnMilestone]][]) {
    const at = timing.marks[milestone];
    const ms = at === undefined ? undefined : sinceClickMs(timing, at);
    if (ms !== undefined) fields[field] = ms;
  }
  return fields;
}
