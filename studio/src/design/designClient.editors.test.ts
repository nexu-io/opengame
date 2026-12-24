// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { designRoutes } from '../../../shared/design-project';
import { setCachedCloudDisklessMode, warmCloudDisklessMode } from '../utils/cloudRuntime';
import { designClient } from './designClient';

describe('designClient.detectEditors', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setCachedCloudDisklessMode(null);
  });

  it('returns an empty list without fetching in the cloud shell', async () => {
    const runtime = document.createElement('meta');
    runtime.name = 'openmotion-runtime';
    runtime.content = 'cloud-diskless';
    document.head.append(runtime);
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ editors: [] }));
    try {
      await expect(designClient.detectEditors()).resolves.toEqual({ editors: [] });
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      runtime.remove();
    }
  });

  it('waits for a pending cloud startup probe before attempting discovery', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ diskless: true }))
      .mockResolvedValue(Response.json({ editors: [] }));
    warmCloudDisklessMode();
    await expect(designClient.detectEditors()).resolves.toEqual({ editors: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/__hyperframes_config');
  });

  it('preserves local editor discovery without starting a config probe', async () => {
    const editors = [{ id: 'cursor', label: 'Cursor', icon: 'code-s-slash-line', available: true }];
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ editors }));
    await expect(designClient.detectEditors()).resolves.toEqual({ editors });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe(designRoutes.editors);
  });
});
