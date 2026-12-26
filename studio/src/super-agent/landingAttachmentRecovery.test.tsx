// @vitest-environment happy-dom
import { HandoffHarness, mocks, root } from './useLandingHomeHandoff.testSetup';
import { Blob as NodeBlob } from 'node:buffer';
import { IDBFactory } from 'fake-indexeddb';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { flush, type HandoffHarnessControls } from './landingHandoff.testHarness';
import { buildHandoffDraftSeed, type LandingEntry } from './optimisticHandoff';
import { landingSubmissionGuard } from './useLandingHomeHandoff';

const workspace = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const file = (name: string) => ({ name, blob: new NodeBlob([name]) });

it.each(['empty manifest', 'short manifest', 'unlocked slots', 'missing workspace', 'files only',
  'unrecognized metadata', 'transient preview failure'])('checks the claimed attachment manifest on %s', async scenario => {
  const actual = await vi.importActual<typeof import('./landingHomeHandoff')>('./landingHomeHandoff');
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
  let attempts = 0;
  if (scenario === 'transient preview failure') {
    vi.stubGlobal('File', class extends File {
      constructor(parts: BlobPart[], name: string, options?: FilePropertyBag) {
        if (name === 'b' && ++attempts === 1) throw new Error('Preview unavailable');
        super(parts, name, options);
      }
    });
  }
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('opendesign.home-studio-handoff.v1', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('drafts', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  const id = crypto.randomUUID();
  const prompt = scenario === 'files only' ? '' : 'Original text';
  const files = scenario === 'unrecognized metadata' || scenario === 'unlocked slots' ? []
    : [file('a'), scenario === 'files only' ? { name: 'b' } : file('b')];
  const original = {
    id, prompt, createdAt: Date.now(), files, ownerKind: 'authenticated', ownerAccountId: 'A',
    ownerWorkspaceId: scenario === 'missing workspace' ? undefined : workspace,
    ...(scenario === 'unrecognized metadata' && { fileCount: 2, attachmentCount: 2, hasAttachments: true }),
    ...(scenario === 'unlocked slots' && { processingUploads: [{ id: 'prior', kind: 'file' }, null],
      processingOwner: { appUserId: 'A', workspaceId: workspace, userId: 'A' } }),
    rollout: { flowId: 'landing-prompt-to-studio', operationRef: crypto.randomUUID(), variant: 'new',
      reason: 'full', revision: '1', autoSend: scenario !== 'missing workspace' },
  };
  const store = () => db.transaction('drafts', 'readwrite').objectStore('drafts');
  const read = () => new Promise<typeof original>((resolve, reject) => {
    const request = store().get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  store().put(original);
  mocks.currentHref = 'https://example.test/agent?home_handoff=' + id;
  for (const key of ['claimLandingHomeHandoff', 'readLandingHomeHandoff', 'deleteLandingHomeHandoff'] as const) {
    mocks[key].mockReset().mockImplementation(actual[key]);
  }
  mocks.readHostedAccountSummary.mockResolvedValue({ state: 'signed-in', appUserId: 'A', userId: 'A', activeWorkspace: { id: workspace } });
  const truncated = scenario === 'empty manifest' || scenario === 'short manifest';
  const upload = mocks.uploadSuperAgentFile.mockReset().mockImplementation(async (item: File) => {
    if (truncated && item.name === 'b') throw new Error('Upload failed');
    return { id: item.name, title: item.name, kind: 'file' };
  });
  const controls = {} as HandoffHarnessControls;
  const mount = async (key: number) => {
    await act(async () => root.render(<HandoffHarness key={key} controls={controls} applyPendingHandoff={vi.fn()} />));
    await vi.waitFor(() => expect(mocks.holdSuperAgentHandoff).toHaveBeenCalledTimes(key));
    await flush();
    return mocks.holdSuperAgentHandoff.mock.lastCall![0] as LandingEntry;
  };
  try {
    let entry = await mount(1);
    if (scenario === 'unrecognized metadata' || scenario === 'transient preview failure') {
      // Only contract fields and the final, complete claim determine upload eligibility.
      expect(entry.autoSend).toBe(true);
      expect(await landingSubmissionGuard(entry)?.()).toBe(true);
      expect(upload).toHaveBeenCalledTimes(scenario === 'unrecognized metadata' ? 0 : 2);
      if (scenario === 'transient preview failure') expect(attempts).toBeGreaterThan(1);
      return;
    }
    if (truncated) {
      const prior = await read();
      expect(prior.processingUploads).toEqual([expect.objectContaining({ id: 'a' }), null]);
      expect(upload).toHaveBeenCalledTimes(2);
      upload.mockClear();
      store().put({ ...prior, files: files.slice(0, scenario === 'empty manifest' ? 0 : 1) });
      entry = await mount(2);
    }
    expect(entry).toMatchObject({ prompt, autoSend: false });
    expect(landingSubmissionGuard(entry)).toBeUndefined();
    expect(upload).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith(prompt
      ? 'Text added. Please add the attachments again here.' : 'Please add the attachments again here.');
    const attachments = entry.attachments ?? [];
    controls.onEdit?.({ requestId: id, prompt, attachments, busy: false, occupied: Boolean(prompt || attachments.length) });
    const seed = buildHandoffDraftSeed(2, entry);
    if (truncated || scenario === 'unlocked slots') {
      expect(seed.prepareLanding?.(prompt, attachments)).toBe(false);
      expect((await read()).processingUploads).toHaveLength(2);
    } else {
      expect(attachments).toEqual([]);
      expect((await read()).files).toEqual(files);
      expect(mocks.deleteLandingHomeHandoff).not.toHaveBeenCalled();
      const extra = [{ kind: 'file' as const, id: 'manual', title: 'new' }];
      controls.onEdit?.({ requestId: id, prompt, attachments: extra, busy: false, occupied: true });
      expect(seed.prepareLanding?.(prompt, extra)).toBe(id);
      await controls.onSent?.(id);
      expect(await read()).toBeUndefined();
    }
  } finally {
    db.close();
  }
});
