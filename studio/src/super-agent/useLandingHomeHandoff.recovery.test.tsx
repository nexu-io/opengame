// @vitest-environment happy-dom
import { HandoffHarness, mocks, root } from './useLandingHomeHandoff.testSetup';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { safeSessionStorage } from '../utils/safeStorage';
import { flush, type HandoffHarnessControls } from './landingHandoff.testHarness';
import { landingSubmissionGuard } from './useLandingHomeHandoff';

describe('useLandingHomeHandoff', () => {
  it.each(['prefill', 'edited', 'retyped', 'cleared', 'sent', 'queued', 'sending', 'confirmed', 'different user',
    'different workspace', 'logout', 'unknown', 'disabled', 'corrupt', 'reload before claim', 'legacy'])(
    'restores only a verified, unsent manual draft on %s', async scenario => {
      const id = 'restore';
      const prompt = '  '+ '中'.repeat(7990) + '\n😀&%+  ';
      const auto = ['queued', 'sending', 'confirmed', 'disabled', 'corrupt', 'reload before claim'].includes(scenario);
      const record = { id, createdAt: Date.now(), ownerKind: 'authenticated', ownerAccountId: 'first', ownerWorkspaceId: 'space',
        rolloutAutoSend: auto, prompt, files: [], media: {} };
      const account = { state: 'signed-in', userId: 'studio-user', appUserId: 'first', activeWorkspace: { id: 'space' } };
      const storage = safeSessionStorage()!;
      const key = 'om:studio:landing-draft:v1';
      mocks.currentHref = 'https://example.test/agent?home_handoff=restore';
      mocks.readLandingHomeHandoff.mockResolvedValue(record);
      mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'claimed', record, canAutoSend: true });
      mocks.readHostedAccountSummary.mockResolvedValue(account);
      if (scenario === 'disabled') vi.stubGlobal('sessionStorage', null);
      if (scenario === 'corrupt') vi.stubGlobal('sessionStorage', { setItem: vi.fn(), getItem: () => 'not the draft', removeItem: vi.fn() });
      if (scenario === 'reload before claim') vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type: 'reload' } as PerformanceNavigationTiming]);
      const controls = {} as HandoffHarnessControls;
      const render = async (key: number) => {
        await act(async () => { root.render(<HandoffHarness key={key} controls={controls} applyPendingHandoff={vi.fn()} />); });
        await flush();
      };
      await render(1);
      const payload = mocks.holdSuperAgentHandoff.mock.calls[0]?.[0];
      if (scenario === 'disabled' || scenario === 'corrupt') {
        expect(payload).toMatchObject({ prompt, autoSend: false });
        expect(mocks.notice).toHaveBeenCalledWith('Your prompt was not saved. Copy it before leaving this page.');
        expect(mocks.deleteLandingHomeHandoff).not.toHaveBeenCalled();
        expect(mocks.currentHref).toContain('home_handoff');
        return;
      }
      expect(payload).toMatchObject({ prompt, autoSend: auto && scenario !== 'reload before claim' });
      expect(JSON.parse(storage.getItem(key) ?? 'null')).toMatchObject({ payload: { prompt, autoSend: false } });
      if (scenario === 'sending' || scenario === 'confirmed') expect(await landingSubmissionGuard(payload)!()).toBe(true);
      if (scenario === 'confirmed' || scenario === 'sent') await controls.onSent?.(id);
      if (scenario === 'retyped') controls.onEdit?.({ requestId: id, prompt: '', attachments: [], busy: false, occupied: false });
      if (['edited', 'retyped', 'cleared'].includes(scenario)) controls.onEdit?.({ requestId: id, prompt: scenario !== 'cleared' ? ' edited ' : '',
        attachments: [], busy: false, occupied: scenario === 'edited' });
      if (scenario === 'different user') mocks.readHostedAccountSummary.mockResolvedValue({ ...account, appUserId: 'other' });
      if (scenario === 'different workspace') mocks.readHostedAccountSummary.mockResolvedValue({ ...account, activeWorkspace: { id: 'other' } });
      if (scenario === 'logout') mocks.readHostedAccountSummary.mockResolvedValue({ state: 'signed-out' });
      if (scenario === 'unknown') mocks.readHostedAccountSummary.mockResolvedValue({ state: 'unavailable' });
      if (scenario === 'legacy') mocks.currentHref += '?prompt=legacy';
      if (scenario === 'queued') mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'claimed', record, canAutoSend: false });
      mocks.holdSuperAgentHandoff.mockClear();
      await render(2);
      if (scenario === 'legacy') expect(mocks.holdSuperAgentHandoff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ prompt: 'legacy' }));
      else if (['cleared', 'retyped', 'sent', 'confirmed', 'different user', 'different workspace', 'logout', 'unknown'].includes(scenario)) {
        expect(mocks.holdSuperAgentHandoff).not.toHaveBeenCalled();
        expect(storage.getItem(key) !== null).toBe(scenario === 'unknown');
      } else expect(mocks.holdSuperAgentHandoff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        prompt: scenario === 'edited' ? ' edited ' : prompt, autoSend: false,
      }));
    },
  );

  it.each(['partialLate', 'partialLateSpace', 'partialUser', 'partialSpace'])('keeps the original files on %s', async scenario => {
    const id = 'h-model-1';
    const record = { id, ownerKind: 'authenticated', ownerAccountId: 'original', createdAt: Date.now(),
      prompt: 'private', files: [new File(['a'], 'a.txt'), new File(['b'], 'b.txt')], media: {}, rolloutAutoSend: true };
    const owner = { state: 'signed-in', userId: 'studio-user', appUserId: 'original', activeWorkspace: { id: 'space' } };
    const changed = scenario.endsWith('Space') ? { ...owner, activeWorkspace: { id: 'other' } } : { ...owner, appUserId: 'other' };
    const late = scenario.startsWith('partialLate');
    mocks.readLandingHomeHandoff.mockResolvedValue(record);
    mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'claimed', record, canAutoSend: false });
    if (late) mocks.readHostedAccountSummary.mockResolvedValueOnce(owner).mockResolvedValueOnce(owner);
    else if (scenario === 'partialSpace') mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'mismatch' });
    mocks.readHostedAccountSummary.mockResolvedValue(changed);
    if (late) mocks.uploadSuperAgentFile.mockResolvedValueOnce({ id: 'a', kind: 'file', title: 'a.txt' }).mockRejectedValueOnce(new Error('offline'));
    await act(async () => { root.render(<HandoffHarness controls={{} as HandoffHarnessControls} applyPendingHandoff={vi.fn()} />); });
    await flush();
    expect(mocks.deleteLandingHomeHandoff).not.toHaveBeenCalled();
    expect(mocks.holdSuperAgentHandoff).not.toHaveBeenCalled();
    expect(mocks.notice).toHaveBeenCalledExactlyOnceWith('Switch back to the original account and workspace to retrieve your prompt.');
    expect(mocks.uploadSuperAgentFile).toHaveBeenCalledTimes(late ? 2 : 0);
  });

  it('only consumes a partial upload after manual success and ignores late tabs for that draft alone', async () => {
    const id = 'partial-manual';
    const url = 'https://example.test/agent?home_handoff=';
    mocks.currentHref = url + id;
    const record = { id, createdAt: Date.now(), ownerKind: 'authenticated', ownerAccountId: 'first',
      prompt: 'original', files: [new File(['a'], 'first'), new File(['b'], 'second')], media: {}, rolloutAutoSend: true };
    const uploaded = { id: 'done', kind: 'file', title: 'first' };
    const send = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', send);
    const rollout = { flowId: 'landing-prompt-to-studio', operationRef: crypto.randomUUID(),
      variant: 'new', reason: 'full', revision: '1', autoSend: true };
    mocks.readLandingHomeHandoff.mockImplementation(async (_, observe) => { observe(rollout); return record; });
    mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'claimed', record, canAutoSend: false, uploads: [uploaded, null] });
    mocks.readHostedAccountSummary.mockResolvedValue({ state: 'signed-in', userId: 'studio-user', appUserId: 'first', activeWorkspace: { id: 'space' } });
    mocks.uploadSuperAgentFile.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline'));
    const controls = {} as HandoffHarnessControls;
    const mount = async (key: number) => {
      await act(async () => root.render(<HandoffHarness key={key} controls={controls} applyPendingHandoff={vi.fn()} />));
      await flush();
    };
    await mount(1);
    await mount(2);
    expect(mocks.holdSuperAgentHandoff).toHaveBeenCalledTimes(2);
    expect(mocks.holdSuperAgentHandoff).toHaveBeenLastCalledWith(expect.objectContaining({
      autoSend: false, prompt: 'original', attachments: [uploaded],
    }));
    expect(mocks.deleteLandingHomeHandoff).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1].body)).toMatchObject({ reason_code: 'unknown', operation_ref: rollout.operationRef });
    await controls.onSent?.(id);
    expect(mocks.deleteLandingHomeHandoff).toHaveBeenCalledExactlyOnceWith(id);
    safeSessionStorage()?.clear();
    mocks.readLandingHomeHandoff.mockResolvedValue(null);
    mocks.currentHref = url + id;
    await mount(3);
    expect(send).toHaveBeenCalledTimes(1);
    mocks.currentHref = url + 'never-existed';
    await mount(4);
    expect(send).toHaveBeenCalledTimes(2);
    expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({ reason_code: 'not_found', operation_ref: null });
  });

  it.each(['retry', 'manual', 'landing regression edits', 'cleared', 'full tray'])('keeps only pending file work on %s', async scenario => {
    const id = 'h-model-1';
    const record = { id, createdAt: Date.now(), ownerKind: 'authenticated', ownerAccountId: 'first', rolloutAutoSend: true,
      prompt: 'original', files: [new File(['a'], 'first'), new File(['b'], 'second')], media: {} };
    const uploaded = { id: 'done', kind: 'file', title: 'second' };
    const retried = { id: 'retry', kind: 'file', title: 'first' };
    mocks.readLandingHomeHandoff.mockResolvedValue(record);
    mocks.claimLandingHomeHandoff.mockResolvedValue({ status: 'claimed', record, canAutoSend: false, uploads: [null, uploaded] });
    mocks.readHostedAccountSummary.mockResolvedValue({ state: 'signed-in', userId: 'studio-user', appUserId: 'first', activeWorkspace: { id: 'space' } });
    if (scenario !== 'retry') mocks.uploadSuperAgentFile.mockRejectedValueOnce(new Error('retry'));
    else mocks.uploadSuperAgentFile.mockResolvedValue(retried);
    const controls = {} as HandoffHarnessControls;
    await act(async () => { root.render(<HandoffHarness controls={controls} applyPendingHandoff={vi.fn()} />); });
    await flush();
    if (scenario === 'landing regression edits' || scenario === 'cleared' || scenario === 'full tray') {
      const added = { id: 'new', kind: 'file' as const, title: 'third' };
      const prompt = scenario === 'cleared' ? '' : 'edited';
      const attachments = scenario === 'full tray' ? Array.from({ length: 30 }, (_, i) => ({ ...added, id: String(i) }))
        : scenario === 'cleared' ? [] : [added];
      controls.onEdit?.({ requestId: id, prompt, attachments, busy: false, occupied: !!prompt });
      mocks.uploadSuperAgentFile.mockResolvedValueOnce(retried);
      await act(async () => { root.render(<HandoffHarness key="reload" controls={controls} applyPendingHandoff={vi.fn()} />); });
      await flush();
      expect(mocks.holdSuperAgentHandoff.mock.lastCall?.[0]).toMatchObject({
        prompt, attachments: [...attachments, retried], autoSend: false,
      });
      return;
    }
    expect(mocks.uploadSuperAgentFile).toHaveBeenCalledExactlyOnceWith(record.files[0]);
    expect(mocks.holdSuperAgentHandoff).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      autoSend: false, attachments: scenario === 'manual' ? [uploaded] : [retried, uploaded],
    }));
    if (scenario === 'manual') {
      await controls.onSent?.('unrelated');
      expect(mocks.deleteLandingHomeHandoff).not.toHaveBeenCalled();
      await controls.onSent?.(id);
      await controls.onSent?.(id);
      expect(mocks.deleteLandingHomeHandoff).toHaveBeenCalledExactlyOnceWith(id);
      expect(mocks.currentHref).not.toContain('home_handoff');
    }
  });
});
