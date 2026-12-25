// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AssetChat } from '../../../shared/asset-chat';
import type { GenerationJob } from '../../../shared/gateway';
import { AssetConversation } from './AssetConversation';
import { resetGenerationWaitUpsellDismissal } from './monetization/GenerationWaitUpsellBar';
const { request, reportEntitlementGateView, trackV2ElementViewedWithEntryId } = vi.hoisted(() => ({
  request: vi.fn(),
  reportEntitlementGateView: vi.fn(),
  trackV2ElementViewedWithEntryId: vi.fn((p: { entry_id?: string }) => ({ status: 'queued' as const, entryId: p.entry_id })),
}));
vi.mock('./gatewayClient', () => ({ gatewayRequest: request }));
vi.mock('./AccountSettings', async () => {
  const actual = await vi.importActual<typeof import('./AccountSettings')>('./AccountSettings');
  return { ...actual, useAccountSummary: () => ({ account: { state: 'signed-in', plan: 'free', billingUnavailable: false }, refresh: vi.fn() }) };
});
vi.mock('./pageTracking', async () => {
  const actual = await vi.importActual<typeof import('./pageTracking')>('./pageTracking');
  return { ...actual, reportEntitlementGateView };
});
vi.mock('./trackingV2', async () => {
  const actual = await vi.importActual<typeof import('./trackingV2')>('./trackingV2');
  return { ...actual, trackV2ElementViewedWithEntryId };
});
vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (text: string) => text }) }));
vi.mock('./useLocalAgents', () => ({ useLocalAgents: () => ({ data: { agents: [{ id: 'codex', installed: true, auth: 'signed-in', models: [] }] } }), openAgentSettings: vi.fn() }));
vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({ openConnections: vi.fn() }) }));
const record = (id: string): AssetChat => ({ id, title: id, state: 'idle', createdAt: 1, updatedAt: 1, messages: [{ id: 'message', role: 'assistant', text: `Reply in ${id}`, createdAt: 1 }], approvals: [] });
let root: Root, container: HTMLDivElement;
const changed = vi.fn(), started = vi.fn(), sending = vi.fn(), error = vi.fn();
const props: ComponentProps<typeof AssetConversation> = { active: true, references: [], referenceControls: null, jobs: [], onCancel: vi.fn(), onView: vi.fn(), onError: error, onChanged: changed, onStarted: started, onSending: sending };
beforeEach(() => { vi.clearAllMocks(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); });
async function render(id?: string, epoch = id) { await act(async () => root.render(<AssetConversation key={epoch} {...props} conversationId={id} />)); }
it('resumes the selected persisted conversation and never starts a turn just by opening it', async () => {
  request.mockResolvedValue({ conversation: record('chat') }); await render('chat');
  expect(container.textContent).toContain('Reply in chat');
  expect(request).toHaveBeenCalledExactlyOnceWith('assets/conversations/chat');
  expect(started).not.toHaveBeenCalled(); expect(changed).toHaveBeenCalledWith(record('chat'));
});
it('discards a late response after switching tasks and starts new tasks empty', async () => {
  let finish!: (value: { conversation: AssetChat }) => void;
  request.mockImplementation((path: string) => path.endsWith('/old') ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ conversation: record('next') }));
  await render('old'); expect(container.textContent).toContain('Loading conversation');
  expect(container.querySelector<HTMLTextAreaElement>('textarea')?.disabled).toBe(true);
  await render('next');
  await act(async () => finish({ conversation: record('old') }));
  expect(container.textContent).toContain('Reply in next'); expect(container.textContent).not.toContain('Reply in old');
  expect(changed).not.toHaveBeenCalledWith(record('old'));
  await render(undefined, 'new'); expect(container.textContent).not.toContain('Reply in next');
  expect(container.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('');
  expect(request).toHaveBeenCalledTimes(2);
});
it('replaces loading with recovery after a failure and retries the same conversation', async () => {
  request.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ conversation: record('chat') });
  await render('chat'); expect(container.textContent).toContain('Could not load conversation');
  expect(container.textContent).not.toContain('Loading conversation');
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === 'Retry')!.click());
  expect(container.textContent).toContain('Reply in chat'); expect(request).toHaveBeenCalledTimes(2);
});
it('gates GenerationWaitUpsellBar on active so hidden Agent panels neither render nor track E21', async () => {
  resetGenerationWaitUpsellDismissal();
  request.mockResolvedValue({ conversation: record('chat') });
  const runningJob: GenerationJob = {
    id: 'job-e21-chat', provider: 'opendesign', model: 'opendesign:img', label: 'Image', modality: 'image', mode: 'text-to-image',
    prompt: 'Sunset', state: 'running', createdAt: 1, updatedAt: 1, library: { conversationId: 'chat' },
  };
  await render('chat');
  reportEntitlementGateView.mockClear();
  trackV2ElementViewedWithEntryId.mockClear();

  // Hidden panel (active=false) with running conversation jobs must neither render nor emit E21 views.
  await act(async () => root.render(<AssetConversation key="chat" {...props} active={false} conversationId="chat" jobs={[runningJob]} />));
  expect(container.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
  expect(reportEntitlementGateView).not.toHaveBeenCalled();
  expect(trackV2ElementViewedWithEntryId).not.toHaveBeenCalled();

  // Visible panel (active=true) renders E21 and tracks exposure once.
  await act(async () => root.render(<AssetConversation key="chat" {...props} active={true} conversationId="chat" jobs={[runningJob]} />));
  expect(container.querySelector('[data-testid="e21-wait-upsell-bar"]')).not.toBeNull();
  expect(reportEntitlementGateView).toHaveBeenCalledTimes(1);
  expect(trackV2ElementViewedWithEntryId).toHaveBeenCalledTimes(1);

  // Switching back to hidden unmounts E21 cleanly.
  await act(async () => root.render(<AssetConversation key="chat" {...props} active={false} conversationId="chat" jobs={[runningJob]} />));
  expect(container.querySelector('[data-testid="e21-wait-upsell-bar"]')).toBeNull();
});
