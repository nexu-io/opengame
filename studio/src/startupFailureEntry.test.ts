// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('./i18n/localePreference', () => ({ readLocale: () => 'en' }));
vi.mock('./router/initialExplore', () => ({ initialLandingPage: () => 'explore' }));
vi.mock('./router/pageImports', () => ({
  loadExplorePage: () => new Promise(() => {}),
  loadSuperAgentPage: vi.fn(),
}));

beforeEach(() => {
  vi.resetModules();
  document.body.innerHTML = '<div id="root"><div class="motion-loading" role="status"><span class="motion-loading-mark"></span><span class="motion-loading-label">Loading</span></div></div>';
  sessionStorage.clear();
  vi.doMock('./main', () => {
    const error = new Error('Required Studio module is unavailable');
    window.dispatchEvent(Object.assign(new Event('vite:preloadError', { cancelable: true }), { payload: error }));
    throw error;
  });
});

afterEach(() => {
  vi.doUnmock('./main');
  vi.restoreAllMocks();
  sessionStorage.clear();
  document.body.replaceChildren();
});

async function startAndCheck(check: (reload: ReturnType<typeof vi.spyOn>) => Promise<void>) {
  const listen = vi.spyOn(window, 'addEventListener');
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await import('./startStudio');
    await check(reload);
  } finally {
    for (const [type, listener] of listen.mock.calls) {
      if (type === 'vite:preloadError') window.removeEventListener(type, listener);
    }
  }
}

it('retains the startup shell during the first automatic reload, even while a speculative import is pending', async () => {
  await startAndCheck(async reload => {
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(document.querySelector('#root > .motion-loading')?.getAttribute('role')).toBe('status');
    expect(document.querySelector('#root > .motion-loading button')).toBeNull();
  });
});

it('replaces the initial loading shell when the required main import rejects after the automatic reload', async () => {
  sessionStorage.setItem('openmotion.chunk-reload', JSON.stringify({ href: window.location.href, at: Date.now() }));
  await startAndCheck(async reload => {
    await vi.waitFor(() => {
      expect(document.querySelector('#root > .motion-loading[role="alert"] button')?.textContent)
        .toBe('Failed to load · Click to reload');
    });
    expect(reload).not.toHaveBeenCalled();
  });
});
