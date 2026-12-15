// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { preloadAllWorkspacePages } from '../router/lazyPages';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { setCloudFeatureOverridesForTest } from '../utils/cloudFeatures';
import { navigateWorkspaceHistory } from '../utils/workspaceHistory';
import { PILOT_RUNTIME_ID } from '../../../shared/agent-runtimes';
import { SUPER_AGENT_API } from '../../../shared/super-agent';
import { resetAccountSummaryCacheForTest } from './AccountSettings';
import { AUTH_PENDING_DRAFT_KEY, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';
import { buildBrowserTrackingRuntimeConfig } from '../../../shared/tracking-runtime-config.ts';
import { configureTrackingV2, flushTrackingV2, resetTrackingV2ForTests } from './trackingV2';
import { MotionApp } from './MotionApp';

vi.mock('./MotionProjectEditor', () => ({ preloadMotionProjectEditor: vi.fn() }));
vi.mock('./ArtifactViewer', () => ({ ArtifactViewer: ({ artifact }: { artifact: { projectId: string } }) => <div data-viewer-project={artifact.projectId} /> }));
vi.mock('./tracking', () => ({ trackMotion: vi.fn(), isBrowserTrackingSuppressed: () => false }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type Click = { event_name: string; trace_id?: string; test_run_id?: string; properties: Record<string, unknown> };
const tracked: Click[] = [];
function captureTracking(init?: RequestInit) {
  tracked.push(...JSON.parse(String(init?.body)).events);
  return Response.json({ ok: true });
}
const draftEdits = () => tracked.filter(event => event.event_name === 'draft_edited');
const submissions = () => tracked.filter(event =>
  event.event_name === 'element_clicked' && event.properties.area === 'composer'
  && (event.properties.element === 'run_super_agent' || event.properties.element === 'try_prompt'));

const SAMPLE = '11111111-1111-1111-1111-111111111111';
const SAMPLE_SESSION = '44444444-4444-4444-4444-444444444444';
const CREATED = '22222222-2222-2222-2222-222222222222';
const TEMPLATE = { id: 'custom-agents', title: 'Custom Agents.', kind: 'builtin', tags: [], author: 'OpenMotion', hasHtmlProject: true };
// The API answers this while a freshly started pod is still loading the template catalog.
const CATALOG_WARMING_UP = { code: 'SERVICE_UNAVAILABLE', error: 'Motion template catalog is not ready yet. Retry shortly.' };

type Call = { method: string; path: string; body: Record<string, unknown> };

let host: HTMLDivElement;
let root: Root;
let assign: ReturnType<typeof vi.spyOn>;

beforeAll(() => preloadAllWorkspacePages());

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  resetAccountSummaryCacheForTest();
  setCachedCloudDisklessMode(true);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  assign = vi.spyOn(location, 'assign').mockImplementation(() => {});
  // Assert that the Home entry never opens an OIDC popup.
  vi.spyOn(window, 'open').mockReturnValue(null);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  resetTrackingV2ForTests();
  tracked.length = 0;
  assign.mockRestore();
  vi.mocked(window.open).mockRestore();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  setCachedCloudDisklessMode(null);
  setCloudFeatureOverridesForTest(null);
  history.replaceState(null, '', '/');
  vi.useRealTimers();
});

async function settle(until: () => boolean = () => false, timeoutMs = 400) {
  const deadline = performance.now() + timeoutMs;
  do {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  } while (!until() && performance.now() < deadline);
}

async function mountApp() {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<I18nProvider initialLocale="en"><MotionApp /></I18nProvider>));
  await settle();
}

function stubGuestApi() {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('/motion-api/tracking')) return captureTracking(init);
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('/template-catalog')) return Response.json({ items: [TEMPLATE], total: 1, next: null, catalogVersion: 'test' });
    return Response.json({ code: 'UNAUTHORIZED', errorCode: 'auth_required', sessionExpired: false, error: 'Authentication required' }, { status: 401 });
  }));
}

