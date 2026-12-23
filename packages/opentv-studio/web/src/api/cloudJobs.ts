import type { AdaptSessionDetail, RemakeLibraryItem } from '../../../../../packages/opentv-shared/remake-types.ts';
import type { JobStatus } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { WorkflowJob } from '../../../../../packages/opentv-shared/types.ts';
import { ApiError, JobCancelledError } from './job-poll.ts';
import type { CloudRequest } from './cloudCanvas.ts';

export type JobRow = Pick<WorkflowJob, 'id' | 'projectId' | 'canvasId' | 'nodeId'> & {
  status: JobStatus;
  errorCode?: string | null;
  errorMessage?: string | null;
};

export function workflowJob(row: JobRow): WorkflowJob {
  const status = row.status;
  const finished = ['failed', 'cancelled', 'skipped_upstream_failed', 'succeeded'].includes(status);
  const now = new Date().toISOString();
  const detail = [row.errorCode, row.errorMessage].filter((v): v is string => typeof v === 'string' && v.trim().length > 0).join(': ');
  return {
    ...row, kind: 'node', startedAt: now, finishedAt: finished ? now : undefined,
    cancellable: !finished && status !== 'cancelling' && status !== 'submitting',
    message: detail || status,
    ...(detail ? { error: detail } : {}),
    progress: finished ? 100 : status === 'queued' ? 0 : 1,
    status: status === 'succeeded' ? 'completed' : status === 'cancelled' ? status :
      finished ? 'error' : status === 'queued' ? status : 'running',
  };
}

export type Submission = {
  jobId: string; kind?: string; analysisId?: string; runId?: string;
  itemId?: string; modelUsed?: string; description?: string;
};

// A status-only snapshot must be resolved against the exact submitted material,
// proposal or run, even if a different one is already the most recent.
async function readAdaptResult(read: CloudRequest, submission: Submission, signal: AbortSignal) {
  const { kind, jobId, itemId, analysisId, runId } = submission;
  if (kind === 'adapt_cast_generate') {
    if (!itemId || itemId !== 'cast-' + jobId) return;
    const { items } = await read<{ items: RemakeLibraryItem[] }>('/remake/library?itemId=' + encodeURIComponent(itemId),
      { signal, cache: 'no-store' });
    signal.throwIfAborted();
    const item = items?.find(i => i.id === itemId && i.materialId === itemId);
    if (!item?.imageUrl) return;
    const description = submission.description ?? '';
    return {
      item: { ...item, prompt: description }, modelUsed: submission.modelUsed ?? '',
      member: { id: itemId, libraryItemId: itemId, name: item.name, description, photoUrl: item.imageUrl,
        source: 'generated', createdAt: new Date().toISOString() },
    };
  }
  if (kind === 'adapt_revise_shot' && analysisId && runId) {
    const path = '/remake/adapt/' + encodeURIComponent(analysisId) + '/runs/' + encodeURIComponent(runId)
      + '/proposals/' + encodeURIComponent(jobId);
    const result = await read<Submission & { proposal: { summary: string; action: string; prompt: string } }>(
      path, { signal, cache: 'no-store' });
    signal.throwIfAborted();
    if (result.jobId !== jobId || result.analysisId !== analysisId || result.runId !== runId) return;
    const { proposal } = result;
    if (proposal?.summary && proposal.action && proposal.prompt) return { proposal };
    return;
  }
  if (!analysisId || !runId || !kind || ![
    'adapt_analyze', 'adapt_regenerate_suggestions', 'adapt_draft_script', 'adapt_replan',
  ].includes(kind)) return;
  const path = '/remake/adapt/' + encodeURIComponent(analysisId) + '?runId=' + encodeURIComponent(runId);
  const { analysis, draft, activeRunId } = await read<AdaptSessionDetail>(path, { signal, cache: 'no-store' });
  signal.throwIfAborted();
  if (analysis?.id !== analysisId || activeRunId !== runId) return;
  if (kind === 'adapt_analyze') return { analysis, reused: false };
  if (kind === 'adapt_regenerate_suggestions') {
    if (Array.isArray(analysis.suggestions)) return { suggestions: analysis.suggestions, modelUsed: analysis.modelUsed };
    return;
  }
  if (draft?.runId === runId && draft.analysisId === analysisId) return { draft };
}

type Snapshot<T> = { status: JobStatus; errorCode?: string | null; errorMessage?: string | null; result?: T; result_payload?: T; job?: JobRow };

