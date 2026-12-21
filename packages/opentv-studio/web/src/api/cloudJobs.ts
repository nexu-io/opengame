import type { JobStatus } from '../../../../../packages/opentv-shared/cloud-contracts.ts';
import type { WorkflowJob } from '../../../../../packages/opentv-shared/types.ts';
import { ApiError, JobCancelledError } from './job-poll.ts';
import type { CloudRequest } from './cloudCanvas.ts';

export type JobRow = Pick<WorkflowJob, 'id' | 'projectId' | 'canvasId' | 'nodeId'> & { status: JobStatus };

export function workflowJob(row: JobRow): WorkflowJob {
  const status = row.status;
  const finished = ['failed', 'cancelled', 'skipped_upstream_failed', 'succeeded'].includes(status);
  const now = new Date().toISOString();
  return {
    ...row, kind: 'node', startedAt: now, finishedAt: finished ? now : undefined,
    cancellable: !finished && status !== 'cancelling' && status !== 'submitting',
    message: status, progress: finished ? 100 : status === 'queued' ? 0 : 1,
    status: status === 'succeeded' ? 'completed' : status === 'cancelled' ? status :
      finished ? 'error' : status === 'queued' ? status : 'running',
  };
}

type Submission = { jobId: string };
type Snapshot<T> = { status: JobStatus; result?: T; result_payload?: T; job?: JobRow };

export async function pollCloudResult<T>(read: CloudRequest, submission: Submission, signal: AbortSignal, interval = 1000) {
  if (!submission?.jobId) throw new Error('Missing job ID');
  const path = '/generation/jobs/' + encodeURIComponent(submission.jobId);
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(60 * 60 * 1000)]);
  for (;;) {
    lifetime.throwIfAborted();
    const snapshot = await read<Snapshot<T>>(path, { signal: lifetime, cache: 'no-store' });
    lifetime.throwIfAborted();
    const status = snapshot.job?.status ?? snapshot.status;
    if (status === 'cancelled') throw new JobCancelledError();
    if (status === 'succeeded') {
      const result = snapshot.result ?? snapshot.result_payload;
      if (result === undefined) throw new Error('Missing job result');
      return result;
    }
    if (!['queued', 'running', 'submitting', 'cancelling'].includes(status)) throw new ApiError('Job failed', 500);
    await new Promise<void>(resolve => setTimeout(resolve, interval));
  }
}

type Batch = { canvasId: string; expectedRevision: string; batchId: string; nodeId?: string };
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
