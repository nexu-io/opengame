// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LibraryAsset } from '../../../shared/asset-library';
import type { AssetShareRecord } from '../../../shared/asset-share';
import { AssetSharePopover } from './AssetSharePopover';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const stableT = (text: string, values?: Record<string, string | number>) =>
  values ? text.replace(/\{(\w+)\}/g, (_match, key: string) => String(values[key] ?? '')) : text;

vi.mock('../i18n/I18n', () => ({
  useI18n: () => ({ t: stableT }),
}));

const v1 = {
  id: '11111111-1111-4111-8111-111111111111',
  createdAt: 1,
  source: 'render' as const,
  filename: 'media.mp4',
  mimeType: 'video/mp4',
  bytes: 4096,
  sha256: 'a'.repeat(64),
  project: { id: 'proj-1', versionId: 'pv-1', title: 'Launch Film', versionNumber: 1 },
  references: [],
};

const v2 = {
  id: '22222222-2222-4222-8222-222222222222',
  createdAt: 2,
  source: 'render' as const,
  filename: 'media.mp4',
  mimeType: 'video/mp4',
  bytes: 8192,
  sha256: 'b'.repeat(64),
  project: { id: 'proj-1', versionId: 'pv-2', title: 'Launch Film', versionNumber: 2 },
  references: [],
};

const asset: LibraryAsset = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  name: 'Launch Trailer',
  modality: 'video',
  createdAt: 1,
  updatedAt: 2,
  currentVersionId: v2.id,
  versions: [v1, v2],
};

