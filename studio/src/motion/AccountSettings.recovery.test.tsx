// @vitest-environment happy-dom
import { act } from 'react';
import { I18nProvider } from '../i18n/I18n';
import { ApplicationAccountMenu } from './ApplicationChrome';
import { createRoot, type Root } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { notifyWorkspaceRevoked } from '../utils/trackingContextFetch';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { expireTeamSummaryOnReturn, readHostedAccountSummary, resetAccountSummaryCacheForTest, useAccountSummary } from './AccountSettings';
import { clearAuthPendingDraft, readAuthPendingDraft, saveAuthPendingDraft } from './authRecoveryStore';
import { setPrivateSwrIdentity } from './swrCache';
import { rememberVerifiedTeam } from './workspaceSwitchExit';

const hooks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: hooks.request }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;

it.each(['denial', 'return', 'AMR return'])('recovers a removed team on %s before notifying consumers and preserves pending input', async trigger => {
  hooks.request.mockReset();
  setCachedCloudDisklessMode(true);
  resetAccountSummaryCacheForTest();
  setPrivateSwrIdentity(null);
  const originalUrl = location.href;
  const team = { id: 'team', workspaceType: 'team' };
  const personal = { id: 'personal', workspaceType: 'personal' };
  const account = { authenticated: true, user: { id: 'member' }, activeWorkspace: team, workspaces: [team, personal] };
  hooks.request.mockResolvedValue(account);
  const models: Array<ReturnType<typeof useAccountSummary>> = [];
  const Consumer = ({ index }: { index: number }) => {
    models[index] = useAccountSummary();
    return null;
  };
  root = createRoot(document.createElement('div'));
  const changed: string[] = [];
  const dispatch = window.dispatchEvent.bind(window);
  const spy = vi.spyOn(window, 'dispatchEvent').mockImplementation(event => {
    if (event.type === 'motion:account-changed') changed.push(location.pathname);
    return dispatch(event);
  });
  try {
    await act(async () => root!.render(<><Consumer index={0} /><Consumer index={1} /></>));
    history.replaceState(null, '', '/agent/old-team-chat');
    changed.length = 0; // Ignore initial sign-in hydration.
    saveAuthPendingDraft({ action: 'save_edit', instruction: 'unfinished', autoResume: true });
    expect(readAuthPendingDraft()?.autoResume).toBe(true);
    let resolveOld!: (value: typeof account) => void;
    hooks.request.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }));
    let oldRead!: Promise<unknown>;
    await act(async () => { oldRead = models[0].refresh(true); });
    hooks.request.mockResolvedValue({ ...account, activeWorkspace: personal, workspaces: [personal] });
    if (trigger === 'denial') {
      await act(async () => {
        notifyWorkspaceRevoked();
        notifyWorkspaceRevoked();
      });
      await act(async () => { resolveOld(account); await oldRead; });
    } else if (trigger === 'AMR return') {
      // The first return event supersedes the old read. The next focus event joins it.
      await act(async () => {
        const forced = models[0].refresh(true, false);
        expireTeamSummaryOnReturn();
        await Promise.all([forced, models[1].refresh(true, true)]);
      });
      await act(async () => { resolveOld(account); await oldRead; });
    } else {
      await act(async () => { resolveOld(account); await oldRead; });
      await act(async () => {
        expireTeamSummaryOnReturn();
        const focus = models[0].refresh(true, true);
        expireTeamSummaryOnReturn();
        await Promise.all([focus, models[1].refresh(true, true)]);
      });
    }
    expect(hooks.request.mock.calls.map(([route]) => route)).toEqual([
      'account/summary', 'account/summary?refresh=true',
      trigger === 'denial' ? 'account/summary' : 'account/summary?refresh=true',
    ]);
    expect(changed).toEqual(['/agent']);
    for (const model of models) expect(model.account).toMatchObject({ state: 'signed-in', activeWorkspace: personal, workspaces: [personal] });
    expect(readAuthPendingDraft()?.instruction).toBe('unfinished');
    expect(readAuthPendingDraft()?.autoResume).toBeFalsy();
  } finally {
    spy.mockRestore();
    history.replaceState(null, '', originalUrl);
    clearAuthPendingDraft();
    act(() => root!.unmount());
    root = undefined;
    resetAccountSummaryCacheForTest();
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
  }
});

const personalWorkspace = { id: 'personal', workspaceType: 'personal', role: 'owner', name: 'My workspace' };
const oldTeam = { id: 'old', workspaceType: 'team', role: 'editor', name: 'Former team' };
const personalOnly = { authenticated: true, user: { id: 'member' }, activeWorkspace: personalWorkspace, workspaces: [personalWorkspace] };
const removalNotice = 'You no longer have access to this team. We switched you to your personal workspace.';

async function withAccountMenu(run: (render: () => Promise<void>) => Promise<void>, trackFocus = false) {
  const container = document.createElement('div');
  document.body.append(container);
  const originalUrl = location.href;
  hooks.request.mockReset();
  setCachedCloudDisklessMode(true);
  resetAccountSummaryCacheForTest();
  setPrivateSwrIdentity(null);
  const menuRoot = createRoot(container);
  try {
    await run(async () => {
      await act(async () => menuRoot.render(
        <I18nProvider initialLocale="en"><ApplicationAccountMenu settings={null} openSettings={() => {}} trackingPage={trackFocus ? 'explore' : undefined} /></I18nProvider>,
      ));
    });
  } finally {
    act(() => menuRoot.unmount());
    container.remove();
    history.replaceState(null, '', originalUrl);
    clearAuthPendingDraft();
    resetAccountSummaryCacheForTest();
    setPrivateSwrIdentity(null);
    setCachedCloudDisklessMode(null);
    vi.restoreAllMocks();
  }
}

