// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from '../../../shared/api-paths';
import {
  DEFAULT_PERSONAL_AGENT_PERSONA,
  type PersonalAgentStateSnapshot,
} from '../../../shared/personal-agent';
import { I18nProvider } from '../i18n/I18n';
import {
  dispatchCloudSignOutAccountChanged,
  setCachedCloudDisklessMode,
  setCloudAuthHint,
} from '../utils/cloudRuntime';
import {
  markHostedAccountSignedOut,
  resetAccountSummaryCacheForTest,
  syncHostedAccountAfterSignIn,
} from './AccountSettings';
import { PersonalAgentPanel } from './PersonalAgentPanel';
import { clearPrivateSwrCache, dispatchPrivateAccountChanged, setPrivateSwrIdentity } from './swrCache';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type RecordedFetchCall = {
  url: string;
  method: string;
  rawBody: BodyInit | null | undefined;
  body: Record<string, unknown> | undefined;
};

function makeSnapshot(): PersonalAgentStateSnapshot {
  const now = '2026-04-01T10:00:00.000Z';
  return {
    profile: {
      name: 'Odi',
      persona: 'Proactive creative collaborator.',
      activeWorkerChatId: 'chat_active_1',
      proactivePushEnabled: true,
      paused: false,
      compactedDigest: null,
      compactedThroughMessageId: null,
      compactedMessageCount: 0,
      compactionCount: 0,
      lastCompactedAt: null,
      updatedAt: now,
    },
    messages: [
      {
        id: 'msg_1',
        role: 'assistant',
        text: 'Welcome to Odi cloud workspace.',
        source: { kind: 'web' },
        proactive: false,
        createdAt: now,
      },
    ],
    memories: [
      {
        id: 'mem_1',
        scope: 'user_profile',
        key: 'style',
        content: 'Prefer concise updates',
        origin: 'auto',
        updatedAt: now,
      },
    ],
    memoryDigest: 'Prefer concise updates',
    memoryLimits: {
      userProfileMaxChars: 1200,
      workingMemoryMaxChars: 2400,
      userProfileUsedChars: 22,
      workingMemoryUsedChars: 0,
    },
    sessions: [
      {
        chatId: 'chat_active_1',
        title: 'Launch Campaign Poster',
        state: 'running',
        pendingApprovalCount: 1,
        artifactCount: 0,
        lastMessagePreview: 'Waiting for approval',
        updatedAt: now,
      },
    ],
    activities: [
      {
        id: 'act_1',
        kind: 'session',
        chatId: 'chat_active_1',
        title: 'Launch Campaign Poster',
        summary: 'Approve brand asset generation',
        status: 'waiting',
        createdAt: now,
        updatedAt: now,
      },
    ],
    schedules: [],
    briefs: [
      {
        id: 'brief_1',
        kind: 'approval',
        badge: 'Needs approval',
        title: 'Approve Launch Campaign Poster',
        body: 'Ready to run the next rendering pass.',
        chatId: 'chat_active_1',
        actionLabel: 'Open task',
        actionKind: 'open',
      },
    ],
    workspaceSummary: {
      activeSessions: 1,
      runningSessions: 1,
      totalArtifacts: 0,
      pendingApprovals: 1,
      activeSchedules: 0,
      unreadProactiveCount: 0,
    },
    contextStatus: {
      totalMessages: 1,
      archivedMessages: 0,
      activeWindowMessages: 1,
      uncompactedMessages: 1,
      compactedThroughMessageId: null,
      compactedMessageCount: 0,
      compactionCount: 0,
      lastCompactedAt: null,
      hasMoreOlderMessages: false,
      estimatedActiveTokens: 32,
      latestCompaction: null,
    },
  };
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  vi.useRealTimers();
  act(() => root.unmount());
  container.remove();
  document.head
    .querySelectorAll('meta[name="openmotion-runtime"], meta[name="openmotion-auth"]')
    .forEach((el) => el.remove());
  setCachedCloudDisklessMode(null);
  setCloudAuthHint(null);
  resetAccountSummaryCacheForTest();
  clearPrivateSwrCache();
  vi.restoreAllMocks();
});

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('PersonalAgentPanel pure-cloud UI and locale forwarding', () => {
  it('shows the Odi avatar on the first reply of a group and dismisses a nested popup before the drawer', async () => {
    const snapshot = makeSnapshot();
    snapshot.messages.push({ ...snapshot.messages[0]!, id: 'followup', text: 'One more thing.' });
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(snapshot)));
    await act(async () => {
      root.render(<I18nProvider initialLocale="zh-CN"><PersonalAgentPanel channels={[]} /></I18nProvider>);
    });
    await flushMicrotasks();
    const slots = container.querySelectorAll('.om-pa-msg-avatar-slot');
    expect(Array.from(slots, slot => slot.childElementCount)).toEqual([1, 0]);

    await act(async () => container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button')!.click());
    await act(async () => container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab')[2]!.click());
    const filter = container.querySelector<HTMLElement>('.om-pa-archive-search-controls [role="combobox"]')!;
    const escape = () => { filter.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); };
    filter.setAttribute('data-popup-open', '');
    await act(async () => escape());
    expect(filter.isConnected).toBe(true);
    filter.removeAttribute('data-popup-open');
    await act(async () => escape());
    expect(filter.isConnected).toBe(false);
  });

  it('names the destination and only deletes a saved memory after confirmation', async () => {
    const snapshot = makeSnapshot();
    snapshot.sessions[0]!.intent = 'design';
    const deletes: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        deletes.push(String(input));
        return jsonResponse({ ...snapshot, memories: [] });
      }
      return jsonResponse(snapshot);
    }));
    await act(async () => {
      root.render(<I18nProvider initialLocale="zh-CN"><PersonalAgentPanel channels={[]} /></I18nProvider>);
    });
    await flushMicrotasks();
    expect(container.querySelector('.om-pa-status-pill-open')?.textContent).toContain('在设计中打开');
    await act(async () => container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button')!.click());
    await act(async () => container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab')[2]!.click());
    const remove = container.querySelector<HTMLButtonElement>('.om-pa-memory-item button')!;
    const action = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-slot="modal-footer"] button'))
      .find(button => button.textContent === label)!;
    await act(async () => remove.click());
    expect(document.querySelector('[data-slot="modal-panel"]')?.textContent).toContain(snapshot.memories[0]!.content);
    await act(async () => action('取消').click());
    expect(deletes).toHaveLength(0);
    await act(async () => remove.click());
    await act(async () => action('删除').click());
    await flushMicrotasks();
    expect(deletes).toHaveLength(1);
    expect(deletes[0]).toContain('/personal-agent/memories/mem_1');
    expect(container.querySelector('.om-pa-memory-item')).toBeNull();
  });

  it('renders cloud-only UI without LLM API key inputs or legacy channel copy, and forwards locale on chat and all mutating endpoints', async () => {
    const calls: RecordedFetchCall[] = [];
    const snapshot = makeSnapshot();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const body =
          typeof init?.body === 'string' && init.body.length > 0
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        calls.push({ url, method, rawBody: init?.body, body });

        if (url.includes(apiUrl('personal-agent/turns')) && method === 'POST') {
          return jsonResponse({
            reply: {
              id: 'msg_2',
              role: 'assistant',
              text: 'Received your cloud prompt.',
              source: { kind: 'web' },
              proactive: false,
              createdAt: '2026-04-01T10:01:00.000Z',
            },
            state: snapshot,
          });
        }
        return jsonResponse(snapshot);
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // 1. Initial GET sends locale in query string and NO request body.
    const initialGet = calls.find((c) => c.method === 'GET' && c.url.includes(apiUrl('personal-agent')));
    expect(initialGet).toBeDefined();
    expect(initialGet!.url).toContain('locale=zh-CN');
    expect(initialGet!.rawBody).toBeUndefined();

    // Cloud hygiene: no upstream LLM API key inputs, no WeChat/QQ/Telegram copy.
    const fullText = container.textContent ?? '';
    expect(fullText.toLowerCase()).not.toContain('wechat');
    expect(fullText.toLowerCase()).not.toContain('telegram');
    expect(fullText).not.toMatch(/\bQQ\b/i);
    expect(container.querySelector('input[name*="apiKey" i], input[placeholder*="sk-" i]')).toBeNull();

    // 2. Chat turn -> POST /motion-api/personal-agent/turns forwards locale.
    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(composer).not.toBeNull();
    await act(async () => {
      setNativeValue(composer!, 'Draft a launch poster');
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('button.om-pa-send-circle');
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn!.click();
    });
    await flushMicrotasks();

    const turnCall = calls.find((c) => c.method === 'POST' && c.url.includes('/personal-agent/turns'));
    expect(turnCall).toBeDefined();
    expect(turnCall!.body).toMatchObject({ text: 'Draft a launch poster', locale: 'zh-CN' });

    // 3. Open settings modal -> Memory tab -> verify export auto-redaction notice + PUT memories forwards locale.
    const settingsBtn = container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button');
    expect(settingsBtn).not.toBeNull();
    await act(async () => {
      settingsBtn!.click();
    });
    await flushMicrotasks();
    const memoryTab = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'))[2];
    expect(memoryTab).toBeDefined();
    await act(async () => {
      memoryTab!.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('.om-pa-archive-redact-note')).not.toBeNull();

    const addMemBtn = container.querySelector<HTMLButtonElement>('.om-pa-drawer-card .om-pa-drawer-subhead button');
    expect(addMemBtn).not.toBeNull();
    await act(async () => {
      addMemBtn!.click();
    });

    const memInputs = container.querySelectorAll<HTMLInputElement>('.om-pa-memory-form input.om-pa-field-input');
    expect(memInputs.length).toBe(2);
    await act(async () => {
      setNativeValue(memInputs[0]!, 'tone');
      setNativeValue(memInputs[1]!, 'Concise Chinese');
    });
    const memForm = container.querySelector<HTMLFormElement>('.om-pa-memory-form');
    await act(async () => {
      memForm!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    const memCall = calls.find((c) => c.method === 'PUT' && c.url.includes('/personal-agent/memories'));
    expect(memCall).toBeDefined();
    expect(memCall!.body).toMatchObject({ key: 'tone', content: 'Concise Chinese', locale: 'zh-CN' });

    // 4. Drawer -> Customize tab -> toggle Proactive updates -> PATCH profile forwards locale.
    const drawerTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'));
    const customizeTab = drawerTabs[4];
    expect(customizeTab).toBeDefined();
    await act(async () => {
      customizeTab!.click();
    });
    await flushMicrotasks();

    const pauseSwitch = container.querySelector<HTMLButtonElement>('.om-pa-setting-card [role="switch"]');
    expect(pauseSwitch).not.toBeNull();
    await act(async () => {
      pauseSwitch!.click();
    });
    await flushMicrotasks();

    const profileCall = calls.find((c) => c.method === 'PATCH' && c.url.includes('/personal-agent/profile'));
    expect(profileCall).toBeDefined();
    expect(profileCall!.body).toMatchObject({ proactivePushEnabled: false, locale: 'zh-CN' });
    expect(profileCall!.body).not.toHaveProperty('paused');

    // 5. Drawer -> Activity tab -> approve session action -> POST sessions/:chatId/action forwards locale.
    const activityTab = drawerTabs[0];
    await act(async () => {
      activityTab!.click();
    });
    await flushMicrotasks();

    const approveActionBtn = container.querySelector<HTMLButtonElement>(
      '.om-pa-activity-urgent button[data-tone="primary"]',
    );
    expect(approveActionBtn).not.toBeNull();
    await act(async () => {
      approveActionBtn!.click();
    });
    await flushMicrotasks();

    const sessionActionCall = calls.find(
      (c) => c.method === 'POST' && c.url.includes('/personal-agent/sessions/chat_active_1/action'),
    );
    expect(sessionActionCall).toBeDefined();
    expect(sessionActionCall!.body).toMatchObject({ action: 'approve', locale: 'zh-CN' });

    // 6. Switch to Follow up (schedules) tab inside the Odi modal -> verify cloud Phase 2 read-only notice & POST schedules forwards locale.
    const schedulesTab = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'))[3];
    expect(schedulesTab).toBeDefined();
    await act(async () => {
      schedulesTab!.click();
    });
    await flushMicrotasks();

    // Cloud Phase 2 read-only automation notice is rendered.
    expect(container.querySelector('.om-pa-cloud-notice')).not.toBeNull();

    const newFollowupBtn = container.querySelector<HTMLButtonElement>('.om-pa-banner-cta');
    expect(newFollowupBtn).not.toBeNull();
    await act(async () => {
      newFollowupBtn!.click();
    });
    const schedTitle = container.querySelector<HTMLInputElement>('.om-pa-sched-sheet input.om-pa-field-input');
    const schedPrompt = container.querySelector<HTMLTextAreaElement>('.om-pa-sched-sheet textarea.om-pa-sched-textarea');
    expect(schedTitle).not.toBeNull();
    expect(schedPrompt).not.toBeNull();
    await act(async () => {
      setNativeValue(schedTitle!, 'Daily status check');
      setNativeValue(schedPrompt!, 'Summarize active tasks');
    });
    const schedForm = container.querySelector<HTMLFormElement>('.om-pa-sched-sheet');
    await act(async () => {
      schedForm!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();

    const scheduleCall = calls.find((c) => c.method === 'POST' && c.url.includes('/personal-agent/schedules'));
    expect(scheduleCall).toBeDefined();
    expect(scheduleCall!.body).toMatchObject({ title: 'Daily status check', locale: 'zh-CN' });
  });

  it('does not classify upstream billing/LLM 401 errors as expired user session (OPEND-8732)', async () => {
    const { classifyAuthHttpError } = await import('./authRecoveryStore');
    expect(classifyAuthHttpError(401, {
      code: 'UNAUTHORIZED',
      errorCode: 'auth_required',
      error: 'Billing preflight rejected',
      details: { billingGate: 'amr_preflight', errorCode: 'BILLING_SERVICE_UNAUTHENTICATED' },
    })).toBeNull();
    expect(classifyAuthHttpError(401, {
      code: 'UNAUTHORIZED',
      errorCode: 'auth_required',
      error: 'Invalid internal token',
      details: { errorCode: 'CLOUD_MODEL_AUTH_FAILED' },
    })).toBeNull();
    expect(classifyAuthHttpError(401, {
      code: 'UNAUTHORIZED',
      errorCode: 'auth_required',
      error: 'Authentication required',
    })).toMatchObject({ kind: 'auth_required', status: 401 });
  });

  it('localizes recommended schedules, stock Odi persona, and platform labels in zh-CN while preserving custom persona', async () => {
    const stockSnap = makeSnapshot();
    stockSnap.profile.persona = DEFAULT_PERSONAL_AGENT_PERSONA;
    stockSnap.schedules = [
      {
        id: 'sched_preset_1',
        presetId: 'daily_creative_brief',
        title: 'Daily creative digest',
        description: 'Summarize active Work Agent progress, outputs, and pending approvals each morning.',
        prompt: 'Summarize my active Work Agent sessions.',
        kind: 'briefing',
        cadence: 'daily',
        scheduleLabel: 'Every day · 09:00',
        status: 'active',
        runCount: 0,
        createdAt: '2026-04-01T10:00:00.000Z',
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(stockSnap), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <PersonalAgentPanel />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // Open Follow up (schedules) tab inside Odi modal -> check active preset schedule & suggested presets in zh-CN.
    const openModalBtn = container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button');
    expect(openModalBtn).not.toBeNull();
    await act(async () => {
      openModalBtn!.click();
    });
    await flushMicrotasks();
    const modalTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'));
    await act(async () => {
      modalTabs[3]!.click();
    });
    await flushMicrotasks();

    // Active tab shows localized preset title & schedule label.
    expect(container.textContent).toContain('每日创意简报');
    expect(container.textContent).toContain('每天 · 09:00');
    expect(container.textContent).not.toContain('Daily creative digest');
    expect(container.textContent).not.toContain('Every day · 09:00');

    // Switch to Suggested tab -> all 4 presets localized.
    const suggestedTab = container.querySelector<HTMLButtonElement>('.om-pa-filter-pill');
    await act(async () => {
      suggestedTab!.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('每日创意简报');
    expect(container.textContent).toContain('每周创意灵感');
    expect(container.textContent).toContain('未完成草稿跟进');
    expect(container.textContent).toContain('审批与发布提醒');
    expect(container.textContent).toContain('每周一 · 10:00');
    expect(container.textContent).toContain('每天 · 18:00');
    expect(container.textContent).not.toContain('Weekly creative sparks');
    expect(container.textContent).not.toContain('Unfinished draft follow-up');
    expect(container.textContent).not.toContain('Approval & publish watch');
    expect(container.textContent).not.toContain('Every Monday · 10:00');

    // Switch to Customize tab inside the open modal -> stock persona & Feishu / Lark label render in zh-CN.
    const drawerTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'));
    await act(async () => {
      drawerTabs[4]!.click();
    });
    await flushMicrotasks();

    const personaProse = container.querySelector('.om-pa-persona-prose')?.textContent ?? '';
    expect(personaProse).toContain('我是 Odi');
    expect(personaProse).toContain('飞书 / Lark');
    expect(personaProse).not.toContain("I'm Odi, the Personal AI Creative Agent");
    expect(container.textContent).toContain('飞书 / Lark');
    expect(container.textContent).not.toContain('Feishu / Lark');
  });

  it('guards stock persona no-op save, preserves custom persona and custom schedules, and supports zh-CN activity search', async () => {
    const calls: RecordedFetchCall[] = [];
    const snap = makeSnapshot();
    snap.profile.persona = DEFAULT_PERSONAL_AGENT_PERSONA;
    snap.schedules = [
      {
        id: 'sched_preset_1',
        presetId: 'daily_creative_brief',
        title: 'Daily creative digest',
        description: 'Summarize active Work Agent progress, outputs, and pending approvals each morning.',
        prompt: 'Summarize my active Work Agent sessions.',
        kind: 'briefing',
        cadence: 'daily',
        scheduleLabel: 'Every day · 09:00',
        status: 'active',
        runCount: 0,
        createdAt: '2026-04-01T10:00:00.000Z',
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
      {
        id: 'sched_custom_1',
        title: 'Weekly creative sparks',
        description: 'Custom user note that must stay untouched.',
        prompt: 'Custom user prompt',
        kind: 'briefing',
        cadence: 'daily',
        scheduleLabel: 'Every Monday · 10:00',
        status: 'active',
        runCount: 0,
        createdAt: '2026-04-01T10:00:00.000Z',
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
    ];
    snap.activities = [
      {
        id: 'act_sched_preset',
        kind: 'schedule',
        title: 'Scheduled: Daily creative digest',
        summary: 'Every day · 09:00',
        status: 'completed',
        createdAt: '2026-04-01T10:00:00.000Z',
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
      {
        id: 'act_sched_custom',
        kind: 'schedule',
        title: 'Scheduled: Weekly creative sparks',
        summary: 'Every Monday · 10:00',
        status: 'completed',
        createdAt: '2026-04-01T09:50:00.000Z',
        updatedAt: '2026-04-01T09:50:00.000Z',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        const rawBody = init?.body;
        let body: Record<string, unknown> | undefined;
        if (typeof rawBody === 'string' && rawBody.trim()) {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        }
        calls.push({ url, method, rawBody, body });
        return new Response(JSON.stringify(snap), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <PersonalAgentPanel />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // 1. Open Customize drawer, click edit persona, save WITHOUT changing -> must NOT PATCH profile.
    const settingsBtn = container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button');
    await act(async () => {
      settingsBtn!.click();
    });
    await flushMicrotasks();
    const drawerTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'));
    await act(async () => {
      drawerTabs[4]!.click();
    });
    await flushMicrotasks();

    const editPersonaBtn = container.querySelector<HTMLButtonElement>('.om-pa-persona-card button[aria-label]');
    await act(async () => {
      editPersonaBtn!.click();
    });
    await flushMicrotasks();
    const savePersonaBtn = container.querySelector<HTMLButtonElement>('.om-pa-persona-editor .om-pa-save-btn');
    await act(async () => {
      savePersonaBtn!.click();
    });
    await flushMicrotasks();
    expect(calls.some((c) => c.method === 'PATCH' && c.url.includes('/personal-agent/profile'))).toBe(false);

    // 2. Switch to Activity tab -> preset schedule translated, custom same-title schedule preserved, zh search matches.
    await act(async () => {
      drawerTabs[0]!.click();
    });
    await flushMicrotasks();
    expect(container.textContent).toContain('已添加定时跟进：每日创意简报');
    expect(container.textContent).toContain('已添加定时跟进：Weekly creative sparks');
    expect(container.textContent).not.toContain('每周创意灵感');

    const activitySearch = container.querySelector<HTMLInputElement>('[data-panel-search-input]');
    expect(activitySearch).not.toBeNull();
    await act(async () => {
      setNativeValue(activitySearch!, '每日创意简报');
    });
    await flushMicrotasks();
    expect(container.textContent).toContain('已添加定时跟进：每日创意简报');
    expect(container.textContent).not.toContain('Weekly creative sparks');

    // 3. Re-render with custom persona -> must preserve custom text verbatim in zh-CN.
    snap.profile.persona = 'Custom director persona in English.';
    await act(async () => {
      root.unmount();
      root = createRoot(container);
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <PersonalAgentPanel />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button')!.click();
    });
    await flushMicrotasks();
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'))[4]!.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('.om-pa-persona-prose')?.textContent).toBe('Custom director persona in English.');
  });

  it('shows error toast for upstream service 401 on turn send without flipping to authRequired', async () => {
    const snapshot = makeSnapshot();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes(apiUrl('personal-agent/turns')) && method === 'POST') {
          return jsonResponse(
            {
              code: 'UNAUTHORIZED',
              errorCode: 'auth_required',
              error: 'Billing preflight rejected',
              details: { billingGate: 'amr_preflight', errorCode: 'BILLING_SERVICE_UNAUTHENTICATED' },
            },
            401,
          );
        }
        return jsonResponse(snapshot);
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(composer).not.toBeNull();
    await act(async () => {
      setNativeValue(composer!, 'Trigger billing 401');
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('button.om-pa-send-circle');
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn!.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('.om-pa-error-bar')).toBeNull();
    expect(container.querySelector('.om-pa-identity-meta')?.textContent).not.toContain('Sign in required');
    const toastAlert = document.querySelector('[role="alert"]');
    expect(toastAlert).not.toBeNull();
    expect(toastAlert?.textContent).toContain('Action not completed. Please try again.');
  });

  it('flips to authRequired on genuine user session 401 when sending a turn', async () => {
    const snapshot = makeSnapshot();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes(apiUrl('personal-agent/turns')) && method === 'POST') {
          return jsonResponse(
            {
              code: 'UNAUTHORIZED',
              errorCode: 'auth_required',
              error: 'Authentication required',
            },
            401,
          );
        }
        return jsonResponse(snapshot);
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(composer).not.toBeNull();
    await act(async () => {
      setNativeValue(composer!, 'Trigger session 401');
    });
    const sendBtn = container.querySelector<HTMLButtonElement>('button.om-pa-send-circle');
    expect(sendBtn).not.toBeNull();
    await act(async () => {
      sendBtn!.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('.om-pa-identity-meta')?.textContent).toContain('Sign in required');
  });

  it('hides the Proactive updates toggle in cloud-diskless mode (OPEND-8912)', async () => {
    setCachedCloudDisklessMode(true);
    const snapshot = makeSnapshot();
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(snapshot)));

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const openSettingsBtn = container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button');
    expect(openSettingsBtn).not.toBeNull();
    await act(async () => {
      openSettingsBtn!.click();
    });
    await flushMicrotasks();

    const drawerTabs = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'));
    await act(async () => {
      drawerTabs[4]!.click();
    });
    await flushMicrotasks();

    expect(container.querySelector('.om-pa-setting-card [role="switch"]')).toBeNull();
    expect(container.textContent).not.toContain('Proactive updates');
  });

  it('provides an explicit Sign in action and disables unauthenticated turn submission when signed out (OPEND-8908)', async () => {
    const calls: RecordedFetchCall[] = [];
    const onSignIn = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        calls.push({ url, method, rawBody: init?.body, body: undefined });
        return jsonResponse(
          {
            code: 'UNAUTHORIZED',
            errorCode: 'auth_required',
            error: 'Authentication required',
          },
          401,
        );
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} onSignIn={onSignIn} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const errorBar = container.querySelector('.om-pa-error-bar');
    expect(errorBar?.textContent).toContain('Sign in to use your Personal Agent.');
    const signInBannerBtn = errorBar?.querySelector<HTMLButtonElement>('.om-pa-action-btn');
    expect(signInBannerBtn?.textContent).toContain('Sign in');
    expect(container.querySelector('.om-pa-channel-banner')).toBeNull();

    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(composer?.disabled).toBe(true);

    await act(async () => {
      signInBannerBtn!.click();
    });
    expect(onSignIn).toHaveBeenCalledTimes(1);

    const platformBtn = container.querySelector<HTMLButtonElement>('.om-pa-im-platform-btn');
    expect(platformBtn).not.toBeNull();
    await act(async () => {
      platformBtn!.click();
    });
    expect(onSignIn).toHaveBeenCalledTimes(2);

    const sendBtn = container.querySelector<HTMLButtonElement>('button.om-pa-send-circle');
    expect(sendBtn).not.toBeNull();
    expect(sendBtn!.disabled).toBe(false);
    await act(async () => {
      sendBtn!.click();
    });
    expect(onSignIn).toHaveBeenCalledTimes(3);

    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('suppresses command palette after a 401 session expiry restores a slash draft and prevents extra POSTs', async () => {
    const calls: RecordedFetchCall[] = [];
    const snapshot = makeSnapshot();
    const onSignIn = vi.fn();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        calls.push({ url, method, rawBody: init?.body, body: undefined });
        if (url.includes(apiUrl('personal-agent/turns')) && method === 'POST') {
          return jsonResponse(
            {
              code: 'UNAUTHORIZED',
              errorCode: 'auth_required',
              error: 'Authentication required',
            },
            401,
          );
        }
        return jsonResponse(snapshot);
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} onSignIn={onSignIn} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea')!;
    await act(async () => {
      setNativeValue(composer, '/new');
      composer.setSelectionRange(4, 4);
      composer.dispatchEvent(new Event('click', { bubbles: true }));
    });
    await flushMicrotasks();
    expect(container.querySelector('.om-pa-slash-menu')).not.toBeNull();

    // Submit /new via send button -> backend returns 401 and restores /new into composerText.
    const sendBtn = container.querySelector<HTMLButtonElement>('button.om-pa-send-circle')!;
    await act(async () => {
      sendBtn.click();
    });
    await flushMicrotasks();

    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(container.querySelector('.om-pa-error-bar')?.textContent).toContain('Sign in to use your Personal Agent.');
    expect(composer.disabled).toBe(true);
    expect(composer.value).toBe('/new');
    expect(container.querySelector('.om-pa-slash-menu')).toBeNull();

    // Clicking send again routes to sign-in instead of firing another POST.
    await act(async () => {
      sendBtn.click();
    });
    expect(onSignIn).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('keeps legacy paused profiles resumable in both local and cloud-diskless modes', async () => {
    const calls: RecordedFetchCall[] = [];
    const pausedSnapshot = makeSnapshot();
    pausedSnapshot.profile.paused = true;
    pausedSnapshot.profile.proactivePushEnabled = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const body =
          typeof init?.body === 'string' && init.body.length > 0
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : undefined;
        calls.push({ url, method, rawBody: init?.body, body });
        return jsonResponse({
          ...pausedSnapshot,
          profile: {
            ...pausedSnapshot.profile,
            paused: body?.paused === false ? false : pausedSnapshot.profile.paused,
            proactivePushEnabled:
              typeof body?.proactivePushEnabled === 'boolean'
                ? body.proactivePushEnabled
                : pausedSnapshot.profile.proactivePushEnabled,
          },
        });
      }),
    );

    // 1. Non-cloud mode: toggle reflects OFF when paused: true, enabling clears paused: false.
    setCachedCloudDisklessMode(false);
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button')!.click();
    });
    await flushMicrotasks();
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'))[4]!.click();
    });
    await flushMicrotasks();

    const toggle = container.querySelector<HTMLButtonElement>('.om-pa-setting-card [role="switch"]');
    expect(toggle?.getAttribute('aria-checked')).toBe('false');
    await act(async () => {
      toggle!.click();
    });
    await flushMicrotasks();

    const togglePatch = calls.find((c) => c.method === 'PATCH' && c.url.includes('/personal-agent/profile'));
    expect(togglePatch?.body).toMatchObject({ proactivePushEnabled: true, paused: false });

    // 2. Cloud-diskless mode (toggle hidden): explicit Resume button clears paused: false.
    calls.length = 0;
    await act(async () => {
      root.unmount();
    });
    setCachedCloudDisklessMode(true);
    await act(async () => {
      root = createRoot(container);
      root.render(
        <I18nProvider initialLocale="en">
          <PersonalAgentPanel channels={[]} />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button')!.click();
    });
    await flushMicrotasks();
    await act(async () => {
      Array.from(container.querySelectorAll<HTMLButtonElement>('.om-pa-drawer-tab'))[4]!.click();
    });
    await flushMicrotasks();

    const resumeBtn = container.querySelector<HTMLButtonElement>('[data-paused-card="true"] .om-pa-action-btn');
    expect(resumeBtn?.textContent).toContain('Resume');
    await act(async () => {
      resumeBtn!.click();
    });
    await flushMicrotasks();

    const resumePatch = calls.find((c) => c.method === 'PATCH' && c.url.includes('/personal-agent/profile'));
    expect(resumePatch?.body).toMatchObject({ paused: false });
  });

  it('makes zero /motion-api/personal-agent calls for cloud guests, prevents composer hydration flicker, and clears timers on sign-out or unmount', async () => {
    vi.useFakeTimers();
    const mountMeta = (name: string, content: string) =>
      document.head.append(Object.assign(document.createElement('meta'), { name, content }));
    mountMeta('openmotion-runtime', 'cloud-diskless');
    mountMeta('openmotion-auth', 'guest');

    const calls: RecordedFetchCall[] = [];
    const snapshot = makeSnapshot();
    let signedIn = false;
    const odiCalls = () => calls.filter((c) => c.url.includes(apiUrl('personal-agent')));

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: (init?.method ?? 'GET').toUpperCase(), rawBody: init?.body, body: undefined });
      if (url.includes(apiUrl('account/summary'))) {
        return jsonResponse(signedIn ? {
          authenticated: true, authMode: 'oidc',
          user: { id: 'user_1', email: 'odi@example.test', displayName: 'Odi User' },
          activeWorkspace: { id: 'ws_1', slug: 'ws-1', name: 'Workspace', role: 'owner' },
        } : { authenticated: false, authMode: 'oidc' });
      }
      if (!signedIn) return jsonResponse({ code: 'UNAUTHORIZED', errorCode: 'auth_required', error: 'Authentication required' }, 401);
      return jsonResponse(snapshot);
    }));

    // 1. Cold guest mount: locked on first paint (no rotating prompt flicker), 0 API calls across timers + stray event.
    await act(async () => { root.render(<I18nProvider initialLocale="zh-CN"><PersonalAgentPanel channels={[]} /></I18nProvider>); });
    const composer = () => container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(composer()?.disabled).toBe(true);
    expect(composer()?.placeholder).not.toMatch(/按回车填入|Enter to fill/);
    expect(container.querySelector('.om-pa-error-bar')).not.toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); dispatchPrivateAccountChanged(false); await vi.advanceTimersByTimeAsync(10_000); });
    expect(odiCalls()).toHaveLength(0);

    // 2. Sign in -> single personal-agent GET unlocks composer.
    signedIn = true;
    await act(async () => { expect((await syncHostedAccountAfterSignIn())?.state).toBe('signed-in'); dispatchPrivateAccountChanged(false); });
    await flushMicrotasks();
    expect(odiCalls()).toHaveLength(1);
    expect(composer()?.disabled).toBe(false);

    // 3. Explicit sign-out -> stops polling and makes 0 extra calls.
    signedIn = false;
    const afterSignInCount = odiCalls().length;
    await act(async () => { markHostedAccountSignedOut(); dispatchCloudSignOutAccountChanged(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(odiCalls()).toHaveLength(afterSignInCount);
    expect(composer()?.disabled).toBe(true);

    // 4. Re-sign-in then unmount (leaving /odi) -> clears polling timers cleanly.
    signedIn = true;
    await act(async () => { await syncHostedAccountAfterSignIn(); dispatchPrivateAccountChanged(false); });
    await flushMicrotasks();
    const beforeUnmount = odiCalls().length;
    await act(async () => { root.unmount(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(odiCalls()).toHaveLength(beforeUnmount);
  });

  it('defers /motion-api/personal-agent fetches and locks composer placeholder while cloud auth is hydrating', async () => {
    document.head.append(
      Object.assign(document.createElement('meta'), { name: 'openmotion-runtime', content: 'cloud-diskless' }),
      Object.assign(document.createElement('meta'), { name: 'openmotion-auth', content: 'unknown' }),
    );
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      calls.push(String(input));
      return jsonResponse({ code: 'UNAUTHORIZED', errorCode: 'auth_required', error: 'Authentication required' }, 401);
    }));

    await act(async () => { root.render(<I18nProvider initialLocale="zh-CN"><PersonalAgentPanel channels={[]} /></I18nProvider>); });
    await flushMicrotasks();
    const composer = container.querySelector<HTMLTextAreaElement>('.om-pa-composer textarea');
    expect(calls.filter((u) => u.includes(apiUrl('personal-agent')))).toHaveLength(0);
    expect(composer?.disabled).toBe(true);
    expect(composer?.placeholder).not.toMatch(/按回车填入|Enter to fill/);

    await act(async () => { setCloudAuthHint('guest'); });
    await flushMicrotasks();
    expect(calls.filter((u) => u.includes(apiUrl('personal-agent')))).toHaveLength(0);
    expect(container.querySelector('.om-pa-error-bar')).not.toBeNull();
    expect(composer?.disabled).toBe(true);
  });

  it('clears stale Odi state and reloads fresh workspace data immediately on workspace switch (OPEND-9153)', async () => {
    let activeWorkspaceId = 'ws_alpha';
    const snapAlpha = makeSnapshot();
    snapAlpha.profile.name = 'Alpha Odi';
    snapAlpha.messages = [
      {
        id: 'm_alpha_1',
        role: 'assistant',
        text: 'Alpha workspace greeting from Odi.',
        source: 'web',
        createdAt: '2026-04-01T10:00:00.000Z',
      },
    ];
    const snapBeta = makeSnapshot();
    snapBeta.profile.name = 'Beta Odi';
    snapBeta.messages = [
      {
        id: 'm_beta_1',
        role: 'assistant',
        text: 'Beta workspace clean slate.',
        source: 'web',
        createdAt: '2026-04-01T10:05:00.000Z',
      },
    ];

    setPrivateSwrIdentity({ userId: 'user_1', workspaceId: 'ws_alpha' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse(activeWorkspaceId === 'ws_alpha' ? snapAlpha : snapBeta)),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="zh-CN">
          <PersonalAgentPanel />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();
    expect(container.textContent).toContain('Alpha workspace greeting from Odi.');

    // Open drawer in ws_alpha, then switch workspace -> drawer closes and Beta Odi loads cleanly
    const drawerTrigger = container.querySelector<HTMLButtonElement>('.om-pa-drawer-trigger-wrap button');
    await act(async () => {
      drawerTrigger?.click();
    });
    await flushMicrotasks();
    expect(container.querySelector('.om-pa-drawer-tab')).not.toBeNull();

    activeWorkspaceId = 'ws_beta';
    await act(async () => {
      setPrivateSwrIdentity({ userId: 'user_1', workspaceId: 'ws_beta' });
      dispatchPrivateAccountChanged(false);
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('Beta workspace clean slate.');
    expect(container.textContent).not.toContain('Alpha workspace greeting from Odi.');
    expect(container.querySelector('.om-pa-drawer-tab')).toBeNull();
    setPrivateSwrIdentity(null);
  });

});
