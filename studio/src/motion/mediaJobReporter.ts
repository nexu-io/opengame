import { useLayoutEffect, useMemo, type RefObject } from 'react';
import type { GenerationJob } from '../../../shared/gateway';
import { readPublicBase } from '../../../shared/public-base';
import { desktopJobsBridge, type Report, type State } from '../utils/desktopJobs';
import { WORKSPACE_LOCATION_CHANGED } from '../utils/workspaceHistory';
import { hasSavedGeneration } from './assetTasks';
import { gatewayRequest } from './gatewayClient';
import { getPrivateCacheEpoch } from './swrCache';
import { readWorkspacePage } from './workspacePageRouting';

type Job = GenerationJob & { progress?: number };
type Sample = Pick<Report, 'state' | 'progress'>;
type Submission = { id: string; jobId: string; updatedAt: number; initial: Sample };
type Entry = Submission & {
  latest: Sample;
  last?: Sample;
  checkedAt: number;
  revision: number;
  seq: number;
  phase: 'idle' | 'sending' | 'paused';
  failures: number;
  notBefore: number;
  sentAt: number;
  timer?: ReturnType<typeof setTimeout>;
};

const heartbeat = 30_000;
const retryDelay = 1100;
const maxFailures = 3;
const maxActiveJobs = 16;

export function desktopJobScene(pathname = globalThis.location?.pathname ?? '') {
  const destination = readWorkspacePage('', '', pathname).studio;
  if (!destination) return;
  const { studio, scene } = destination;
  if (studio.surface !== 'media' || (scene.modality !== 'image' && scene.modality !== 'video')
    || !studio.scenes.some(id => id === scene.id)) return;
  const prefix = readPublicBase()?.pagePrefix ?? '';
  if (pathname === `${prefix}/create/${scene.id}` || pathname === `${prefix}/${studio.id}/${scene.id}`) return scene.id;
}

function sample(job: Job): Sample | undefined {
  switch (job.state) {
    case 'queued':
    case 'running': {
      const state: State = job.state === 'queued' ? 'QUEUED' : 'RUNNING';
      return !job.savePending && typeof job.progress === 'number' && job.progress >= 0 && job.progress < 100
        ? { state, progress: job.progress / 100 } : { state };
    }
    case 'completed':
      if (job.savePending) return { state: 'RUNNING' };
      return hasSavedGeneration(job) ? { state: 'SUCCEEDED' } : undefined;
    case 'failed': return { state: 'FAILED' };
    case 'cancelled': return { state: 'CANCELLED' };
  }
}

function submission(job: Job): Submission | undefined {
  if ((job.modality !== 'image' && job.modality !== 'video') || job.library?.conversationId
    || (job.state !== 'queued' && job.state !== 'running') || !job.id) return;
  const jobId = `opengame/${job.modality}/${job.id}`;
  if (jobId.length > 256 || /[\x00-\x1f\x7f]/.test(jobId)) return;
  return { id: job.id, jobId, updatedAt: job.updatedAt, initial: sample(job)! };
}

export function queuePendingMediaJob(pending: Map<string, Submission>, job: GenerationJob) {
  const value = submission(job);
  if (value && pending.size < maxActiveJobs && !pending.has(job.id)) pending.set(job.id, value);
}

function terminal(value: Sample) {
  return value.state !== 'QUEUED' && value.state !== 'RUNNING';
}