/** Signed-in API for an existing account that owns only the sample project; the first `failures` creation calls answer 503. */
function stubSignedInApi({ failures = 1 } = {}) {
  const calls: Call[] = [];
  const catalog = {
    activeId: SAMPLE,
    projects: [{ id: SAMPLE, title: 'OpenMotion Sample Video' }],
    sessions: [{ id: SAMPLE_SESSION, artifacts: [{ id: SAMPLE, kind: 'motion-project', projectId: SAMPLE, title: 'Sample' }], activeArtifactId: SAMPLE }],
  };
  const sessionsById = new Map<string, { id: string; artifacts: Array<{ id: string; kind: string; projectId: string; title: string }> }>();
  const projectsByRequest = new Map<string, string>();
  let remainingFailures = failures;
  const createProject = (requestId: string, title: string) => {
    const existing = projectsByRequest.get(requestId);
    if (existing) return existing;
    const id = projectsByRequest.size === 0 ? CREATED : crypto.randomUUID();
    projectsByRequest.set(requestId, id);
    catalog.projects.push({ id, title });
    return id;
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? 'GET').toUpperCase();
    const parsed = new URL(url, location.origin);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ method, path: parsed.pathname, body });
    if (url.includes('/template-catalog')) return Response.json({ items: [TEMPLATE], total: 1, next: null, catalogVersion: 'test' });
    if (parsed.pathname === '/motion-api/account/summary') {
      return Response.json({ state: 'signed-in', authMode: 'oidc', appUserId: 'user-1', user: { id: 'user-1', email: 'qa@example.com' }, activeWorkspace: { id: 'ws-1' }, plan: 'free' });
    }
    const creating = method === 'POST' && (parsed.pathname === '/motion-api/sessions' || parsed.pathname === '/motion-api/projects');
    if (creating && remainingFailures > 0) {
      remainingFailures -= 1;
      return Response.json(CATALOG_WARMING_UP, { status: 503 });
    }
    if (method === 'POST' && parsed.pathname === '/motion-api/sessions') {
      const id = String(body.id);
      const session = sessionsById.get(id) ?? { id, artifacts: [] };
      sessionsById.set(id, session);
      return Response.json({ sessionId: id, session }, { status: 201 });
    }
    const artifacts = /^\/motion-api\/sessions\/([^/]+)\/artifacts$/.exec(parsed.pathname);
    if (method === 'POST' && artifacts) {
      const projectId = createProject(String(body.requestId), TEMPLATE.title);
      sessionsById.get(artifacts[1]!)?.artifacts.push({ id: projectId, kind: 'motion-project', projectId, title: TEMPLATE.title });
      return Response.json({ sessionId: artifacts[1], projectId, projectTitle: TEMPLATE.title, revision: 'r2' }, { status: 201 });
    }
    if (method === 'POST' && parsed.pathname === '/motion-api/projects') {
      const projectId = createProject(String(body.requestId), 'Untitled');
      return Response.json({ projectId, projectTitle: 'Untitled', revision: 'r2' }, { status: 201 });
    }
    if (parsed.pathname === '/motion-api/projects') return Response.json(catalog);
    if (parsed.pathname === '/motion-api/project/status') {
      return Response.json({ projectId: parsed.searchParams.get('projectId') ?? SAMPLE, projectTitle: 'Sample', revision: 'r1', exportJob: null });
    }
    const session = /^\/motion-api\/sessions\/([^/]+)$/.exec(parsed.pathname);
    if (session) return Response.json(sessionsById.get(session[1]!) ?? { id: session[1], artifacts: [] });
    if (parsed.pathname.endsWith('/open')) {
      const projectId = parsed.searchParams.get('projectId') ?? CREATED;
      return Response.json({ projectId, revision: 'r2' });
    }
    return Response.json({});
  }));
  return { calls, catalog, createdProjects: () => [...projectsByRequest.values()] };
}

