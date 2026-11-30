// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SimpleMarkdown } from '../super-agent/SimpleMarkdown';
import { registerWorkspaceHistoryBridge } from './workspaceHistory';
import { resolveWorkspaceLink } from './workspaceLink';

const current = 'http://localhost:5173/agent/chat-1';
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('recognizes application routes and preserves destination parameters without embedded handoff presentation', () => {
  const target = resolveWorkspaceLink('http://127.0.0.1:5173/settings/providers?provider=account&entry_from=agent_media_signed_out&embed=1#keys', current)!;
  expect(target.href).toBe('http://localhost:5173/settings/providers?provider=account&entry_from=agent_media_signed_out#keys');
  expect(resolveWorkspaceLink('/assets/asset-1?version=v2', current)?.pathname).toBe('/assets/asset-1');
  expect(resolveWorkspaceLink('/settings/providers?embed=1', current + '?embed=1&sidebar=0')?.search).toBe('?embed=1&sidebar=0');
  for (const href of ['https://open-design.ai/pricing', 'http://127.0.0.1:4174/settings/providers',
    '/motion-api/games/demo/play/index.html', '/api/assets/a/versions/v/file', '/unknown', '#section',
    'javascript:alert(1)', 'http://user:secret@localhost:5173/settings/providers']) {
    expect(resolveWorkspaceLink(href, current)).toBeNull();
  }
});

it('opens a chat settings link through the app router, retains the return location and honors modified clicks', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const navigate = vi.fn();
  const onPreview = vi.fn();
  const release = registerWorkspaceHistoryBridge({ navigate, getLocationState: () => null, getIndex: () => 3 });
  const parent = document.createElement('div');
  parent.appendChild(host);
  // Prevent the test browser from following native modified-click links.
  parent.addEventListener('click', event => event.preventDefault());
  try {
    await act(async () => root.render(<SimpleMarkdown content="[Model settings](/settings/providers?provider=account&entry_from=agent_media_signed_out&embed=1)" onOpenWebUrl={onPreview} />));
    const link = host.querySelector('a')!;
    expect(link.target).toBe('');
    expect(link.href).not.toContain('embed=1');
    for (const modifier of ['metaKey', 'ctrlKey', 'shiftKey', 'altKey']) {
      link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, [modifier]: true }));
    }
    expect(navigate).not.toHaveBeenCalled();
    await act(async () => link.click());
    expect(navigate).toHaveBeenCalledWith('/settings/providers?provider=account&entry_from=agent_media_signed_out', {
      replace: false,
      state: { openmotionHistorySource: { href: location.href, index: 3 }, openmotionSettingsSource: { href: location.href, index: 3 } },
    });
    expect(onPreview).not.toHaveBeenCalled();
  } finally {
    release();
    await act(async () => root.unmount());
  }
});