function createReporter(scene: string, epoch: number) {
  const jobs = new Map<string, Entry>();
  const finished = new Set<string>();
  let controller = new AbortController();
  let interval: ReturnType<typeof setInterval> | undefined;
  let refreshing = false;
  let lastRecovery = -Infinity;
  let revision = 0;

  function current() {
    return epoch === getPrivateCacheEpoch() && scene === desktopJobScene();
  }

  function schedule() {
    const needed = document.hidden && navigator.onLine && current() && desktopJobsBridge()
      && [...jobs.values()].some(entry => entry.last && entry.phase !== 'paused');
    if (needed && interval === undefined) interval = setInterval(() => void refresh('heartbeat'), heartbeat);
    if (!needed) {
      clearInterval(interval);
      interval = undefined;
    }
  }

  async function send(host: NonNullable<ReturnType<typeof desktopJobsBridge>>, entry: Entry, value: Sample) {
    entry.phase = 'sending';
    entry.sentAt = performance.now();
    entry.notBefore = entry.sentAt + 500;
    let result: 'accepted' | 'retry' | 'rejected' = 'retry';
    try {
      const response = await host.report({ jobId: entry.jobId, seq: entry.seq++, ...value });
      if (response?.ok === true && response.data === null) result = 'accepted';
      else if (response?.ok !== false || response.error?.retryable === false) result = 'rejected';
    } catch { /* A closed transport can reject instead of returning a bare failure. */ }
    if (jobs.get(entry.id) !== entry || !current()) return;
    if (result === 'rejected' || (result === 'accepted' && terminal(value))) {
      jobs.delete(entry.id);
      finished.add(entry.id);
    } else if (result === 'retry') {
      // The native rate window starts after dispatch. Wakeups must respect the full delay.
      entry.notBefore = performance.now() + retryDelay;
      entry.phase = ++entry.failures >= maxFailures ? 'paused' : 'idle';
      if (entry.phase === 'paused') lastRecovery = -Infinity;
    } else {
      entry.last = value;
      entry.failures = 0;
      entry.phase = 'idle';
    }
    schedule();
    if (entry.phase === 'idle') flush(entry);
  }

  function flush(entry: Entry) {
    if (entry.phase !== 'idle' || entry.timer !== undefined || !navigator.onLine || !current()) return;
    // Desktop requires a real accepted active sample before it can notify on completion.
    // After 90 seconds the host accepts late completion silently, so never replay an accepted sample to renew it.
    const value = !entry.last && terminal(entry.latest) ? entry.initial : entry.latest;
    const now = performance.now();
    if (entry.last && !entry.failures && now - entry.sentAt < heartbeat
      && entry.last.state === value.state && entry.last.progress === value.progress) return;
    if (now < entry.notBefore) {
      entry.timer = setTimeout(() => {
        entry.timer = undefined;
        flush(entry);
      }, Math.ceil(entry.notBefore - now));
      return;
    }
    const host = desktopJobsBridge();
    if (host) void send(host, entry, value);
    else schedule();
  }

  function observe(job: Job, request: number) {
    const entry = jobs.get(job.id);
    if (!entry || !navigator.onLine || job.updatedAt < entry.updatedAt
      || (job.updatedAt === entry.updatedAt && request < entry.revision)) return;
    entry.revision = request;
    entry.checkedAt = Date.now();
    entry.updatedAt = job.updatedAt;
    const next = sample(job);
    // Saving maps to RUNNING for heartbeats, but is not a submission sample.
    if (next && (entry.last || !job.savePending)) entry.latest = next;
    flush(entry);
  }

  async function refresh(reason: 'heartbeat' | 'missing' | 'recover' | 'paused') {
    if (!current() || !desktopJobsBridge()) return schedule();
    if (refreshing || !navigator.onLine || !jobs.size) return;
    refreshing = true;
    const signal = controller.signal;
    const request = ++revision;
    await Promise.all([...jobs].map(async ([jobId, entry]) => {
      const paused = entry.phase === 'paused';
      if (paused && reason !== 'recover' && reason !== 'paused') return;
      if (!paused && (reason === 'paused' || (document.hidden && !entry.last))) return;
      if (reason === 'missing' && Date.now() - entry.checkedAt < heartbeat) return;
      entry.checkedAt = Date.now();
      try {
        const { job } = await gatewayRequest<{ job: Job }>('phase1/call', 'POST', {
          name: 'openmotion_assets_use', arguments: { action: 'status', jobId }, channel: 'gui',
        }, { suppressAuthRecovery: true, signal, timeoutMs: 20_000 });
        if (signal.aborted || job.id !== jobId || jobs.get(jobId) !== entry || !current()) return;
        // Retry once after a recovery read. A failed attempt returns to paused.
        if (paused) entry.phase = 'idle';
        observe(job, request);
        flush(entry);
      } catch (error) {
        const status = (error as { status?: number } | null)?.status;
        if (!signal.aborted && (status === 401 || status === 403)) reset();
      }
    }));
    if (!signal.aborted) refreshing = false;
  }

  function invalidate() {
    lastRecovery = -Infinity;
    controller.abort();
    controller = new AbortController();
    refreshing = false;
    schedule();
  }

  function reset() {
    invalidate();
    for (const entry of jobs.values()) clearTimeout(entry.timer);
    jobs.clear();
    finished.clear();
    schedule();
  }

  function recover(reason: 'recover' | 'paused') {
    if (!current() || !desktopJobsBridge()) return schedule();
    if (!jobs.size || !navigator.onLine) return;
    const now = performance.now();
    if (now - lastRecovery < 500) return;
    invalidate();
    lastRecovery = now;
    const signal = controller.signal;
    void refresh(reason).then(() => {
      if (!signal.aborted) for (const entry of jobs.values()) flush(entry);
    });
  }

  function ready() {
    schedule();
    if (!desktopJobsBridge()) return;
    for (const entry of jobs.values()) flush(entry);
    if ([...jobs.values()].some(entry => entry.phase === 'paused')) recover('paused');
  }

  function reconnect() { recover('recover'); }

  function visibility() {
    schedule();
    if (!document.hidden) reconnect();
  }

  function focus() {
    if (!document.hidden) reconnect();
  }

  function track(value: Submission, latest?: Job) {
    const { id } = value;
    if (!current() || finished.has(id) || jobs.has(id) || jobs.size >= maxActiveJobs || finished.size + jobs.size >= 512) return;
    const entry: Entry = {
      ...value, latest: value.initial, checkedAt: Date.now(), revision: ++revision,
      seq: 0, failures: 0, phase: 'idle', sentAt: -Infinity, notBefore: 0,
    };
    jobs.set(id, entry);
    if (latest?.id === id) observe(latest, entry.revision);
    flush(entry);
  }

  window.addEventListener('focus', focus);
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', invalidate);
  window.addEventListener('pageshow', reconnect);
  window.addEventListener('od-jobs-v1-reconcile', reconnect);
  document.addEventListener('visibilitychange', visibility);

  return {
    reset, ready, track,
    beginPoll() {
      const signal = controller.signal;
      if (!navigator.onLine) return;
      const request = ++revision;
      return (incoming: Job[]) => {
        if (signal.aborted || !current()) return;
        for (const job of incoming) observe(job, request);
        if (!document.hidden && [...jobs.values()].some(entry => Date.now() - entry.checkedAt >= heartbeat)) {
          void refresh('missing');
        }
      };
    },
    created(job: Job, latest?: Job) {
      const value = submission(job);
      if (value) track(value, latest);
    },
    dispose() {
      reset();
      window.removeEventListener('focus', focus);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', invalidate);
      window.removeEventListener('pageshow', reconnect);
      window.removeEventListener('od-jobs-v1-reconcile', reconnect);
      document.removeEventListener('visibilitychange', visibility);
    },
  };
}