it.each([403, 404])('drops a stale team after a %s switch from a freshly cached personal workspace', async status => {
  await withAccountMenu(async render => {
    const fresh = { ...personalOnly, workspaces: [personalWorkspace, oldTeam] };
    hooks.request.mockResolvedValue(fresh);
    const click = async (node: Element | null) => {
      expect(node).toBeTruthy();
      await act(async () => (node as HTMLElement).click());
    };
    await render();
    await act(async () => { await readHostedAccountSummary(true, true); });
    expect((await readHostedAccountSummary(true, true)).workspaces).toHaveLength(2);
    let finishOld!: (value: typeof fresh) => void;
    let old: ReturnType<typeof readHostedAccountSummary> | undefined;
    if (status === 404) {
      hooks.request.mockReturnValueOnce(new Promise(resolve => { finishOld = resolve; }));
      old = readHostedAccountSummary(true, false);
    }
    const reads = hooks.request.mock.calls.length;
    hooks.request.mockResolvedValue(personalOnly);
    const fetcher = vi.spyOn(window, 'fetch').mockResolvedValue(new Response(null, { status }));
    await click(document.querySelector('[aria-label="Account menu"]'));
    await click([...document.querySelectorAll('[role="menuitem"]')].find(el => el.textContent?.includes('Workspace')) ?? null);
    await click([...document.querySelectorAll('[role="menuitemradio"]')].find(el => el.textContent?.includes(oldTeam.name)) ?? null);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(hooks.request.mock.calls.slice(reads).map(([path]) => path)).toEqual(['account/summary?refresh=true']);
    if (old) {
      finishOld(fresh);
      await old;
    }
    expect((await readHostedAccountSummary(true, true)).workspaces).toEqual([personalWorkspace]);
    expect(document.body.textContent).not.toContain(removalNotice);
  });
});

it.each(['server', 'tab'])('exits a stale route without auto-resuming on first personal hydration via %s', async source => {
  await withAccountMenu(async render => {
    history.replaceState(null, '', '/agent/removed-team-chat');
    saveAuthPendingDraft({ action: 'save_edit', instruction: 'unsaved text', autoResume: true });
    setPrivateSwrIdentity({ userId: 'member', workspaceId: 'personal' });
    if (source === 'tab') rememberVerifiedTeam({
      state: 'signed-in', userId: 'member', activeWorkspace: { ...oldTeam, slug: 'old', role: 'editor', workspaceType: 'team' },
    });
    expect(readAuthPendingDraft()?.autoResume).toBe(true);
    hooks.request.mockResolvedValue({ ...personalOnly, recoveredFromTeam: source === 'server' });
    await render();
    expect(location.pathname).toBe('/agent');
    expect(document.body.textContent).toContain(removalNotice);
    expect(readAuthPendingDraft()?.instruction).toBe('unsaved text');
    expect(readAuthPendingDraft()?.autoResume).toBeFalsy();
  });
});

it.each(['different user', 'team still listed'])('ignores a tab hint for a %s on first hydration', async scenario => {
  await withAccountMenu(async render => {
    history.replaceState(null, '', '/agent/current');
    rememberVerifiedTeam({
      state: 'signed-in', userId: scenario === 'different user' ? 'other' : 'member',
      activeWorkspace: { ...oldTeam, slug: 'old', role: 'editor', workspaceType: 'team' },
    });
    hooks.request.mockResolvedValue(scenario === 'different user' ? personalOnly : {
      ...personalOnly, workspaces: [personalWorkspace, oldTeam],
    });
    await render();
    expect(location.pathname).toBe('/agent/current');
    expect(document.body.textContent).not.toContain(removalNotice);
  });
});

const otherTeam = { ...oldTeam, id: 'other', name: 'Other team' };

it.each([
  ['/editor/old-project', oldTeam, personalWorkspace, '/motion'],
  ['/agent/old-chat', oldTeam, otherTeam, '/agent'],
  ['/design/projects/old-project', personalWorkspace, otherTeam, '/design'],
  ['/assets', oldTeam, otherTeam, '/assets'],
] as const)('handles %s before notifying consumers of a workspace switch on focus', async (route, from, to, expected) => {
  await withAccountMenu(async render => {
    const summary = { ...personalOnly, workspaces: [personalWorkspace, oldTeam, otherTeam] };
    hooks.request.mockResolvedValue({ ...summary, activeWorkspace: from });
    history.replaceState(null, '', route);
    await render();
    expect(location.pathname).toBe(route);
    // A refresh without a switch must keep the current entity open.
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(location.pathname).toBe(route);
    const paths: string[] = [];
    const capture = () => { paths.push(location.pathname); };
    window.addEventListener('motion:account-changed', capture);
    try {
      hooks.request.mockResolvedValue({ ...summary, activeWorkspace: to });
      await act(async () => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      });
      expect(paths).toEqual([expected]);
      expect(location.pathname).toBe(expected);
      expect(document.body.textContent).not.toContain(removalNotice);
    } finally {
      window.removeEventListener('motion:account-changed', capture);
    }
  }, true);
});