function stubGameApi(failFirstChat = false) {
  stubSignedInApi();
  const fallback = globalThis.fetch;
  const writes: Call[] = [];
  const agent = { id: 'pilot', label: 'Pilot', installed: true, auth: 'signed-in', models: [{ id: 'cloud-model', label: 'Cloud model', default: true }] };
  const chat = { id: SAMPLE_SESSION, title: 'Sky race', intent: 'game', state: 'idle', runtimeId: PILOT_RUNTIME_ID, engine: 'pilot', model: 'cloud-model', permissionMode: 'auto', messages: [], approvals: [], artifacts: [] };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), location.origin).pathname;
    const method = init?.method ?? 'GET';
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (path === '/motion-api/tracking') return captureTracking(init);
    if (path.endsWith('/settings/agents')) return Response.json({ agents: [agent] });
    if (path.endsWith('/agent-runtimes')) return Response.json({
      deploymentMode: 'cloud', defaultRuntimeId: PILOT_RUNTIME_ID, localDirectAvailable: false,
      runtimes: [{ id: PILOT_RUNTIME_ID, kind: 'remote-service', name: 'Cloud', status: 'online', agents: [agent], runnableAgentIds: ['pilot'] }],
    });
    if (path.endsWith('/games') && method === 'POST') {
      writes.push({ path, method, body });
      return Response.json({ game: { id: CREATED, shelfProjectId: 'shelf-race', source: 'mine', status: 'draft', genre: 'casual', orientation: 'landscape', title: chat.title, description: body.prompt, controls: 'Arrows' }, agentInstruction: 'Build the bound game.' });
    }
    if (path === `${SUPER_AGENT_API}/chats` || path === `${SUPER_AGENT_API}/chats/${chat.id}/turn`) {
      if (method === 'POST') {
        writes.push({ path, method, body });
        if (failFirstChat && writes.length === 1) return Response.json({ error: 'Pilot unavailable' }, { status: 503 });
        return Response.json({ conversation: chat });
      }
      return Response.json({ conversations: [] });
    }
    if (path === `${SUPER_AGENT_API}/chats/${chat.id}`) return Response.json({ conversation: chat });
    if (path.endsWith('/games')) return Response.json({ games: [], counts: {}, total: 0, nextOffset: null });
    return fallback(input, init);
  }));
  return writes;
}

function enableTestTracking() {
  const testRunId = crypto.randomUUID();
  configureTrackingV2(buildBrowserTrackingRuntimeConfig({
    posthogEnabled: true, allowlistEnabled: true, protocol: 'v2', env: 'test', surface: 'cloud_web',
    appVersion: '2.0.0', appCommit: '1234567', testRunId,
  }));
  return testRunId;
}

