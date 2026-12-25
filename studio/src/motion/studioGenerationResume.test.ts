// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { armGuestStudioAutoSubmit, cancelAuthPendingIntent, consumeAuthCancelledFromUrl, readPersistedStudioDrafts, savePersistedStudioDraft } from './authRecoveryStore';
import { prepareGenerationResume, consumeGenerationResume, usesGenerationDialog } from './studioGenerationResume';
import { readStorage, storageKeys, writeStorage } from '../gameHostBoundary/storage';
import type { Model } from '../../../shared/gateway';
import { GUEST_STUDIO_AUTOSUBMIT_KEY, studioSessionStorage } from './studioDraftSession';
import { setPrivateSwrIdentity } from './swrCache';

const flags = vi.hoisted(() => ({ hostedPopupApi: 'https://account.example.test' as string | null }));
vi.mock('../utils/hostedPopup', () => flags);
const identity = { userId: 'first', workspaceId: 'ws' };
const confirmed = { state: 'signed-in' as const, userId: 'first', activeWorkspace: { id: 'ws', name: 'Workspace', slug: 'ws', role: 'owner' as const } };
beforeEach(() => {
  flags.hostedPopupApi = 'https://account.example.test';
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'navigate', name: 'https://studio.example.test/create' } as PerformanceNavigationTiming]);
  vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => void) => run() } });
  history.replaceState(null, '', '/create');
});
afterEach(() => {
  setPrivateSwrIdentity(null);
  for (const area of ['session', 'local'] as const) {
    for (const name of storageKeys(area, '')) writeStorage(area, name, null);
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['image', 'audio'] as const)('%s guest generation', modality => {
  const draft = { modality, prompt: 'Morning', references: [], parameters: { style: 'original' } };
  const key = modality + '/draft';
  const submit = vi.fn();
  const balance = vi.fn();
  beforeEach(() => {
    vi.clearAllMocks();
    savePersistedStudioDraft(key, draft);
  });
  const click = () => prepareGenerationResume(key, 'model', draft);
  const consume = (low = false, current = draft) =>
    consumeGenerationResume(key, 'model', current, low, submit, balance);

  it('revokes malformed auto-submit data without losing a readable guest draft on sign-in', async () => {
    writeStorage('session', GUEST_STUDIO_AUTOSUBMIT_KEY, '{broken');
    expect(() => studioSessionStorage()).not.toThrow();
    expect(readStorage('session', GUEST_STUDIO_AUTOSUBMIT_KEY)).toBeNull();
    writeStorage('session', GUEST_STUDIO_AUTOSUBMIT_KEY, '{broken');
    setPrivateSwrIdentity(identity);
    await consume();
    expect(readStorage('session', GUEST_STUDIO_AUTOSUBMIT_KEY)).toBeNull();
    expect(readPersistedStudioDrafts()[key]).toMatchObject({ prompt: 'Morning' });
    expect(submit).not.toHaveBeenCalled();
  });

  it('issues only one request after switching from a two-image batch to a native count model or audio', async () => {
    const batch = { ...draft, modality: 'image' as const, model: 'batch', batchCount: 2 };
    savePersistedStudioDraft(key, batch);
    const selected: Model = {
      id: 'opendesign:selected', provider: 'opendesign', modelId: 'selected', label: 'Selected',
      modality, source: 'live', mode: modality === 'image' ? 'text-to-image' : 'text-to-audio',
      generationOptions: { delivery: 'provider', fields: modality === 'image'
        ? [{ key: 'num_images', label: 'Output count', kind: 'number', presentation: 'count' }] : [] },
    };
    const switched = { ...batch, modality, model: selected.id };
    savePersistedStudioDraft(key, switched);
    const resume = prepareGenerationResume(key, selected.id, switched, modality === 'audio' ? undefined : selected);
    setPrivateSwrIdentity(identity);
    resume('popup', confirmed);
    await consumeGenerationResume(key, selected.id, switched, false, submit, balance);
    await consumeGenerationResume(key, selected.id, switched, false, submit, balance);
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][0].requestIds).toHaveLength(1);
  });

  it.each(['popup', 'redirect'] as const)('consumes one %s click across duplicate callbacks, tabs and reloads', async mode => {
    const resume = click();
    cancelAuthPendingIntent();
    if (mode === 'popup') setPrivateSwrIdentity(identity);
    const ticket = resume(mode, mode === 'popup' ? confirmed : undefined);
    if (mode === 'redirect') writeStorage('session', 'om:studio-login-success', JSON.stringify({ ticket, user: 'first', workspace: 'ws' }));
    const copy = storageKeys('session', '').map(name => [name, readStorage('session', name)] as const);
    setPrivateSwrIdentity(identity);
    await consume();
    resume(mode);
    await consume();
    for (const [name, value] of copy) writeStorage('session', name, value);
    await consume();
    expect(submit).toHaveBeenCalledTimes(1);
  });
  it.each(['dismiss', 'switch', 'edit', 'navigate', 'balance', 'failed'])('never retries after %s', async reason => {
    const resume = click();
    setPrivateSwrIdentity(identity);
    if (reason !== 'dismiss' && reason !== 'failed') resume('popup', confirmed);
    if (reason === 'switch') setPrivateSwrIdentity({ userId: 'second' });
    if (reason === 'navigate') history.pushState(null, '', '/other');
    await consume(reason === 'balance', reason === 'edit' ? { ...draft, prompt: 'Changed' } : draft);
    await consume();
    expect(submit).not.toHaveBeenCalled();
    expect(balance).toHaveBeenCalledTimes(reason === 'balance' ? 1 : 0);
  });
  it('rejects a draft edited while waiting for the other tab', async () => {
    const lock = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => void) => {
      await lock.promise;
      run();
    } } });
    const resume = click();
    setPrivateSwrIdentity(identity);
    resume('popup', confirmed);
    const pending = consume();
    savePersistedStudioDraft(key, { ...draft, parameters: { style: 'edited' } });
    lock.resolve();
    await pending;
    expect(submit).not.toHaveBeenCalled();
  });

  it.each(['expired', 'disabled', 'logout'])('revokes a pending lock when %s', async reason => {
    const lock = Promise.withResolvers<void>();
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, run: () => void) => {
      await lock.promise;
      run();
    } } });
    const resume = click();
    setPrivateSwrIdentity(identity);
    expect(resume('popup', confirmed)).toBeTypeOf('string');
    const pending = consume();
    if (reason === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31 * 60_000);
    if (reason === 'disabled') flags.hostedPopupApi = null;
    if (reason === 'logout') writeStorage('local', 'om:studio-logout-revision', 'new');
    lock.resolve();
    await pending;
    expect(submit).not.toHaveBeenCalled();
  });

  it('keeps a proven draft when the callback returns with the feature disabled', async () => {
    const ticket = click()('redirect');
    writeStorage('session', 'om:studio-login-success', JSON.stringify({ ticket, user: 'first', workspace: 'ws' }));
    flags.hostedPopupApi = null;
    setPrivateSwrIdentity(identity);
    await consume();
    expect(submit).not.toHaveBeenCalled();
    expect(readPersistedStudioDrafts()[key]).toMatchObject({ prompt: 'Morning' });
  });

  it('keeps the guest prompt and revokes the ticket on full-page cancellation', async () => {
    expect(click()('redirect')).toBeTypeOf('string');
    history.replaceState(null, '', '/create?auth_cancelled=1');
    expect(consumeAuthCancelledFromUrl()).toBe(true);
    await consume();
    expect(submit).not.toHaveBeenCalled();
    expect(readPersistedStudioDrafts()[key]).toMatchObject({ prompt: 'Morning' });
    expect(readStorage('session', 'om:guest-studio-autosubmit')).toBeNull();
  });

  it('leaves legacy redirect submission synchronous', () => {
    armGuestStudioAutoSubmit(key, 'model');
    void consume();
    expect(submit).toHaveBeenCalledOnce();
  });
});

