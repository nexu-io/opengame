import type {
  CloudBridgeGenerationFinishedEvent, CloudTrackingBridgeHooks, CloudTrackingBridgeActor,
} from '../../../shared/cloud-tracking-bridge.ts';

type GenerationGap = 'missing_id' | 'invalid_attempt';
type Observation = Pick<CloudBridgeGenerationFinishedEvent,
  'generationId' | 'attemptNo' | 'outcome' | 'failureCode' | 'failureCategory'> & { generationGap?: GenerationGap };

export type PilotGenerationEvent = CloudBridgeGenerationFinishedEvent & {
  generationGap?: GenerationGap;
  generationObservations?: Observation[];
};

export type PilotTrackingHooks = CloudTrackingBridgeHooks & {
  onGenerationReplay?: (actor: CloudTrackingBridgeActor, event: PilotGenerationEvent) => void | Promise<void>;
};

function observation(event: PilotGenerationEvent): Observation {
  const { generationId, attemptNo, outcome, failureCode, failureCategory, generationGap } = event;
  return { generationId, attemptNo, outcome, failureCode, failureCategory, generationGap };
}

export function sourceGap(jobId: string | undefined, attempt: unknown): GenerationGap | undefined {
  if (!jobId) return 'missing_id';
  // Pilot omits attemptNo for the initial job.
  if (attempt !== undefined && (typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1)) {
    return 'invalid_attempt';
  }
}


// Keep the original turn-level analytics key. Replays can still carry trusted
// identity, a distinct retry number or a new diagnostic.
export function* newGenerationEvents(
  hooks: PilotTrackingHooks, actor: CloudTrackingBridgeActor, events: PilotGenerationEvent[], emittedIds: Set<string>,
) {
  for (const event of events) {
    const attemptKey = `${event.generationId}:${event.attemptNo}`;
    if (!emittedIds.has(attemptKey)) {
      emittedIds.add(attemptKey);
      yield event;
      continue;
    }
    try {
      void Promise.resolve(hooks.onGenerationReplay?.(actor, event)).catch(reportGenerationHookFailure);
    } catch {
      reportGenerationHookFailure();
    }
  }
}

export function reportGenerationHookFailure() {
  console.warn('Pilot generation tracking hook failed');
}

export function addGeneration(
  events: PilotGenerationEvent[], seen: Map<string, number>, key: string,
  event: PilotGenerationEvent, generationGap?: GenerationGap,
) {
  const index = seen.get(key);
  const row = generationGap ? { ...event, generationGap } : event;
  if (index === undefined) {
    seen.set(key, events.length);
    events.push(row);
    return;
  }
  const first = events[index];
  const observations = first.generationObservations ??= [observation(first)];
  if (observations.some(item => item.generationGap === generationGap)) return;
  observations.push(observation(row));
  if (!generationGap) delete first.generationGap;
}

export function immediateGeneration(event: PilotGenerationEvent, jobId: string | undefined, attemptNo: unknown) {
  const generationGap = sourceGap(jobId, attemptNo);
  if (generationGap) return { ...event, generationGap };
  if (typeof attemptNo === 'number' && attemptNo !== event.attemptNo) {
    return { ...event, generationObservations: [{ ...observation(event), attemptNo }] };
  }
  return event;
}