it.each(['signed in', 'guest sign-in', 'cancelled sign-in', 'edited draft', 'retry', 'DNT'])('sends a hosted Home brief to Pilot as general Super Agent without forcing game mode after %s', async entry => {
  vi.stubGlobal('__OM_SOURCE_PRODUCT__', 'opengame');
  setCloudFeatureOverridesForTest({ gameStudio: true });
  if (entry === 'DNT') {
    const original = Object.getOwnPropertyDescriptor(navigator, 'doNotTrack');
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    onTestFinished(() => {
      if (original) Object.defineProperty(navigator, 'doNotTrack', original);
      else Reflect.deleteProperty(navigator, 'doNotTrack');
    });
  }
  const testRunId = enableTestTracking();
  if (entry === 'signed in') {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-12-09T12:00:00+08:00'));
  }
  const guest = entry === 'guest sign-in' || entry === 'cancelled sign-in' || entry === 'edited draft';
  setCloudAuthHint(guest ? 'guest' : 'authenticated');
  let writes: Call[] = [];
  if (guest) stubGuestApi();
  else writes = stubGameApi(entry === 'retry');
  history.replaceState(null, '', '/explore');
  await mountApp();
  const findHomePromptInput = () =>
    host.querySelector<HTMLTextAreaElement | HTMLInputElement>(
      'textarea[aria-label="Create anything"], [data-arcade-hero="yearend-purple"] input[type="text"]',
    )!;
  let prompt = 'Race gliders through a canyon.';
  const typePrompt = (input: ReturnType<typeof findHomePromptInput>) => act(async () => {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, prompt);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const input = findHomePromptInput();
  const enteredPrompt = prompt;
  prompt = '   ';
  await typePrompt(input);
  await flushTrackingV2();
  expect(draftEdits()).toHaveLength(0);
  prompt = 'Race';
  await typePrompt(input);
  prompt = enteredPrompt;
  await typePrompt(input);
  const send = () => host.querySelector<HTMLButtonElement>(
    '.om-home-agent button[aria-label="Send"], [data-arcade-hero="yearend-purple"] form button[type="submit"]',
  )!;
  let expectedKey: string | undefined;
  if (guest) {
    const returnTo = await signInFrom(send);
    expect(returnTo).toBe('/explore');
    expect(input.value).toBe(prompt);
    const pending = readAuthPendingDraft();
    expect(pending).toMatchObject({ action: 'create_brief', instruction: prompt });
    expect(pending?.autoResume).toBeUndefined();
    expect(window.open).not.toHaveBeenCalled();
    expectedKey = pending!.idempotencyKey;
    await flushTrackingV2();
    expect(submissions()).toMatchObject([{
      trace_id: expectedKey,
      properties: {
        page: 'explore', area: 'composer', element: 'try_prompt', hook_id: 'onboarding_signin',
        entry_id: expect.any(String), option_value: expect.stringMatching(/^(home|hero)_brief_guest$/),
      },
    }]);
    const guestEntry = submissions()[0].properties.entry_id;
    expect(guestEntry).not.toEqual(expectedKey);
    const loginParams = new URL(String(assign.mock.calls[0][0]), location.origin).searchParams;
    expect(loginParams.get('entry_id')).toBe(guestEntry);
    expect(loginParams.get('hook_id')).toBe('onboarding_signin');
    expect(loginParams.get('test_run_id')).toBe(testRunId);
    expect(tracked.some(event => event.properties.element === 'sign_in' && event.properties.entry_id === guestEntry)).toBe(true);
    expect(vi.mocked(fetch).mock.calls.filter(([url, init]) => init?.method === 'POST' && /\/(games|chats|turn)$/.test(String(url)))).toEqual([]);
    act(() => root.unmount());
    host.remove();
    history.replaceState(null, '', entry === 'cancelled sign-in' ? `${returnTo}?auth_cancelled=1` : returnTo);
    resetAccountSummaryCacheForTest();
    setCloudAuthHint('authenticated');
    writes = stubGameApi();
    await mountApp();
    expect(writes).toEqual([]);
    expect(location.pathname).toBe('/explore');
    expect(readAuthPendingDraft()).toMatchObject({ instruction: prompt, idempotencyKey: expectedKey });
    expect(readAuthPendingDraft()?.autoResume).toBeUndefined();
    expect(findHomePromptInput()?.value).toBe(prompt);
    await flushTrackingV2();
    expect(submissions()).toHaveLength(1);
    expect(draftEdits().map(event => event.properties)).toEqual([{ draft_id: expectedKey, input_kind: 'text' }]);
    expect(host.querySelector('[data-kind="pending_draft"]')).toBeNull();
    if (entry === 'edited draft') {
      prompt = 'Instead create a sunset poster.';
      await typePrompt(findHomePromptInput());
      expectedKey = undefined;
    }
  }
  await act(async () => send().click());
  if (entry === 'retry') {
    const composerSend = () => host.querySelector<HTMLButtonElement>('.om-sa-send-btn');
    await settle(() => writes.length === 1 && composerSend()?.disabled === false);
    expect(host.querySelector('.om-sa-composer-editor')?.textContent).toBe(prompt);
    expect(host.querySelector('.om-sa-stream')?.getAttribute('data-mode')).toBeNull();
    expect(writes.map(write => write.path)).toEqual([`${SUPER_AGENT_API}/chats`]);
    expectedKey = String(writes[0].body.requestId);
    await act(async () => composerSend()!.click());
    await settle(() => writes.length === 3);
    writes = writes.slice(1);
  }
  await settle(() => writes.length >= 2, 3_000);
  // Hosted Explore sends a neutral Super Agent turn without hard-binding game mode or 9:16 options.
  expect(writes.map(write => write.path)).toEqual([`${SUPER_AGENT_API}/chats`, `${SUPER_AGENT_API}/chats/${SAMPLE_SESSION}/turn`]);
  expectedKey ??= String(writes[0].body.requestId);
  expect(writes[0].body).toMatchObject({ runtimeId: PILOT_RUNTIME_ID, requestId: expectedKey });
  expect(writes[0].body.intent).toBeUndefined();
  expect(writes[1].body).toMatchObject({ text: prompt, runtimeId: PILOT_RUNTIME_ID, requestId: expectedKey });
  expect(writes[1].body.mode).toBeUndefined();
  expect(writes[1].body.attachments ?? []).toEqual([]);
  expect(writes[1].body.contextTags).toBeUndefined();
  await flushTrackingV2();
  if (entry === 'DNT') {
    expect(tracked).toHaveLength(0);
  } else {
    const clicks = submissions();
    const edits = draftEdits();
    expect(edits).toHaveLength(entry === 'edited draft' ? 2 : 1);
    expect(edits.map(event => event.properties)).toEqual(
      clicks.slice(0, edits.length).map(event => ({ draft_id: event.trace_id, input_kind: 'text' })),
    );
    expect(edits.every(event => event.test_run_id === testRunId && !event.trace_id)).toBe(true);
    expect(JSON.stringify(edits)).not.toContain(prompt);
    expect(clicks).toHaveLength(guest || entry === 'retry' ? 2 : 1);
    expect(clicks.every(click => click.test_run_id === testRunId)).toBe(true);
    expect(clicks.at(-1)?.trace_id).toBe(writes[1].body.requestId);
    if (entry === 'edited draft') expect(clicks[0].trace_id).not.toBe(writes[1].body.requestId);
    else expect(clicks[0].trace_id).toBe(writes[1].body.requestId);
    if (entry === 'signed in') expect(clicks[0].properties.option_value).toBe('home_brief');
    expect(clicks[guest ? 1 : 0].properties).toMatchObject({
      page: 'explore', area: 'composer', element: 'try_prompt', option_value: expect.stringMatching(/^(home|hero)_brief$/),
    });
    if (entry === 'retry') expect(clicks[1].properties.option_value).toBe('immediate');
    expect(JSON.stringify(clicks)).not.toContain(prompt);
  }
  expect(readAuthPendingDraft()).toBeNull();
});

it('restores a legacy Home auto-resume draft without sending or navigating', async () => {
  vi.stubGlobal('__OM_SOURCE_PRODUCT__', 'opengame');
  setCloudFeatureOverridesForTest({ gameStudio: true });
  setCloudAuthHint('authenticated');
  history.replaceState(null, '', '/explore');
  const prompt = 'Race gliders through a canyon.';
  sessionStorage.setItem(AUTH_PENDING_DRAFT_KEY, JSON.stringify({
    action: 'create_game', instruction: prompt, returnTo: '/explore',
    autoResume: true, savedAt: Date.now(), idempotencyKey: 'legacy-brief',
  }));
  const writes = stubGameApi();
  await mountApp();
  await settle();
  expect(location.pathname).toBe('/explore');
  expect(host.querySelector<HTMLTextAreaElement | HTMLInputElement>(
    '.om-home-agent-input, [data-arcade-hero="yearend-purple"] input[type="text"]',
  )?.value).toBe(prompt);
  expect(readAuthPendingDraft()?.autoResume).toBeUndefined();
  expect(writes).toEqual([]);
});

it('rotates cross-modality examples on hosted Home and opens the selected example as an editable draft', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(Date.parse('2026-12-09T12:00:00+08:00'));
  vi.stubGlobal('__OM_SOURCE_PRODUCT__', 'opengame');
  setCloudFeatureOverridesForTest({ gameStudio: true });
  setCloudAuthHint('authenticated');
  const writes = stubGameApi();
  history.replaceState(null, '', '/explore');
  await mountApp();
  const input = host.querySelector<HTMLTextAreaElement>('.om-home-agent-input')!;
  enableTestTracking();
  const first = input.placeholder;
  expect(first).toBe('Make a Mario-style 2D platformer');
  await act(async () => { vi.advanceTimersByTime(2800); });
  const second = input.placeholder;
  expect(second).toBe('A 15-second launch video for my product');
  await act(async () => host.querySelector<HTMLButtonElement>('.om-home-agent button')!.click());
  await settle(() => Boolean(host.querySelector('.om-sa-stream[data-mode="motion"] .om-sa-composer-editor')?.textContent));
  expect(host.querySelector('.om-sa-composer-editor')?.textContent).toBe(second);
  await flushTrackingV2();
  expect(draftEdits()).toHaveLength(0);
  expect(submissions()).toMatchObject([{ properties: { element: 'try_prompt', option_value: 'motion' } }]);
  expect(submissions()[0].trace_id).toBeUndefined();
  expect(writes).toEqual([]);
});