function makeShare(overrides: Partial<AssetShareRecord> = {}): AssetShareRecord {
  const slug = overrides.slug ?? '33333333-3333-4333-8333-333333333333';
  const status = overrides.status ?? 'active';
  return {
    id: '44444444-4444-4444-8444-444444444444',
    assetId: asset.id,
    versionId: v1.id,
    slug,
    status,
    url: status === 'active' ? `https://share.example.test/share/asset/${slug}` : null,
    mediaUrl: status === 'active' ? `https://share.example.test/share/asset/${slug}/media` : null,
    rotationVersion: 1,
    createdAt: 100,
    updatedAt: 100,
    stoppedAt: status === 'stopped' ? 200 : null,
    ...overrides,
  };
}

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('AssetSharePopover', () => {
  let root: Root;
  let container: HTMLDivElement;
  const notify = vi.fn();
  const clipboardWrite = vi.fn<(text: string) => Promise<void>>();
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    notify.mockReset();
    clipboardWrite.mockReset().mockResolvedValue(undefined);
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardWrite },
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  const renderPopover = async (version = v1, versionNumber = 1, active = true, readOnly = false) => {
    await act(async () => {
      root.render(
        <AssetSharePopover
          asset={asset}
          version={version}
          versionNumber={versionNumber}
          active={active}
          readOnly={readOnly}
          onNotify={notify}
        />,
      );
    });
    await flush();
  };

  const triggerButton = () => container.querySelector<HTMLButtonElement>('button[aria-label="Share"]')!;
  const findButton = (label: string) =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find((btn) => btn.textContent?.includes(label));

  it('creates, copies, rotates, disables, and reopens a V1-pinned share link', async () => {
    const shareV1 = makeShare();
    const rotatedV1 = makeShare({
      slug: '55555555-5555-4555-8555-555555555555',
      rotationVersion: 2,
    });
    const stoppedV1 = makeShare({
      slug: rotatedV1.slug,
      status: 'stopped',
      rotationVersion: 2,
    });
    const reopenedV1 = makeShare({
      slug: rotatedV1.slug,
      status: 'active',
      rotationVersion: 2,
    });

    fetchMock
      // 1. Initial GET on open
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: null }), {
          status: 200,
        }),
      )
      // 2. POST create
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: shareV1, created: true }), {
          status: 201,
        }),
      )
      // 3. POST rotate
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: rotatedV1, rotated: true }), {
          status: 200,
        }),
      )
      // 4. DELETE stop
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: stoppedV1 }), {
          status: 200,
        }),
      )
      // 5. POST resume
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: reopenedV1 }), {
          status: 200,
        }),
      );

    await renderPopover(v1, 1);
    expect(fetchMock).not.toHaveBeenCalled();

    // Open popover -> fetches share status for pinned V1
    await act(async () => triggerButton().click());
    await flush();
    expect(fetchMock).toHaveBeenCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v1.id}/share`,
      expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }),
    );
    expect(document.body.textContent).toContain('Pinned to V1 · Read-only');

    // Create & copy share link
    await act(async () => findButton('Create & copy share link')!.click());
    await flush();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v1.id}/share`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ mode: 'create' }) }),
    );
    expect(clipboardWrite).toHaveBeenCalledWith(shareV1.url);
    expect(document.body.textContent).toContain(shareV1.url!);
    expect(document.body.textContent).toContain('Link #1');

    // Rotate link -> replaces URL and copies new link
    await act(async () => findButton('Rotate link')!.click());
    await flush();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v1.id}/share`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ mode: 'rotate' }) }),
    );
    expect(clipboardWrite).toHaveBeenLastCalledWith(rotatedV1.url);
    expect(document.body.textContent).toContain(rotatedV1.url!);
    expect(document.body.textContent).toContain('Link #2');

    // Disable link -> DELETE and hides URL
    await act(async () => findButton('Disable link')!.click());
    await flush();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v1.id}/share`,
      expect.objectContaining({ method: 'DELETE' }),
    );
    expect(document.body.textContent).not.toContain(rotatedV1.url!);
    expect(document.body.textContent).toContain('Disabled');
    expect(findButton('Reopen share link')).toBeTruthy();

    // Reopen link -> POST resume
    await act(async () => findButton('Reopen share link')!.click());
    await flush();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v1.id}/share`,
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ mode: 'resume' }) }),
    );
    expect(document.body.textContent).toContain(reopenedV1.url!);
  });

  it('resets state when switching from V1 to V2 and dismisses when route becomes inactive', async () => {
    const shareV1 = makeShare();
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v2.id, trashed: false, share: null }), {
          status: 200,
        }),
      );

    await renderPopover(v1, 1, true);
    await act(async () => triggerButton().click());
    await flush();
    expect(document.body.textContent).toContain(shareV1.url!);

    // Switching to V2 closes the popover and clears V1's share URL
    await renderPopover(v2, 2, true);
    expect(triggerButton().getAttribute('aria-expanded')).toBe('false');
    expect(document.body.textContent).not.toContain(shareV1.url!);

    // Opening on V2 fetches V2's own independent share status
    await act(async () => triggerButton().click());
    await flush();
    expect(fetchMock).toHaveBeenLastCalledWith(
      `/motion-api/assets/${asset.id}/versions/${v2.id}/share`,
      expect.any(Object),
    );
    expect(document.body.textContent).toContain('Pinned to V2 · Read-only');
    expect(findButton('Create & copy share link')).toBeTruthy();

    // Route becoming inactive closes the floating popover immediately
    await renderPopover(v2, 2, false);
    expect(triggerButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('surfaces backend error messages cleanly without mutating share state', async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: null }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 'FORBIDDEN', error: 'Workspace editor role or higher is required' }), {
          status: 403,
        }),
      );

    await renderPopover(v1, 1);
    await act(async () => triggerButton().click());
    await flush();
    await act(async () => findButton('Create & copy share link')!.click());
    await flush();

    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Workspace editor role or higher is required');
    expect(notify).toHaveBeenCalledWith('Workspace editor role or higher is required', 'error');
  });

  it('clears the Refresh spinner if a mutation supersedes an in-flight status refresh', async () => {
    const shareV1 = makeShare();
    const rotatedV1 = makeShare({
      slug: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      url: 'https://share.example.test/share/asset/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      mediaUrl: 'https://share.example.test/share/asset/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb/media',
      rotationVersion: 2,
    });
    let resolveSlowRefresh!: (response: Response) => void;
    const slowRefresh = new Promise<Response>((resolve) => {
      resolveSlowRefresh = resolve;
    });

    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
          status: 200,
        }),
      )
      .mockReturnValueOnce(slowRefresh)
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: rotatedV1, rotated: true }), {
          status: 200,
        }),
      );

    await renderPopover(v1, 1);
    await act(async () => triggerButton().click());
    await flush();

    // Start a slow refresh, then immediately trigger Rotate before refresh completes
    const refreshBtn = () => document.querySelector<HTMLButtonElement>('button[aria-label="Refresh status"]')!;
    await act(async () => refreshBtn().click());
    expect(refreshBtn().disabled).toBe(true);

    await act(async () => findButton('Rotate link')!.click());
    await flush();

    // Refresh button must be re-enabled even while the superseded refresh resolves later
    expect(refreshBtn().disabled).toBe(false);
    expect(document.body.textContent).toContain(rotatedV1.url!);

    await act(async () => {
      resolveSlowRefresh(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
          status: 200,
        }),
      );
    });
    await flush();
    expect(refreshBtn().disabled).toBe(false);
    expect(document.body.textContent).toContain(rotatedV1.url!);
  });

  it('settles an in-flight mutation when the popover is closed and reopened mid-flight', async () => {
    const shareV1 = makeShare();
    const rotatedV1 = makeShare({
      slug: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      url: 'https://share.example.test/share/asset/cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      mediaUrl: 'https://share.example.test/share/asset/cccccccc-cccc-4ccc-8ccc-cccccccccccc/media',
      rotationVersion: 2,
    });
    let resolveRotate!: (response: Response) => void;
    const rotatePending = new Promise<Response>((resolve) => {
      resolveRotate = resolve;
    });
    let resolveReopenRefresh!: (response: Response) => void;
    const reopenRefreshPending = new Promise<Response>((resolve) => {
      resolveReopenRefresh = resolve;
    });

    fetchMock
      // 1. Initial GET on open
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
          status: 200,
        }),
      )
      // 2. POST rotate, deliberately left in flight
      .mockReturnValueOnce(rotatePending)
      // 3. GET triggered by reopening the popover while the mutation is still in flight
      .mockReturnValueOnce(reopenRefreshPending);

    await renderPopover(v1, 1);
    await act(async () => triggerButton().click());
    await flush();
    expect(document.body.textContent).toContain(shareV1.url!);

    const refreshBtn = () => document.querySelector<HTMLButtonElement>('button[aria-label="Refresh status"]')!;
    const toggle = () => document.querySelector<HTMLButtonElement>('button[role="switch"]')!;

    // Rotate stays in flight
    await act(async () => findButton('Rotate link')!.click());
    expect(refreshBtn().disabled).toBe(true);
    expect(toggle().disabled).toBe(true);

    // Close and reopen while the rotate request is still pending
    await act(async () =>
      document.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(),
    );
    expect(triggerButton().getAttribute('aria-expanded')).toBe('false');
    await act(async () => triggerButton().click());
    await flush();
    expect(triggerButton().getAttribute('aria-expanded')).toBe('true');
    expect(findButton('Rotating link…')).toBeTruthy();

    // The mutation settles after the superseding refresh started: every control must re-enable
    await act(async () => {
      resolveRotate(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, share: rotatedV1, rotated: true }), {
          status: 200,
        }),
      );
    });
    await flush();

    expect(document.body.textContent).toContain(rotatedV1.url!);
    expect(document.body.textContent).toContain('Link #2');
    // `mutating` must be false again, so every mutation-gated control re-enables. The Refresh
    // button still spins because the reopened popover's own status refresh is genuinely in flight.
    expect(toggle().disabled).toBe(false);
    expect(findButton('Rotate link')!.disabled).toBe(false);
    expect(document.querySelector<HTMLButtonElement>('.om-asset-share-btn--primary')!.disabled).toBe(false);
    expect(findButton('Disable link')!.disabled).toBe(false);

    // That superseded refresh settling must not overwrite the authoritative post-mutation share
    await act(async () => {
      resolveReopenRefresh(
        new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
          status: 200,
        }),
      );
    });
    await flush();

    expect(document.body.textContent).toContain(rotatedV1.url!);
    expect(document.body.textContent).not.toContain(shareV1.url!);
    expect(document.body.textContent).toContain('Link #2');
    expect(refreshBtn().disabled).toBe(false);
    expect(toggle().disabled).toBe(false);
    expect(findButton('Rotate link')!.disabled).toBe(false);
  });

  it('allows workspace viewers in readOnly mode to copy active links while disabling share mutations', async () => {
    const shareV1 = makeShare();
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ assetId: asset.id, versionId: v1.id, trashed: false, share: shareV1 }), {
        status: 200,
      }),
    );

    await renderPopover(v1, 1, true, true);
    await act(async () => triggerButton().click());
    await flush();

    const toggle = document.querySelector<HTMLButtonElement>('button[role="switch"]')!;
    expect(toggle.disabled).toBe(true);
    expect(findButton('Rotate link')).toBeUndefined();
    expect(findButton('Disable link')).toBeUndefined();

    await act(async () => findButton('Copy share link')!.click());
    await flush();
    expect(clipboardWrite).toHaveBeenCalledWith(shareV1.url);
  });
});