it('keeps two distinct requests for a Studio batch without a native count field', async () => {
  const model: Model = {
    id: 'opendesign:batch', provider: 'opendesign', modelId: 'batch', label: 'Batch',
    modality: 'image', source: 'live', mode: 'text-to-image',
  };
  const draft = { modality: 'image' as const, model: model.id, prompt: 'Morning', references: [], batchCount: 2 };
  savePersistedStudioDraft('batch', draft);
  const resume = prepareGenerationResume('batch', model.id, draft, model);
  setPrivateSwrIdentity(identity);
  resume('popup', confirmed);
  const submit = vi.fn();
  await consumeGenerationResume('batch', model.id, draft, false, submit, vi.fn());
  expect(submit).toHaveBeenCalledOnce();
  expect(new Set(submit.mock.calls[0][0].requestIds).size).toBe(2);
});

it.each(['image', 'audio'] as const)('does not adopt a %s redirect without a successful callback', async modality => {
  const draft = { modality, prompt: 'Private', references: [] };
  savePersistedStudioDraft('draft', draft);
  prepareGenerationResume('draft', 'model', draft)('redirect');
  setPrivateSwrIdentity({ userId: 'unrelated', workspaceId: 'other' });
  const submit = vi.fn();
  await consumeGenerationResume('draft', 'model', draft, false, submit, vi.fn());
  expect(submit).not.toHaveBeenCalled();
  expect(readPersistedStudioDrafts().draft).toBeUndefined();
});

it('keeps the existing desktop auto-submit path even when cloud markup offers a dialog', async () => {
  const platform = await import('../utils/platformHost');
  const desktop = vi.spyOn(platform, 'isDesktopApp').mockReturnValue(true);
  expect(usesGenerationDialog()).toBe(false);
  desktop.mockReturnValue(false);
  expect(usesGenerationDialog()).toBe(true);
});

it('does not carry an interrupted exchange into another successful sign-in', async () => {
  const draft = { modality: 'image' as const, prompt: 'Private', references: [] };
  savePersistedStudioDraft('draft', draft);
  const ticket = prepareGenerationResume('draft', 'model', draft)('interrupted');
  writeStorage('session', 'om:studio-login-success', JSON.stringify({ ticket, user: 'first', workspace: 'ws' }));
  setPrivateSwrIdentity(identity);
  const submit = vi.fn();
  await consumeGenerationResume('draft', 'model', draft, false, submit, vi.fn());
  expect(submit).not.toHaveBeenCalled();
  expect(readPersistedStudioDrafts().draft).toBeUndefined();
});
