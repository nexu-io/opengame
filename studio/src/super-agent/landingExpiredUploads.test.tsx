// @vitest-environment happy-dom
import { Blob as NodeBlob } from 'node:buffer';
import { clickSend, container, flush, renderForSubmit } from './conversationSubmit.testHarness';
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { $getRoot, getNearestEditorFromDOMNode } from 'lexical';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import * as accounts from '../motion/AccountSettings';
import { consumeSuperAgentHandoff } from '../motion/superAgentHandoff';
import { setCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { safeSessionStorage } from '../utils/safeStorage';
import { LandingHarness, type HandoffHarnessControls } from './landingHandoff.testHarness';
import { buildHandoffDraftSeed, type LandingEntry } from './optimisticHandoff';
import * as client from './superAgentClient';

const workspace = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const key = 'om:studio:landing-draft:v1';
const reattach = 'Text added. Please add the attachments again here.';
const file = { kind: 'file' as const, id: 'done', title: 'done.txt' };

async function seed(id: string) {
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('opendesign.home-studio-handoff.v1', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('drafts', { keyPath: 'id' });
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put({ id, createdAt: Date.now(), ownerKind: 'authenticated',
        ownerAccountId: 'app-A', ownerWorkspaceId: workspace, prompt: id,
        rollout: { flowId: 'landing-prompt-to-studio', operationRef: crypto.randomUUID(), variant: 'new', reason: 'full', revision: '1', autoSend: true },
        files: id === 'new' ? [] : ['done.txt', 'failed.txt'].map(name => ({ name, blob: new NodeBlob([name]) })) });
      tx.oncomplete = () => { open.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  });
}

it.each(['expired link', 'clear and retype', 'homepage resubmit', 'missing', 'unknown result', 'live', 'unavailable', 'read error'])(
  'checks the original upload source before releasing the editor on %s', async scenario => {
    const storage = safeSessionStorage()!;
    const old = window.location.href;
    const root = createRoot(document.createElement('div'));
    const controls = {} as HandoffHarnessControls;
    const notice = vi.fn();
    const apply = vi.fn(() => consumeSuperAgentHandoff() as LandingEntry);
    const mount = async (visit: number, path: string) => {
      window.history.replaceState({}, '', path);
      apply.mockClear();
      await act(async () => root.render(<LandingHarness key={visit} controls={controls} onNotice={notice} applyPendingHandoff={apply} />));
      await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      return apply.mock.results[0].value as LandingEntry;
    };
    try {
      vi.stubGlobal('Blob', NodeBlob);
      vi.stubGlobal('indexedDB', new IDBFactory());
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
      setCachedCloudDisklessMode(true);
      vi.spyOn(accounts, 'readHostedAccountSummary').mockResolvedValue({
        state: 'signed-in', userId: 'A', appUserId: 'app-A', activeWorkspace: { id: workspace },
      } as Awaited<ReturnType<typeof accounts.readHostedAccountSummary>>);
      vi.spyOn(client, 'uploadSuperAgentFile').mockResolvedValueOnce(file).mockRejectedValue(new Error('offline'));
      storage.clear();
      consumeSuperAgentHandoff();
      const href = '/agent?home_handoff=original';
      await seed('original');
      const first = await mount(1, href);
      expect(buildHandoffDraftSeed(1, first).landing!.accept(false)).toBe(true);
      controls.onEdit!({ requestId: first.requestId, prompt: 'edited', attachments: [file], busy: false, occupied: true });
      const saved = JSON.parse(storage.getItem(key)!);
      expect(saved.pendingUploads).toBe(true);
      if (scenario === 'unknown result') {
        // A previous client could submit despite a failed upload.
        saved.submitted = { id: 'sent-before-reload', prompt: 'edited', files: JSON.stringify([file]) };
        storage.setItem(key, JSON.stringify(saved));
      }
      const blocked = ['live', 'unavailable', 'read error'].includes(scenario);
      if (scenario === 'missing') vi.stubGlobal('indexedDB', new IDBFactory());
      else if (scenario === 'unavailable') vi.stubGlobal('indexedDB', undefined);
      else if (scenario === 'read error') vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(() => { throw new Error('read error'); });
      else if (!blocked) {
        const now = Date.now;
        vi.spyOn(Date, 'now').mockImplementation(() => now() + 15 * 60_000);
      }
      if (scenario === 'homepage resubmit') await seed('new');
      const path = scenario === 'expired link' ? href : scenario === 'homepage resubmit' ? '/agent?home_handoff=new' : '/agent';
      let entry = await mount(2, path);
      expect(entry).toMatchObject({ prompt: 'edited', attachments: [file], autoSend: false });
      if (!blocked) {
        await vi.waitFor(() => expect(notice).toHaveBeenCalledWith(reattach));
        expect(JSON.parse(storage.getItem(key)!).pendingUploads).toBe(false);
        entry = await mount(3, '/agent');
        expect(notice.mock.calls.filter(([text]) => text === reattach)).toHaveLength(1);
      }
      const editor = renderForSubmit({ requestedMode: null, engine: 'codex', onSendResult: true,
        agents: [{ id: 'codex', label: 'Codex', icon: 'codex', installed: true, auth: 'signed-in', models: [] }],
        draftSeed: buildHandoffDraftSeed(1, entry), attachments: entry.attachments, onLandingEditor: controls.onEdit });
      await flush();
      if (scenario === 'clear and retype') {
        const input = getNearestEditorFromDOMNode(container!.querySelector('.om-sa-composer-editor')!)!;
        await act(async () => input.update(() => { $getRoot().clear(); }));
        await act(async () => container!.querySelector<HTMLButtonElement>('.om-sa-attachment-chip .om-sa-chip-remove')!.click());
        await flush();
        await act(async () => input.update(() => { $getRoot().selectEnd().insertText('fresh text'); }));
      }
      await clickSend();
      if (blocked) {
        expect(editor.sends).toHaveLength(0);
        expect(notice).toHaveBeenCalledWith('Your prompt could not be transferred. Resubmit it from the homepage.');
        expect(notice).not.toHaveBeenCalledWith(reattach);
        expect(JSON.parse(storage.getItem(key)!).pendingUploads).toBe(true);
        return;
      }
      expect(editor.sends).toHaveLength(1);
      const fresh = scenario === 'clear and retype';
      expect(editor.sends[0].text).toBe(fresh ? 'fresh text' : 'edited');
      expect(editor.sends[0].meta?.overrideAttachments).toEqual(fresh ? [] : [file]);
      expect(editor.sends[0].meta?.requestId).toBe(fresh ? undefined : scenario === 'unknown result' ? 'sent-before-reload' : 'original');
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      setCachedCloudDisklessMode(null);
      storage.clear();
      window.history.replaceState({}, '', old);
    }
  },
);

it.each(['released', 'unconfirmed', 'account changed', 'workspace changed', 'no session', 'sent', 'cleared'])(
  'restores only a matching live session on the first refresh of a stale homepage link after %s', async scenario => {
    const old = window.location.href;
    const storage = safeSessionStorage()!;
    const root = createRoot(document.createElement('div'));
    const controls = {} as HandoffHarnessControls;
    const notice = vi.fn();
    const apply = vi.fn(() => consumeSuperAgentHandoff() as LandingEntry);
    const mount = async (visit: number) => {
      apply.mockClear();
      await act(async () => root.render(<LandingHarness key={visit} controls={controls} onNotice={notice} applyPendingHandoff={apply} />));
    };
    try {
      vi.stubGlobal('Blob', NodeBlob);
      vi.stubGlobal('indexedDB', new IDBFactory());
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
      setCachedCloudDisklessMode(true);
      const account = { state: 'signed-in', userId: 'A', appUserId: 'app-A', activeWorkspace: { id: workspace } };
      const read = vi.spyOn(accounts, 'readHostedAccountSummary').mockImplementation(async () =>
        account as Awaited<ReturnType<typeof accounts.readHostedAccountSummary>>);
      const upload = vi.spyOn(client, 'uploadSuperAgentFile').mockResolvedValueOnce(file).mockRejectedValue(new Error('offline'));
      storage.clear();
      consumeSuperAgentHandoff();
      const consumed = scenario === 'sent' || scenario === 'cleared';
      const id = consumed ? 'new' : 'stale';
      const href = '/agent?home_handoff=' + id;
      window.history.replaceState({}, '', href);
      await seed(id);
      await mount(1);
      await vi.waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      const actions = buildHandoffDraftSeed(1, apply.mock.results[0].value);
      expect(actions.landing!.accept(false)).toBe(true);
      if (consumed) {
        if (scenario === 'sent') {
          expect(actions.prepareLanding!(id, [])).toBe(id);
          await controls.onSent!(id);
        } else controls.onEdit!({ requestId: id, prompt: '', attachments: [], busy: false, occupied: false });
        expect(storage.getItem(key)).toBeNull();
        window.history.replaceState({}, '', href);
      } else {
        controls.onEdit!({ requestId: id, prompt: 'edited', attachments: [file], busy: false, occupied: true });
        const now = Date.now;
        vi.spyOn(Date, 'now').mockImplementation(() => now() + 15 * 60_000 + 50);
        expect(actions.prepareLanding!('edited', [file])).toBe(false);
        await vi.waitFor(() => expect(notice).toHaveBeenCalledWith(reattach));
        expect(JSON.parse(storage.getItem(key)!).pendingUploads).toBe(false);
        if (scenario === 'unconfirmed') expect(actions.prepareLanding!('edited', [file])).toBe(id);
        if (scenario === 'account changed') account.appUserId = 'app-B';
        if (scenario === 'workspace changed') account.activeWorkspace.id = 'other';
        if (scenario === 'no session') storage.removeItem(key);
      }
      expect(window.location.pathname + window.location.search).toBe(href);
      notice.mockClear();
      upload.mockClear();
      read.mockClear();
      await mount(2);
      await vi.waitFor(() => expect(window.location.search).toBe(''));
      await flush();
      if (scenario === 'released' || scenario === 'unconfirmed') {
        expect(apply).toHaveBeenCalledTimes(1);
        const entry = apply.mock.results[0].value;
        expect(entry).toMatchObject({ prompt: 'edited', attachments: [file], requestId: id, autoSend: false });
        expect(notice).not.toHaveBeenCalled();
        expect(buildHandoffDraftSeed(2, entry).prepareLanding!('edited', [file])).toBe(id);
      } else {
        expect(apply).not.toHaveBeenCalled();
        if (scenario === 'no session') expect(notice).toHaveBeenCalledWith('Your prompt was not found. Paste it here or resubmit it from the homepage.');
        if (scenario.endsWith('changed')) expect(read).toHaveBeenCalled();
      }
      expect(upload).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      setCachedCloudDisklessMode(null);
      storage.clear();
      window.history.replaceState({}, '', old);
    }
  },
);
