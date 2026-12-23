// @vitest-environment happy-dom
import { apiUrl } from '../../../shared/api-paths';
import { safeLocalStorage } from '../utils/safeStorage';
import { browserRequest } from './diagnosticRequests';
import { expect, it, vi } from 'vitest';
import { installWorkspaceWriteGuard, blockWorkspaceWrites, WORKSPACE_TRANSITION } from './workspaceTransition';

it('rejects pending mutations at dispatch without replaying them under the next scope', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
  vi.stubGlobal('fetch', transport);
  const restore = installWorkspaceWriteGuard();
  try {
    await browserRequest('/cloud-api/super-agent/chats', { method: 'POST' });
    expect(transport).toHaveBeenCalledOnce();
    transport.mockClear();
    const upload = new XMLHttpRequest();
    upload.open('PUT', '/studio/motion-api/assets');
    safeLocalStorage()!.setItem(WORKSPACE_TRANSITION, 'other-tab');
    expect(() => upload.send()).toThrow();
    const path = '/studio/_api/site/cloud-api/super-agent/chats';
    expect((await browserRequest(path, { method: 'POST' })).status).toBe(409);
    safeLocalStorage()!.removeItem(WORKSPACE_TRANSITION);
    blockWorkspaceWrites();
    expect((await browserRequest(new Request(location.origin + apiUrl('projects'), { method: 'DELETE' }))).status).toBe(409);
    expect(transport).not.toHaveBeenCalled();
    await browserRequest('/auth/logout', { method: 'POST' });
    await browserRequest('/auth/me');
    await browserRequest(apiUrl('account/workspaces/sync'), { method: 'POST' });
    expect(transport).toHaveBeenCalledTimes(3);
  } finally {
    safeLocalStorage()!.removeItem(WORKSPACE_TRANSITION);
    restore();
    vi.unstubAllGlobals();
  }
});