function pause(signal: AbortSignal, delay: number) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(done, delay);
    function done() {
      signal.removeEventListener('abort', done);
      clearTimeout(timer);
      if (signal.aborted) reject(signal.reason);
      else resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

export async function pollCloudResult<T>(
  read: CloudRequest, submission: Submission, signal: AbortSignal, interval = 1000, onTerminal?: () => void,
) {
  if (!submission?.jobId) throw new Error('Missing job ID');
  const path = '/generation/jobs/' + encodeURIComponent(submission.jobId);
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)]);
  // Project SSE is advisory. Recover the accepted job and its exact result via GET
  // even when a gateway restart drops the stream and an in-flight read together.
  const retryRead: CloudRequest = async <T>(path: string, init?: RequestInit) => {
    for (let attempt = 0; ; attempt++) {
      init?.signal?.throwIfAborted();
      try {
        return await read<T>(path, init);
      } catch (error) {
        const transient = error instanceof TypeError || (error instanceof ApiError && error.status >= 500);
        if (!transient || attempt >= 3 || init?.signal?.aborted) throw error;
        await pause(lifetime, interval * (attempt + 1));
      }
    }
  };
  for (;;) {
    lifetime.throwIfAborted();
    const snapshot = await retryRead<Snapshot<T>>(path, { signal: lifetime, cache: 'no-store' });
    lifetime.throwIfAborted();
    const status = snapshot.job?.status ?? snapshot.status;
    if (status === 'cancelled' || status === 'failed' || status === 'skipped_upstream_failed') onTerminal?.();
    if (status === 'cancelled') throw new JobCancelledError();
    const errorCode = snapshot.errorCode ?? snapshot.job?.errorCode ?? undefined;
    const errorMessage = snapshot.errorMessage ?? snapshot.job?.errorMessage ?? undefined;
    if (status === 'failed' && submission.kind?.startsWith('adapt_')) {
      throw new ApiError(errorMessage || 'Job failed', 500, errorCode ? { code: errorCode } : undefined);
    }
    if (status === 'succeeded') {
      const result = snapshot.result ?? snapshot.result_payload ?? await readAdaptResult(retryRead, submission, lifetime);
      if (result === undefined) throw new Error('Missing job result');
      if (submission.kind === 'adapt_draft_script') {
        const draft = (result as Pick<AdaptSessionDetail, 'draft'>)?.draft;
        if (!draft || draft.analysisId !== submission.analysisId || draft.runId !== submission.runId) {
          throw new Error('Mismatched draft result');
        }
      }
      onTerminal?.();
      return result as T;
    }
    if (!['queued', 'running', 'submitting', 'cancelling'].includes(status)) {
      throw new ApiError(errorMessage || 'Job failed', 500, errorCode ? { code: errorCode } : undefined);
    }
    await pause(lifetime, interval);
  }
}

// A lost GET does not imply a failed draft. Retain the accepted job across
// reloads and user retries, without storing prompts or replaying its POST.
export function draftTracker(
  read: CloudRequest, workspace: string, analysisId: string, from: string | null, signal: AbortSignal, interval = 1000,
) {
  const key = (run: string | null) => JSON.stringify(['opentv-draft', workspace, analysisId, run]);
  type Ticket = Submission & { from: string | null; expires: number };
  function watch<T>(ticket: Ticket, save: boolean) {
    const { kind, jobId, runId } = ticket;
    if (kind !== 'adapt_draft_script' || ticket.analysisId !== analysisId || !runId ||
        ![jobId, runId].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))) return;
    const keys = new Set([key(ticket.from), key(runId)]);
    if (save) {
      try {
        for (const k of keys) sessionStorage.setItem(k, JSON.stringify(ticket));
      } catch { /* Polling still works without storage. */ }
    }
    return pollCloudResult<T>(read, ticket, signal, interval, () => {
      try {
        for (const k of keys) {
          if (JSON.parse(sessionStorage.getItem(k) ?? 'null')?.jobId === jobId) sessionStorage.removeItem(k);
        }
      } catch { /* Optional storage. */ }
    });
  }
  return {
    accept<T>(job: Submission) {
      const { kind, jobId, runId, analysisId } = job;
      return watch<T>({ kind, jobId, runId, analysisId, from, expires: Date.now() + 3600000 }, true);
    },
    resume<T>() {
      if (signal.aborted) return;
      try {
        const ticket: Ticket | null = JSON.parse(sessionStorage.getItem(key(from)) ?? 'null');
        if (ticket && (ticket.from === from || ticket.runId === from) && ticket.expires > Date.now()) {
          return watch<T>(ticket, false);
        }
      } catch { /* Optional storage. */ }
    },
  };
}

type Batch = { canvasId: string; expectedRevision: string; batchId: string; nodeId?: string; nodeIds?: string[] };
type Card = { quoteId: string; baselineCost: string; retakeCap: string };
export async function quoteBatch(
  request: CloudRequest, project: string, batch: Batch, signal: AbortSignal,
  approve: (card: Card) => Promise<boolean>,
) {
  const path = '/projects/' + encodeURIComponent(project) + '/quote-confirmations';
  const init = { method: 'POST', body: JSON.stringify(batch), signal };
  const card = await request<Card>(path, init);
  signal.throwIfAborted();
  if (!card.quoteId || !/^\d+$/.test(card.baselineCost) || !/^\d+$/.test(card.retakeCap)) throw new Error('Invalid quote');
  if (!await approve(card)) return;
  signal.throwIfAborted();
  // Confirmation creates the run. Never submit another paid run on a lost acknowledgement.
  return request<{ executedRunId: string }>(path + '/' + encodeURIComponent(card.quoteId) + '/confirm', init);
}