/** Clicks the guest entry, confirms the login prompt and returns the `returnTo` the server would redirect back to. */
async function signInFrom(click: () => HTMLButtonElement | undefined) {
  const entry = click();
  expect(entry).toBeDefined();
  expect(entry!.disabled).toBe(false);
  await act(async () => entry!.click());
  await settle();
  const signIn = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Sign in now'));
  expect(signIn).toBeDefined();
  await act(async () => signIn!.click());
  expect(assign).toHaveBeenCalledTimes(1);
  const loginUrl = new URL(String(assign.mock.calls[0]![0]), location.origin);
  expect(loginUrl.pathname).toBe('/auth/login');
  expect(loginUrl.searchParams.has('popup')).toBe(false);
  return loginUrl.searchParams.get('returnTo')!;
}

/** Simulates the full-page OIDC round trip: the document unloads, then reloads at `returnTo` signed in. */
async function returnFromLogin(returnTo: string) {
  act(() => root.unmount());
  host.remove();
  // A fresh document has no in-memory guest hint or account summary. Keep only
  // the persisted intent to model the full-page login round trip.
  resetAccountSummaryCacheForTest();
  history.replaceState(null, '', returnTo);
  const api = stubSignedInApi();
  await mountApp();
  return api;
}

it('creates exactly one template project after a guest signs in from Open and edit, retrying a transient 503', async () => {
  history.replaceState(null, '', '/explore?template=custom-agents');
  stubGuestApi();
  await mountApp();

  const returnTo = await signInFrom(() =>
    [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Open and edit')));
  expect(returnTo).toBe('/explore?template=custom-agents');
  const intent = readAuthPendingDraft();
  expect(intent).toMatchObject({ action: 'use_template', templateId: 'custom-agents', autoResume: true });

  const api = await returnFromLogin(returnTo);
  await settle(() => api.createdProjects().length > 0 && location.pathname.startsWith('/editor/'), 3_000);

  const sessionPosts = api.calls.filter(call => call.method === 'POST' && call.path === '/motion-api/sessions');
  expect(sessionPosts.length).toBe(2);
  expect(sessionPosts.every(call => call.body.id === intent!.idempotencyKey && call.body.templateId === 'custom-agents')).toBe(true);
  const artifactPosts = api.calls.filter(call => call.method === 'POST' && call.path.endsWith('/artifacts'));
  expect(artifactPosts.map(call => call.body.requestId)).toEqual([intent!.idempotencyKey]);
  expect(api.createdProjects()).toEqual([CREATED]);
  expect(api.catalog.projects.map(project => project.id)).toEqual([SAMPLE, CREATED]);
  expect(readAuthPendingDraft()).toBeNull();
  expect(location.pathname).toBe(`/editor/${CREATED}`);
});

it('creates exactly one blank project after a guest signs in from New project, retrying a transient 503', async () => {
  history.replaceState(null, '', '/motion');
  stubGuestApi();
  await mountApp();

  const returnTo = await signInFrom(() =>
    host.querySelector<HTMLButtonElement>('.om-studio-new-project-button') ?? undefined);
  expect(returnTo).toBe('/motion');
  const intent = readAuthPendingDraft();
  expect(intent).toMatchObject({ action: 'create_project', autoResume: true });

  const api = await returnFromLogin(returnTo);
  await settle(() => api.createdProjects().length > 0 && location.pathname.startsWith('/editor/'), 3_000);

  const projectPosts = api.calls.filter(call => call.method === 'POST' && call.path === '/motion-api/projects');
  expect(projectPosts.length).toBe(2);
  expect(projectPosts.every(call => call.body.requestId === intent!.idempotencyKey)).toBe(true);
  expect(api.createdProjects()).toEqual([CREATED]);
  expect(api.catalog.projects.map(project => project.id)).toEqual([SAMPLE, CREATED]);
  expect(readAuthPendingDraft()).toBeNull();
  expect(location.pathname).toBe(`/editor/${CREATED}`);
});

it.each(['create_project', 'use_template'] as const)('does not automatically replay a %s intent after sign-in on another route', async action => {
  const intent = saveAuthPendingDraft({
    action,
    templateId: action === 'use_template' ? 'custom-agents' : undefined,
    returnTo: action === 'use_template' ? '/explore?template=custom-agents' : '/motion',
    autoResume: true,
  });
  history.replaceState(null, '', '/explore');
  const api = stubSignedInApi({ failures: 0 });
  await mountApp();
  await settle(() => false, 400);
  expect(api.calls.filter(call => call.method === 'POST' && /\/motion-api\/(sessions|projects)/.test(call.path))).toEqual([]);
  expect(api.createdProjects()).toEqual([]);
  expect(location.pathname + location.search).toBe('/explore');
  expect(readAuthPendingDraft()).toMatchObject({ idempotencyKey: intent.idempotencyKey, returnTo: intent.returnTo });
  expect(readAuthPendingDraft()?.autoResume).toBeUndefined();
  expect(host.querySelector('[data-kind="pending_draft"]')).toBeNull();
});

/** Lets the initial automatic resume and its three timed retries run and fail. */
async function exhaustAutomaticRetries() {
  for (const delay of [1_000, 3_000, 6_000]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    await settle();
  }
}

function sessionPosts(calls: Call[]) {
  return calls.filter(call => call.method === 'POST' && call.path === '/motion-api/sessions');
}

it('cancels scheduled automatic retries when the user leaves the saved route', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  history.replaceState(null, '', '/explore?template=custom-agents');
  const intent = saveAuthPendingDraft({ action: 'use_template', templateId: 'custom-agents', returnTo: '/explore?template=custom-agents', autoResume: true });
  const api = stubSignedInApi({ failures: 4 });
  await mountApp();
  expect(sessionPosts(api.calls)).toHaveLength(1);
  await act(async () => { await navigateWorkspaceHistory('/motion'); });
  await settle();
  await exhaustAutomaticRetries();
  expect(sessionPosts(api.calls)).toHaveLength(1);
  expect(readAuthPendingDraft()).toMatchObject({ idempotencyKey: intent.idempotencyKey, returnTo: intent.returnTo });
  expect(readAuthPendingDraft()?.autoResume).toBeUndefined();
  expect(host.querySelector('[data-kind="pending_draft"]')).toBeNull();
  expect(location.pathname).toBe('/motion');
});

it('closes the template detail and offers a usable Continue prompt once automatic retries are exhausted', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  history.replaceState(null, '', '/explore?template=custom-agents');
  const intent = saveAuthPendingDraft({ action: 'use_template', templateId: 'custom-agents', returnTo: '/explore?template=custom-agents', autoResume: true });
  const api = stubSignedInApi({ failures: 4 });
  await mountApp();
  expect(document.querySelector('dialog[aria-label="Template preview"][open]')).not.toBeNull();

  await exhaustAutomaticRetries();
  expect(sessionPosts(api.calls)).toHaveLength(4);
  expect(readAuthPendingDraft()).toMatchObject({ idempotencyKey: intent.idempotencyKey, templateId: 'custom-agents' });
  expect(readAuthPendingDraft()?.autoResume).toBeUndefined();
  // The modal detail would make the prompt behind it inert, so it closes before the prompt appears.
  expect(document.querySelector('dialog[aria-label="Template preview"][open]')).toBeNull();
  expect(new URLSearchParams(location.search).has('template')).toBe(false);

  const resume = [...host.querySelectorAll<HTMLButtonElement>('[data-kind="pending_draft"] button')]
    .find(button => button.textContent?.includes('Continue'));
  expect(resume).toBeDefined();
  await act(async () => resume!.click());
  await settle(() => api.createdProjects().length > 0 && location.pathname.startsWith('/editor/'), 2_000);

  expect(sessionPosts(api.calls).map(call => call.body.id)).toEqual(Array(5).fill(intent.idempotencyKey));
  expect(api.createdProjects()).toEqual([CREATED]);
  expect(readAuthPendingDraft()).toBeNull();
  expect(location.pathname).toBe(`/editor/${CREATED}`);
});

