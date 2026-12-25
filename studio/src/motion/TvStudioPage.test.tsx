// @vitest-environment happy-dom
import { createPublicBase, renderPublicBaseMeta, resetPublicBaseCache } from '../../../shared/public-base';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { TvStudioPage } from './TvStudioPage';
import { recordAuthReturnExpectation } from './authRecoveryStore';

const workspace = { id: 'first', effectiveWriteAccess: 'read_only' };
let mockAccount: Record<string, unknown> = { activeWorkspace: workspace };
const runtimes = [{
  status: 'online',
  agents: [{
    models: [
      { id: 'test/model', label: 'Model' },
      { id: 'anthropic/claude-opus-4.8', label: 'claude-opus-4.8', reasoning: ['low', 'medium', 'high'] },
    ],
  }],
}];
vi.mock('./useAgentRuntimes', () => ({ useAgentRuntimes: () => ({ data: { runtimes } }) }));
vi.mock('./AccountSettings', () => ({ useAccountSummary: () => ({ account: mockAccount }) }));
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ locale: 'en', t: (s: string) => s }) }));
vi.mock('./authRecoveryStore', () => ({ recordAuthReturnExpectation: vi.fn() }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('keeps frame controls host-owned on load, history traversal, workspace switch and auth return', async () => {
  const container = document.createElement('div');
  const set = HTMLIFrameElement.prototype.setAttribute;
  vi.spyOn(HTMLIFrameElement.prototype, 'setAttribute').mockImplementation(function (this: HTMLIFrameElement, key, value) {
    set.call(this, key === 'src' ? 'data-src' : key, value);
  });
  const send = vi.fn();
  vi.spyOn(HTMLIFrameElement.prototype, 'contentWindow', 'get').mockReturnValue({ postMessage: send } as unknown as Window);
  document.body.append(container);
  const root = createRoot(container);
  const change = vi.fn();
  const render = (subPath: string) => act(async () => {
    root.render(<TvStudioPage active subPath={subPath} onSubPathChange={change} />);
  });
  const featured = '/featured?template=%E4%B8%AD%26%3F';
  const remake = '/remake?session=s&run=r';
  const forged = '&workspaceId=other&effectiveWriteAccess=writable&embed=evil&pane=1&returnTo=https://example.test';
  try {
    await render(featured + forged);
    const frame = container.querySelector('iframe')!;
    const initial = new URL(frame.dataset.src!, window.location.origin);
    expect(initial.pathname).toBe('/opentv-app/featured');
    expect(initial.searchParams.get('template')).toBe('中&?');
    expect(initial.searchParams.get('workspaceId')).toBe('first');
    expect(initial.searchParams.get('embed')).toBe('studio');
    for (const key of ['effectiveWriteAccess', 'pane', 'returnTo']) expect(initial.searchParams.has(key)).toBe(false);
    const target = frame.contentWindow!;
    for (const path of [remake, featured, remake]) {
      await render(path);
      expect(frame.dataset.src).toBe(initial.pathname + initial.search);
      expect(send).toHaveBeenLastCalledWith({ type: 'opentv:navigate', path }, window.location.origin);
    }
    const report = (data: object, source = target, origin = window.location.origin) => {
      window.dispatchEvent(new MessageEvent('message', { source, origin, data }));
    };
    report({ type: 'opentv:host-ready' });
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({
      type: 'opentv:host-sync',
      agentModels: [
        { id: 'test/model', label: 'Model', provider: 'test' },
        { id: 'anthropic/claude-opus-4.8', label: 'claude-opus-4.8', provider: 'anthropic', reasoning: ['low', 'medium', 'high'] },
      ],
      defaultAgentModelId: 'test/model', workspaceId: 'first', effectiveWriteAccess: 'read_only',
    }), window.location.origin);
    const message = { type: 'opentv:route', path: featured + forged };
    report(message, window);
    report(message, target, 'https://example.test');
    expect(change).not.toHaveBeenCalled();
    report(message);
    expect(change).toHaveBeenCalledWith(featured);
    await render(featured);
    workspace.id = 'second';
    await render(featured);
    expect(change).toHaveBeenLastCalledWith(null);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      type: 'opentv:host-sync', workspaceId: 'second', effectiveWriteAccess: 'read_only',
    }), window.location.origin);
    expect(send).toHaveBeenLastCalledWith({ type: 'opentv:navigate', path: '/' }, window.location.origin);
    const base = createPublicBase({
      origin: window.location.origin, pagePrefix: '/studio', apiPrefix: '/studio/_api/site',
      authPrefix: '/studio/_api/game', assetPrefix: '/studio-assets/game/build',
    })!;
    document.head.insertAdjacentHTML('beforeend', renderPublicBaseMeta(base));
    resetPublicBaseCache();
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    report({ type: 'opentv:auth-required', returnPath: remake + forged });
    const login = new URL(String(assign.mock.calls[0][0]), window.location.origin);
    expect(login.pathname).toBe('/studio/_api/game/auth/login');
    expect(login.searchParams.get('returnTo')).toBe('/studios/tv' + remake);
    expect(recordAuthReturnExpectation).toHaveBeenCalledTimes(1);
    expect(recordAuthReturnExpectation).toHaveBeenCalledWith({
      returnTo: '/studios/tv' + remake, entryType: 'tv', hookId: 'session_expired_401',
    });
  } finally {
    mockAccount = { activeWorkspace: workspace };
    await act(async () => root.unmount());
    container.remove();
    document.head.querySelector('meta[name="od-public-base"]')?.remove();
    resetPublicBaseCache();
    vi.restoreAllMocks();
  }
});

it('renders a guest landing card without mounting the OpenTV iframe when signed out (OPEND-8957)', async () => {
  mockAccount = { state: 'signed-out' };
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  try {
    await act(async () => {
      root.render(<TvStudioPage active subPath="/featured" />);
    });
    expect(container.querySelector('iframe')).toBeNull();
    const guestMain = container.querySelector('main.om-tv-studio-guest');
    expect(guestMain).not.toBeNull();
    const signInBtn = guestMain!.querySelector('button')!;
    expect(signInBtn.textContent).toContain('Sign in with OpenDesign');
    await act(async () => signInBtn.click());
    expect(assign).toHaveBeenCalledTimes(1);
    const loginUrl = new URL(String(assign.mock.calls[0][0]), window.location.origin);
    expect(loginUrl.searchParams.get('returnTo')).toBe('/studios/tv/featured');
  } finally {
    mockAccount = { activeWorkspace: workspace };
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});
