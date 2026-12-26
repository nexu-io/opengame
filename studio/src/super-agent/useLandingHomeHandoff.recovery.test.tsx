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
        rolloutAutoSend: auto, prompt, media: {} };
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
});