it('resumes again when a later sign-in in the same page re-saves the same intent after the retry chain ended', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  history.replaceState(null, '', '/explore?template=custom-agents');
  const intent = saveAuthPendingDraft({ action: 'use_template', templateId: 'custom-agents', returnTo: '/explore?template=custom-agents', autoResume: true });
  const api = stubSignedInApi({ failures: 4 });
  await mountApp();
  await exhaustAutomaticRetries();
  expect(readAuthPendingDraft()?.autoResume).toBeUndefined();

  // Desktop and bridge sign-in keep the SPA mounted, re-save the intent and announce the account change.
  const again = saveAuthPendingDraft({ action: 'use_template', templateId: 'custom-agents', autoResume: true });
  expect(again.idempotencyKey).toBe(intent.idempotencyKey);
  await act(async () => { window.dispatchEvent(new Event('motion:account-changed')); });
  await settle(() => api.createdProjects().length > 0 && location.pathname.startsWith('/editor/'), 2_000);

  expect(sessionPosts(api.calls).map(call => call.body.id)).toEqual(Array(5).fill(intent.idempotencyKey));
  expect(api.createdProjects()).toEqual([CREATED]);
  expect(readAuthPendingDraft()).toBeNull();
});

it('treats dismissing the guest sign-in prompt as cancel, so a later sign-in creates nothing', async () => {
  history.replaceState(null, '', '/explore?template=custom-agents');
  stubGuestApi();
  await mountApp();

  const entry = [...host.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('Open and edit'));
  await act(async () => entry!.click());
  await settle();
  expect(readAuthPendingDraft()).toMatchObject({ action: 'use_template', autoResume: true });
  const close = document.querySelector<HTMLButtonElement>('.om-epm-close');
  expect(close).not.toBeNull();
  await act(async () => close!.click());
  await settle();
  expect(assign).not.toHaveBeenCalled();
  expect(readAuthPendingDraft()).toBeNull();

  // Later the user signs in from the top bar and lands on the same page.
  const api = await returnFromLogin('/explore?template=custom-agents');
  await settle(() => false, 600);
  expect(api.calls.filter(call => call.method === 'POST' && /\/motion-api\/(sessions|projects)/.test(call.path))).toEqual([]);
  expect(api.createdProjects()).toEqual([]);
  expect(location.pathname + location.search).toBe('/explore?template=custom-agents');
});

it('retains an empty NB3 hub intent across sign-in before a prompt has been entered', async () => {
  const { savePersistedStudioDraft, readPersistedStudioDrafts, clearPersistedStudioDraft } = await import('./authRecoveryStore');
  const key = 'test/nb3-empty';
  try {
    savePersistedStudioDraft(key, { modality: 'image', prompt: '', references: [], preferredModel: 'hub:nano-banana-3' });
    expect(readPersistedStudioDrafts()[key]).toMatchObject({ preferredModel: 'hub:nano-banana-3', prompt: '' });
  } finally {
    clearPersistedStudioDraft(key);
  }
});