type Reporter = ReturnType<typeof createReporter>;
let shared: { scene: string; epoch: number; reporter: Reporter; users: number } | undefined;

export function acquireMediaJobReporter() {
  const scene = desktopJobScene();
  if (!scene || !desktopJobsBridge()) return;
  const epoch = getPrivateCacheEpoch();
  if (!shared || shared.scene !== scene || shared.epoch !== epoch) {
    shared?.reporter.dispose();
    shared = { scene, epoch, reporter: createReporter(scene, epoch), users: 0 };
  }
  const owner = shared;
  owner.users++;
  return {
    reporter: owner.reporter,
    release() {
      if (--owner.users === 0 && owner === shared) {
        owner.reporter.dispose();
        shared = undefined;
      }
    },
  };
}

function pageSession(scene: string, epoch: number, knownJobs: RefObject<GenerationJob[]>) {
  const pending = new Map<string, Submission>();
  let lease: ReturnType<typeof acquireMediaJobReporter>;
  let active = false;
  const current = () => active && epoch === getPrivateCacheEpoch() && scene === desktopJobScene();
  const latest = (id: string) => knownJobs.current.find(job => job.id === id);

  function register() {
    if (!current()) return;
    if (lease) return lease.reporter.ready();
    lease = acquireMediaJobReporter();
    if (!lease) return;
    for (const value of pending.values()) lease.reporter.track(value, latest(value.id));
    pending.clear();
  }

  function leave() {
    active = false;
    pending.clear();
    lease?.release();
    lease = undefined;
    window.removeEventListener('od-jobs-v1-ready', register);
    window.removeEventListener(WORKSPACE_LOCATION_CHANGED, checkRoute);
    window.removeEventListener('popstate', checkRoute);
  }

  function checkRoute() {
    if (!current()) leave();
  }

  return {
    attach() {
      active = true;
      window.addEventListener('od-jobs-v1-ready', register);
      window.addEventListener(WORKSPACE_LOCATION_CHANGED, checkRoute);
      window.addEventListener('popstate', checkRoute);
      register();
      return leave;
    },
    get connected() { return Boolean(lease && current() && desktopJobsBridge()); },
    beginPoll() { return lease?.reporter.beginPoll(); },
    reset() {
      pending.clear();
      lease?.reporter.reset();
    },
    created(job: Job) {
      if (!current()) return;
      if (lease) lease.reporter.created(job, latest(job.id));
      else queuePendingMediaJob(pending, job);
    },
  };
}

export function useMediaJobReporter(active: boolean, knownJobs: RefObject<GenerationJob[]>) {
  const pathname = active ? globalThis.location?.pathname : undefined;
  const scene = useMemo(() => pathname ? desktopJobScene(pathname) : undefined, [pathname]);
  const epoch = getPrivateCacheEpoch();
  const session = useMemo(() => scene ? pageSession(scene, epoch, knownJobs) : undefined, [scene, epoch, knownJobs]);
  useLayoutEffect(() => session?.attach(), [session]);
  return session;
}
