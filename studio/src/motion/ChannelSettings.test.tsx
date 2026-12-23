// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiUrl } from '../../../shared/api-paths';
import type { ChannelPairingRecord, ChannelSummary } from '../../../shared/channels';
import { I18nProvider } from '../i18n/I18n';
import { ChannelSettings } from './ChannelSettings';
import { resetChannelSetupGuideCacheForTests } from './channels/ChannelSetupGuide';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

type RecordedFetchCall = {
  url: string;
  method: string;
  body: unknown;
};

function makeChannel(overrides: Partial<ChannelSummary> = {}): ChannelSummary {
  return {
    id: 'ch_feishu_1',
    workspaceId: 'ws_1',
    ownerId: 'user_1',
    platform: 'feishu',
    name: 'Feishu Workspace Bot',
    enabled: true,
    transport: 'feishu_ws',
    config: {
      domain: 'feishu',
      accessPolicy: 'pairing',
      allowedSenders: [],
      groupRequireMention: true,
      paidGenerationPolicy: 'auto',
      allowWebDeploy: true,
      requireDeployApproval: false,
    },
    credentials: {
      configuredFields: ['appId', 'appSecret'],
      hints: { appId: 'cli_a1***99', appSecret: 'sec_***42' },
    },
    hasWebhookSecret: false,
    webhookUrl: '',
    botIdentity: {
      botId: 'bot_1',
      botName: 'Odi Feishu Bot',
      teamName: 'OpenDesign Cloud',
    },
    status: 'connected',
    lastError: null,
    lastConnectedAt: '2026-04-01T10:00:00.000Z',
    lastEventAt: '2026-04-01T10:05:00.000Z',
    createdAt: '2026-04-01T09:00:00.000Z',
    updatedAt: '2026-04-01T10:05:00.000Z',
    ...overrides,
  };
}

function makePairing(overrides: Partial<ChannelPairingRecord> = {}): ChannelPairingRecord {
  return {
    id: 'pair_1',
    channelId: 'ch_feishu_1',
    kind: 'pairing_request',
    code: 'PAIR-7788',
    externalSenderId: 'ou_sender_1',
    externalSenderName: 'Alice Chen',
    role: 'member',
    status: 'pending',
    expiresAt: '2026-04-02T10:00:00.000Z',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
    ...overrides,
  };
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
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
  resetChannelSetupGuideCacheForTests();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe('ChannelSettings pure-cloud channel management', () => {
  it('loads channels from backend API, displays masked credentials, /claim and @Bot guidance, and excludes legacy platforms/webhooks', async () => {
    const calls: RecordedFetchCall[] = [];
    const existing = makeChannel();

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });
        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [existing] });
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    expect(calls.some((call) => call.method === 'GET' && call.url.endsWith(apiUrl('channels')))).toBe(true);

    // Displays connected channel, masked credential hints, /claim guide, and group @Bot workspace binding notice.
    const text = container.textContent ?? '';
    expect(text).toContain('Feishu Workspace Bot');
    expect(text).toContain('cli_a1***99');
    expect(text).toContain('sec_***42');
    expect(text).toContain('/claim');
    expect(text).toContain('@Bot');

    // Only 3 cloud platforms are offered in the catalog.
    const catalogPlatforms = Array.from(container.querySelectorAll('.om-channel-catalog-card')).map((node) =>
      node.getAttribute('data-platform'),
    );
    expect(catalogPlatforms).toEqual(['feishu', 'discord', 'slack']);

    // Reuses all 4 SVG icon assets (channels-hub + feishu + discord + slack).
    const imgs = Array.from(container.querySelectorAll('img.om-channel-brand-img')).map((img) =>
      img.getAttribute('src') ?? '',
    );
    expect(imgs.length).toBeGreaterThanOrEqual(4);
    expect(container.querySelector('.om-channels-hub-badge img')).not.toBeNull();

    // Strictly forbids legacy platforms and public webhook secret/URL inputs.
    expect(text.toLowerCase()).not.toContain('wechat');
    expect(text.toLowerCase()).not.toContain('wecom');
    expect(text.toLowerCase()).not.toContain('ilink');
    expect(text.toLowerCase()).not.toContain('telegram');
    expect(text).not.toMatch(/\bQQ\b/i);
    expect(container.querySelector('input[name*="webhook" i]')).toBeNull();
    expect(container.querySelector('input[name*="signingSecret" i]')).toBeNull();
    expect(container.querySelector('input[name*="verificationToken" i]')).toBeNull();
  });

  it('supports testDraft and creation for all three cloud platforms (feishu, discord, slack) via real HTTP requests', async () => {
    const calls: RecordedFetchCall[] = [];
    const storedChannels: ChannelSummary[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });

        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [...storedChannels] });
        }
        if (url.endsWith(apiUrl('channels/test')) && method === 'POST') {
          const platform = (body as { platform: string }).platform;
          return jsonResponse({
            ok: true,
            message: `Verified ${platform}`,
            botIdentity: { botName: `Bot-${platform}` },
          });
        }
        if (url.endsWith(apiUrl('channels')) && method === 'POST') {
          const payload = body as {
            platform: 'feishu' | 'discord' | 'slack';
            name: string;
            transport: 'feishu_ws' | 'discord_gateway' | 'slack_socket_mode';
            credentials: Record<string, string>;
          };
          const created = makeChannel({
            id: `ch_${payload.platform}_${storedChannels.length + 1}`,
            platform: payload.platform,
            name: payload.name,
            transport: payload.transport,
            credentials: {
              configuredFields: Object.keys(payload.credentials) as ChannelSummary['credentials']['configuredFields'],
              hints: Object.fromEntries(
                Object.keys(payload.credentials).map((key) => [key, '***masked']),
              ),
            },
          });
          storedChannels.push(created);
          return jsonResponse({ channel: created }, 201);
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const specs: Array<{
      platform: 'feishu' | 'discord' | 'slack';
      transport: string;
      fields: Record<string, string>;
    }> = [
      {
        platform: 'feishu',
        transport: 'feishu_ws',
        fields: { appId: 'cli_test_feishu_1', appSecret: 'secret_feishu_1' },
      },
      {
        platform: 'discord',
        transport: 'discord_gateway',
        fields: { botToken: 'discord_bot_token_1' },
      },
      {
        platform: 'slack',
        transport: 'slack_socket_mode',
        fields: { botToken: 'slack_bot_fixture_1', appToken: 'slack_app_fixture_1' },
      },
    ];

    for (const spec of specs) {
      const card = container.querySelector(`.om-channel-catalog-card[data-platform="${spec.platform}"]`);
      expect(card).not.toBeNull();
      const connectBtn = card!.querySelector('button') as HTMLButtonElement;
      await act(async () => {
        connectBtn.click();
      });

      // Ensure no webhook input appears in the form.
      expect(container.querySelector('.om-channel-editor input[name*="webhook" i]')).toBeNull();

      for (const [key, value] of Object.entries(spec.fields)) {
        const input = container.querySelector<HTMLInputElement>(`#om-ch-${spec.platform}-${key}`);
        expect(input).not.toBeNull();
        await act(async () => {
          setNativeInputValue(input!, value);
        });
      }

      // Click "Test connection" inside the editor -> POST /motion-api/channels/test
      const testBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-editor button')).find((btn) =>
        btn.textContent?.includes('Test connection'),
      );
      expect(testBtn).toBeDefined();
      await act(async () => {
        testBtn!.click();
      });
      await flushMicrotasks();

      expect(container.textContent).toContain(`Bot-${spec.platform}`);

      // Submit form -> POST /motion-api/channels
      const form = container.querySelector<HTMLFormElement>('.om-channel-form');
      expect(form).not.toBeNull();
      await act(async () => {
        form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      await flushMicrotasks();
    }

    const testCalls = calls.filter((c) => c.method === 'POST' && c.url.endsWith(apiUrl('channels/test')));
    expect(testCalls).toHaveLength(3);
    expect(testCalls.map((c) => (c.body as { platform: string }).platform)).toEqual(['feishu', 'discord', 'slack']);
    expect(testCalls[0].body).toMatchObject({
      platform: 'feishu',
      transport: 'feishu_ws',
      credentials: { appId: 'cli_test_feishu_1', appSecret: 'secret_feishu_1' },
    });
    expect(testCalls[1].body).toMatchObject({
      platform: 'discord',
      transport: 'discord_gateway',
      credentials: { botToken: 'discord_bot_token_1' },
    });
    expect(testCalls[2].body).toMatchObject({
      platform: 'slack',
      transport: 'slack_socket_mode',
      credentials: { botToken: 'slack_bot_fixture_1', appToken: 'slack_app_fixture_1' },
    });

    const createCalls = calls.filter((c) => c.method === 'POST' && c.url.endsWith(apiUrl('channels')));
    expect(createCalls).toHaveLength(3);
    expect(createCalls.map((c) => (c.body as { transport: string }).transport)).toEqual([
      'feishu_ws',
      'discord_gateway',
      'slack_socket_mode',
    ]);
  });

  it('lists, approves, rejects pairings, creates invites, and requires two-step confirmation before deleting a channel', async () => {
    const calls: RecordedFetchCall[] = [];
    const existing = makeChannel();
    let pairingList: ChannelPairingRecord[] = [
      makePairing({ id: 'pair_approve', code: 'PAIR-1111', externalSenderName: 'Alice' }),
      makePairing({ id: 'pair_reject', code: 'PAIR-2222', externalSenderName: 'Bob' }),
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        calls.push({ url, method, body });

        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [existing] });
        }
        if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings')) && method === 'GET') {
          return jsonResponse({ pairings: pairingList });
        }
        if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings/invite')) && method === 'POST') {
          return jsonResponse({
            pairing: makePairing({ id: 'pair_inv', kind: 'collaborator_invite', code: 'INV-9999' }),
            joinCommand: '/claim INV-9999',
          });
        }
        if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings/pair_approve/decide')) && method === 'POST') {
          pairingList = pairingList.map((p) => (p.id === 'pair_approve' ? { ...p, status: 'approved' } : p));
          return jsonResponse({ ok: true });
        }
        if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings/pair_reject/decide')) && method === 'POST') {
          pairingList = pairingList.map((p) => (p.id === 'pair_reject' ? { ...p, status: 'rejected' } : p));
          return jsonResponse({ ok: true });
        }
        if (url.endsWith(apiUrl('channels/ch_feishu_1')) && method === 'DELETE') {
          return jsonResponse({ ok: true });
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // Open pairings drawer
    const pairingsBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-saved-actions button')).find(
      (btn) => btn.textContent?.includes('Pairings'),
    );
    expect(pairingsBtn).toBeDefined();
    await act(async () => {
      pairingsBtn!.click();
    });
    await flushMicrotasks();

    expect(container.textContent).toContain('PAIR-1111');
    expect(container.textContent).toContain('PAIR-2222');

    // Approve first pairing
    const firstRow = container.querySelectorAll('.om-channel-pairing-row')[0]!;
    const approveBtn = Array.from(firstRow.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Approve'),
    );
    await act(async () => {
      approveBtn!.click();
    });
    await flushMicrotasks();

    // Reject second pairing
    const secondRow = container.querySelectorAll('.om-channel-pairing-row')[1]!;
    const rejectBtn = Array.from(secondRow.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Reject'),
    );
    await act(async () => {
      rejectBtn!.click();
    });
    await flushMicrotasks();

    // Create invite code
    const inviteBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-pairings-drawer button')).find(
      (b) => b.textContent?.includes('Create invite code'),
    );
    await act(async () => {
      inviteBtn!.click();
    });
    await flushMicrotasks();
    expect(container.textContent).toContain('/claim INV-9999');

    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        url: expect.stringContaining(apiUrl('channels/ch_feishu_1/pairings/pair_approve/decide')),
        body: { approved: true },
      }),
    );
    expect(calls).toContainEqual(
      expect.objectContaining({
        method: 'POST',
        url: expect.stringContaining(apiUrl('channels/ch_feishu_1/pairings/pair_reject/decide')),
        body: { approved: false },
      }),
    );

    // Two-step revoke confirmation: clicking "Revoke channel" does NOT fire DELETE yet.
    const revokeBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-saved-actions button')).find(
      (b) => b.textContent?.includes('Revoke channel'),
    );
    expect(revokeBtn).toBeDefined();
    await act(async () => {
      revokeBtn!.click();
    });
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);

    // Confirm revoke -> fires DELETE /motion-api/channels/ch_feishu_1 and removes card.
    const confirmBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-revoke-confirm button')).find(
      (b) => b.textContent?.includes('Confirm revoke'),
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn!.click();
    });
    await flushMicrotasks();

    expect(calls.some((c) => c.method === 'DELETE' && c.url.endsWith(apiUrl('channels/ch_feishu_1')))).toBe(true);
    expect(container.querySelectorAll('.om-channel-saved-card')).toHaveLength(0);
  });

  it('pauses channel status polling when the browser tab is hidden and preserves single-flight and backoff via useVisibilityPolling', async () => {
    vi.useFakeTimers();
    let hiddenValue = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hiddenValue });
    const visibilityListeners = new Set<EventListener>();
    const origAdd = document.addEventListener.bind(document);
    const origRemove = document.removeEventListener.bind(document);
    const addSpy = vi.spyOn(document, 'addEventListener').mockImplementation((type, listener, options) => {
      if (type === 'visibilitychange' && typeof listener === 'function') {
        visibilityListeners.add(listener);
        return;
      }
      origAdd(type, listener as EventListenerOrEventListenerObject, options);
    });
    const removeSpy = vi.spyOn(document, 'removeEventListener').mockImplementation((type, listener, options) => {
      if (type === 'visibilitychange' && typeof listener === 'function') {
        visibilityListeners.delete(listener);
        return;
      }
      origRemove(type, listener as EventListenerOrEventListenerObject, options);
    });
    const setDocumentHidden = (hidden: boolean) => {
      hiddenValue = hidden;
      for (const listener of visibilityListeners) {
        listener(new Event('visibilitychange'));
      }
    };

    try {
      setDocumentHidden(false);
      const existing = makeChannel({ enabled: true });
      let getCount = 0;
      let nextMode: 'ok' | 'hang' | 'error' = 'ok';
      let releaseHangingFetch: (() => void) | null = null;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.endsWith(apiUrl('channels')) && method === 'GET') {
            getCount += 1;
            if (nextMode === 'hang') {
              await new Promise<void>((resolve) => {
                releaseHangingFetch = resolve;
              });
              return jsonResponse({ channels: [existing] });
            }
            if (nextMode === 'error') {
              return jsonResponse({ error: 'Temporary gateway error' }, 503);
            }
            return jsonResponse({ channels: [existing] });
          }
          return jsonResponse({});
        }),
      );

      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <ChannelSettings />
          </I18nProvider>,
        );
      });
      await flushMicrotasks();
      expect(getCount).toBe(1);
      expect(visibilityListeners.size).toBeGreaterThan(0);

      // Visible tab polls every 15_000 ms.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(getCount).toBe(2);

      // Hidden tab stops polling completely across multiple intervals.
      await act(async () => {
        setDocumentHidden(true);
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(getCount).toBe(2);

      // Returning to visible resumes polling immediately, and single-flight prevents overlapping requests.
      nextMode = 'hang';
      await act(async () => {
        setDocumentHidden(false);
        await Promise.resolve();
      });
      expect(getCount).toBe(3);

      // Re-triggering visibilitychange and advancing within read timeout must not launch an overlapping poll.
      await act(async () => {
        setDocumentHidden(false);
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(getCount).toBe(3);

      // Release in-flight request cleanly, then trigger an error to verify exponential backoff (30_000 ms instead of 15_000 ms).
      nextMode = 'error';
      await act(async () => {
        releaseHangingFetch?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(getCount).toBe(4);

      nextMode = 'ok';
      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      // Backoff doubled the delay to 30_000 ms after the failure, so 15_000 ms must not fire yet.
      expect(getCount).toBe(4);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15_000);
      });
      expect(getCount).toBe(5);
    } finally {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      delete (document as { hidden?: boolean }).hidden;
      vi.useRealTimers();
    }
  });

  it('loads the Prism setup guide, switches to lark-cli commands with copy, and opens/closes the screenshot lightbox', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const screenshotUrl = 'https://r.open-design.ai/files/0bdf787f236410f4b0e6fb122f86f1e96632808797b44c9117726a35b11d1d67';
    const calls: RecordedFetchCall[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        calls.push({ url, method, body: undefined });
        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [] });
        }
        if (url.includes(apiUrl('channels/setup-guide')) && method === 'GET') {
          return jsonResponse({
            platform: 'feishu',
            locale: 'en-US',
            resourceId: 'ada78771-216b-4f24-b793-d447137a382c',
            source: 'prism',
            publicationId: '11111111-2222-3333-4444-555555555555',
            guide: {
              title: 'Feishu / Lark Bot Setup Guide',
              summary: 'Connect over WebSocket long connection.',
              pitfallCallout: 'Critical handshake order: enable Bot capability first to avoid app do not have bot.',
              modes: [
                {
                  id: 'console',
                  label: 'Web Console (Visual)',
                  badge: 'Recommended',
                  steps: [
                    {
                      stepNumber: 1,
                      title: 'Create self-built app',
                      description: 'Copy App ID and App Secret.',
                      imageUrl: screenshotUrl,
                      imageAlt: 'Feishu credentials screen',
                    },
                  ],
                },
                {
                  id: 'cli',
                  label: 'lark-cli (CLI)',
                  badge: 'CLI',
                  steps: [
                    {
                      stepNumber: 1,
                      title: 'Init bot profile',
                      description: 'Run lark-cli init.',
                      commands: [
                        {
                          label: 'Init profile',
                          command: 'lark-cli config init --new --brand feishu --name odi-bot',
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          });
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    const feishuCard = container.querySelector('.om-channel-catalog-card[data-platform="feishu"]');
    expect(feishuCard).not.toBeNull();
    await act(async () => {
      (feishuCard!.querySelector('button') as HTMLButtonElement).click();
    });
    await flushMicrotasks();

    expect(calls.some((call) => call.url.includes(apiUrl('channels/setup-guide?platform=feishu')))).toBe(true);
    expect(container.textContent).toContain('Critical handshake order: enable Bot capability first');
    expect(container.textContent).toContain('Prism CMS');

    // Screenshot renders with Prism CDN URL and opens Lightbox modal on click.
    const thumbImg = container.querySelector<HTMLImageElement>('.om-channel-guide-thumb-img');
    expect(thumbImg).not.toBeNull();
    expect(thumbImg!.getAttribute('src')).toBe(screenshotUrl);
    expect(thumbImg!.getAttribute('loading')).toBe('lazy');

    const thumbBtn = container.querySelector<HTMLButtonElement>('.om-channel-guide-thumb');
    await act(async () => {
      thumbBtn!.click();
    });
    const dialog = container.querySelector('[role="dialog"].om-channel-lightbox');
    expect(dialog).not.toBeNull();

    // Dismiss via close button.
    const closeBtn = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close preview"]');
    expect(closeBtn).not.toBeNull();
    await act(async () => {
      closeBtn!.click();
    });
    expect(container.querySelector('[role="dialog"].om-channel-lightbox')).toBeNull();

    // Re-open and dismiss via Escape key.
    await act(async () => {
      thumbBtn!.click();
    });
    const reopenedDialog = container.querySelector('[role="dialog"].om-channel-lightbox');
    expect(reopenedDialog).not.toBeNull();
    await act(async () => {
      reopenedDialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="dialog"].om-channel-lightbox')).toBeNull();

    // Switch to lark-cli tab and copy command.
    const cliTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((btn) =>
      btn.textContent?.includes('lark-cli (CLI)'),
    );
    expect(cliTab).toBeDefined();
    await act(async () => {
      cliTab!.click();
    });
    expect(cliTab!.getAttribute('aria-selected')).toBe('true');
    expect(container.textContent).toContain('lark-cli config init --new --brand feishu --name odi-bot');

    const copyBtn = container.querySelector<HTMLButtonElement>('.om-channel-guide-copy-btn');
    expect(copyBtn).not.toBeNull();
    await act(async () => {
      copyBtn!.click();
    });
    await flushMicrotasks();
    expect(writeText).toHaveBeenCalledWith('lark-cli config init --new --brand feishu --name odi-bot');
  });

  it('renders rich ChannelErrorAlert for testDraft, save, and testSaved failures and opens the setup guide on click', async () => {
    const existing = makeChannel({
      id: 'ch_discord_1',
      platform: 'discord',
      name: 'Discord QA Bot',
      transport: 'discord_gateway',
      lastError: null,
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [existing] });
        }
        if (url.endsWith(apiUrl('channels/test')) && method === 'POST') {
          return jsonResponse({ ok: false, error: 'app do not have bot' });
        }
        if (url.endsWith(apiUrl('channels/ch_discord_1/test')) && method === 'POST') {
          return jsonResponse({ ok: false, error: 'Gateway closed with code 4014: Disallowed intent' });
        }
        if (url.endsWith(apiUrl('channels/ch_discord_1')) && method === 'PATCH') {
          return jsonResponse({ error: 'Daily limit exceeded' }, 422);
        }
        if (url.includes(apiUrl('channels/setup-guide')) && method === 'GET') {
          return jsonResponse({
            platform: 'feishu',
            locale: 'en-US',
            resourceId: 'ada78771-216b-4f24-b793-d447137a382c',
            source: 'seed-fallback',
            guide: {
              title: 'Feishu Guide',
              summary: 'Enable bot capability first.',
              modes: [
                {
                  id: 'console',
                  label: 'Console',
                  steps: [{ stepNumber: 1, title: 'Enable Bot', description: 'Turn on Bot.' }],
                },
              ],
            },
          });
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // Saved card testSaved failure renders compact ChannelErrorAlert with DISCORD_INTENTS_REQUIRED.
    const savedTestBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-saved-actions button')).find(
      (btn) => btn.textContent?.includes('Test connection'),
    );
    expect(savedTestBtn).toBeDefined();
    await act(async () => {
      savedTestBtn!.click();
    });
    await flushMicrotasks();

    const savedAlert = container.querySelector('.om-channel-saved-card .om-channel-error-alert');
    expect(savedAlert).not.toBeNull();
    expect(savedAlert!.getAttribute('data-error-code')).toBe('DISCORD_INTENTS_REQUIRED');
    expect(savedAlert!.getAttribute('data-compact')).toBe('true');

    // Expand details inside compact saved card alert.
    const showDetailsBtn = Array.from(savedAlert!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Show details'),
    );
    expect(showDetailsBtn).toBeDefined();
    await act(async () => {
      showDetailsBtn!.click();
    });
    expect(savedAlert!.querySelectorAll('.om-channel-error-alert-bullets li').length).toBeGreaterThan(0);

    // Open Feishu editor, trigger testDraft failure -> FEISHU_BOT_NOT_ENABLED alert with guide action.
    const feishuCard = container.querySelector('.om-channel-catalog-card[data-platform="feishu"]');
    await act(async () => {
      (feishuCard!.querySelector('button') as HTMLButtonElement).click();
    });
    await flushMicrotasks();

    // Collapse the setup guide first, then verify clicking "Open setup guide" in the error alert re-expands it.
    const guideToggle = container.querySelector<HTMLButtonElement>('.om-channel-guide-toggle');
    expect(guideToggle).not.toBeNull();
    await act(async () => {
      guideToggle!.click();
    });
    expect(guideToggle!.getAttribute('aria-expanded')).toBe('false');

    const draftTestBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-editor button')).find(
      (btn) => btn.textContent?.includes('Test connection'),
    );
    await act(async () => {
      draftTestBtn!.click();
    });
    await flushMicrotasks();

    const editorAlert = container.querySelector('.om-channel-editor .om-channel-error-alert');
    expect(editorAlert).not.toBeNull();
    expect(editorAlert!.getAttribute('data-error-code')).toBe('FEISHU_BOT_NOT_ENABLED');
    expect(editorAlert!.textContent).toContain('app do not have bot');
    expect(editorAlert!.querySelectorAll('.om-channel-error-alert-bullets li').length).toBeGreaterThan(0);

    const openGuideBtn = Array.from(editorAlert!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
      b.textContent?.includes('Open setup guide'),
    );
    expect(openGuideBtn).toBeDefined();
    await act(async () => {
      openGuideBtn!.click();
    });
    expect(guideToggle!.getAttribute('aria-expanded')).toBe('true');

    // Verify save HTTP 422 error maps to BILLING_DAILY_LIMIT_EXCEEDED.
    const editBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.om-channel-saved-actions button')).find(
      (btn) => btn.textContent?.includes('Edit'),
    );
    await act(async () => {
      editBtn!.click();
    });
    await flushMicrotasks();
    const form = container.querySelector<HTMLFormElement>('.om-channel-form');
    await act(async () => {
      form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushMicrotasks();
    const saveAlert = container.querySelector('.om-channel-editor .om-channel-error-alert');
    expect(saveAlert).not.toBeNull();
    expect(saveAlert!.getAttribute('data-error-code')).toBe('BILLING_DAILY_LIMIT_EXCEEDED');
  });

  it('loads setup guides dynamically for Slack (with multiline App Manifest JSON copy) and Discord', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const manifestJson = JSON.stringify({
      settings: { socket_mode_enabled: true, interactivity: { is_enabled: true } },
    }, null, 2);
    const slackImg = 'https://r.open-design.ai/files/13dba9eba751923729aabfaabcb0ac42f62a3bb475fc8d5e5c49ca87ee3ae6e6';
    const requestedPlatforms: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith(apiUrl('channels')) && method === 'GET') {
          return jsonResponse({ channels: [] });
        }
        if (url.includes(apiUrl('channels/setup-guide')) && method === 'GET') {
          const parsedUrl = new URL(url, 'https://studio.example.test');
          const platform = parsedUrl.searchParams.get('platform') ?? '';
          requestedPlatforms.push(platform);
          if (platform === 'slack') {
            return jsonResponse({
              platform: 'slack',
              locale: 'en-US',
              resourceId: 'ada78771-216b-4f24-b793-d447137a382c',
              source: 'seed-fallback',
              guide: {
                title: 'Slack Bot Setup Guide',
                summary: 'Connect over Socket Mode.',
                modes: [
                  {
                    id: 'console',
                    label: 'Web Console (Visual)',
                    steps: [
                      {
                        stepNumber: 1,
                        title: 'Create app from manifest',
                        description: 'Paste the manifest JSON.',
                        imageUrl: slackImg,
                        imageAlt: 'Slack manifest step',
                      },
                    ],
                  },
                  {
                    id: 'manifest',
                    label: 'App Manifest JSON',
                    steps: [
                      {
                        stepNumber: 1,
                        title: 'Copy Manifest JSON',
                        description: 'One-paste Slack manifest.',
                        commands: [{ label: 'Manifest JSON', command: manifestJson }],
                      },
                    ],
                  },
                ],
              },
            });
          }
          if (platform === 'discord') {
            return jsonResponse({
              platform: 'discord',
              locale: 'en-US',
              resourceId: 'ada78771-216b-4f24-b793-d447137a382c',
              source: 'prism',
              guide: {
                title: 'Discord Bot Setup Guide',
                summary: 'Connect over Gateway.',
                modes: [
                  {
                    id: 'console',
                    label: 'Developer Portal',
                    steps: [
                      {
                        stepNumber: 1,
                        title: 'Enable Message Content Intent',
                        description: 'Toggle Privileged Gateway Intents.',
                      },
                    ],
                  },
                ],
              },
            });
          }
        }
        return jsonResponse({});
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <ChannelSettings />
        </I18nProvider>,
      );
    });
    await flushMicrotasks();

    // Open Slack editor -> displays Slack guide and multiline manifest tab.
    const slackCard = container.querySelector('.om-channel-catalog-card[data-platform="slack"]');
    expect(slackCard).not.toBeNull();
    await act(async () => {
      (slackCard!.querySelector('button') as HTMLButtonElement).click();
    });
    await flushMicrotasks();

    expect(requestedPlatforms).toContain('slack');
    expect(container.querySelector('.om-channel-guide')?.getAttribute('data-platform')).toBe('slack');
    expect(container.textContent).toContain('Slack Bot Setup Guide');
    expect(container.querySelector<HTMLImageElement>('.om-channel-guide-thumb-img')?.getAttribute('src')).toBe(slackImg);

    const manifestTab = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((btn) =>
      btn.textContent?.includes('App Manifest JSON'),
    );
    expect(manifestTab).toBeDefined();
    await act(async () => {
      manifestTab!.click();
    });
    const codeEl = container.querySelector<HTMLElement>('.om-channel-guide-cmd-code');
    expect(codeEl?.getAttribute('data-multiline')).toBe('true');

    const copyBtn = container.querySelector<HTMLButtonElement>('.om-channel-guide-copy-btn');
    await act(async () => {
      copyBtn!.click();
    });
    await flushMicrotasks();
    expect(writeText).toHaveBeenCalledWith(manifestJson);

    // Open Discord editor -> displays Discord guide dynamically (not restricted to Feishu).
    const discordCard = container.querySelector('.om-channel-catalog-card[data-platform="discord"]');
    expect(discordCard).not.toBeNull();
    await act(async () => {
      (discordCard!.querySelector('button') as HTMLButtonElement).click();
    });
    await flushMicrotasks();

    expect(requestedPlatforms).toContain('discord');
    expect(container.querySelector('.om-channel-guide')?.getAttribute('data-platform')).toBe('discord');
    expect(container.textContent).toContain('Discord Bot Setup Guide');
    expect(container.textContent).toContain('Enable Message Content Intent');
  });

  it('loads Discord setup guide with all 4 Prism CDN images in both en-US and zh-CN', async () => {
    const expectedDiscordImages = [
      'https://r.open-design.ai/files/f9b4e03f353a906a507e2c13eeae77d34557882948e88c97c0a8c536c4398666',
      'https://r.open-design.ai/files/94d9e9ed0032c931627938d77dec1ba263279378a71a11db152e1150602fb7cc',
      'https://r.open-design.ai/files/d97fa39050366f58a4bea415f84171877a55eb90b15dde8c974fa56efc9ce8f7',
      'https://r.open-design.ai/files/8182770ade0f4043796902267f6fa4dd65bb50a03883ec94af1eb67f2148440f',
    ];
    const seedGuides = (await import('../../../shared/prism-channel-guides-seed.json')).default;

    for (const { uiLocale, guideLocale } of [
      { uiLocale: 'en' as const, guideLocale: 'en-US' as const },
      { uiLocale: 'zh-CN' as const, guideLocale: 'zh-CN' as const },
    ]) {
      resetChannelSetupGuideCacheForTests();
      const requestedLocales: string[] = [];

      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.endsWith(apiUrl('channels')) && method === 'GET') {
            return jsonResponse({ channels: [] });
          }
          if (url.includes(apiUrl('channels/setup-guide')) && method === 'GET') {
            const parsedUrl = new URL(url, 'https://studio.example.test');
            requestedLocales.push(parsedUrl.searchParams.get('locale') ?? '');
            return jsonResponse({
              platform: 'discord',
              locale: guideLocale,
              resourceId: 'ada78771-216b-4f24-b793-d447137a382c',
              source: 'seed-fallback',
              guide: seedGuides[guideLocale].discord,
            });
          }
          return jsonResponse({});
        }),
      );

      act(() => root.unmount());
      root = createRoot(container);
      await act(async () => {
        root.render(
          <I18nProvider initialLocale={uiLocale}>
            <ChannelSettings />
          </I18nProvider>,
        );
      });
      await flushMicrotasks();

      const discordCard = container.querySelector('.om-channel-catalog-card[data-platform="discord"]');
      expect(discordCard).not.toBeNull();
      await act(async () => {
        (discordCard!.querySelector('button') as HTMLButtonElement).click();
      });
      await flushMicrotasks();

      expect(requestedLocales).toContain(uiLocale);
      expect(container.querySelector('.om-channel-guide')?.getAttribute('data-platform')).toBe('discord');
      expect(container.textContent).toContain(seedGuides[guideLocale].discord.title);
      expect(container.textContent).toContain('Message Content Intent');
      expect(container.textContent).toContain('4014');

      const renderedImgs = Array.from(
        container.querySelectorAll<HTMLImageElement>('.om-channel-guide-thumb-img'),
      ).map((img) => img.getAttribute('src'));
      expect(renderedImgs).toEqual(expectedDiscordImages);
    }
  });

  it('auto-opens pairings and highlights the matched code when opened from a pairing deep link', async () => {
    const existing = makeChannel({ id: 'ch_feishu_1', name: 'Odi QA' });
    let pairingList: ChannelPairingRecord[] = [
      makePairing({ id: 'pair_match', code: 'MML3EW89', externalSenderName: 'Alice' }),
      makePairing({ id: 'pair_other', code: 'OTHER999', externalSenderName: 'Bob' }),
    ];

    window.history.replaceState({}, '', '/channels?channelId=ch_feishu_1&pairingCode=mml3ew89');
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.endsWith(apiUrl('channels')) && method === 'GET') {
            return jsonResponse({ channels: [existing] });
          }
          if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings')) && method === 'GET') {
            return jsonResponse({ pairings: pairingList });
          }
          if (url.endsWith(apiUrl('channels/ch_feishu_1/pairings/pair_match/decide')) && method === 'POST') {
            pairingList = pairingList.map((p) => (p.id === 'pair_match' ? { ...p, status: 'approved' } : p));
            return jsonResponse({ ok: true });
          }
          return jsonResponse({});
        }),
      );

      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <ChannelSettings />
          </I18nProvider>,
        );
      });
      await flushMicrotasks();
      await flushMicrotasks();

      const handoff = container.querySelector('.om-channels-pairing-handoff');
      expect(handoff).not.toBeNull();
      expect(handoff!.getAttribute('data-matched')).toBe('true');
      expect(handoff!.textContent).toContain('MML3EW89');
      expect(handoff!.textContent).toContain('Odi QA');

      const highlighted = container.querySelector('.om-channel-pairing-row[data-highlighted="true"]');
      expect(highlighted).not.toBeNull();
      expect(highlighted!.textContent).toContain('MML3EW89');
      expect(highlighted!.textContent).toContain('当前配对码');

      const approveBtn = Array.from(highlighted!.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
        b.textContent?.includes('批准'),
      );
      expect(approveBtn).toBeDefined();
      await act(async () => {
        approveBtn!.click();
      });
      await flushMicrotasks();

      expect(container.querySelector('.om-channels-pairing-handoff')).toBeNull();
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('shows self-setup guidance when a pairing deep link points to another workspace channel', async () => {
    window.history.replaceState({}, '', '/channels?channelId=ch_other_ws&pairingCode=MML3EW89');
    try {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input);
          const method = (init?.method ?? 'GET').toUpperCase();
          if (url.endsWith(apiUrl('channels')) && method === 'GET') {
            return jsonResponse({ channels: [] });
          }
          return jsonResponse({});
        }),
      );

      await act(async () => {
        root.render(
          <I18nProvider initialLocale="zh-CN">
            <ChannelSettings />
          </I18nProvider>,
        );
      });
      await flushMicrotasks();

      const handoff = container.querySelector('.om-channels-pairing-handoff');
      expect(handoff).not.toBeNull();
      expect(handoff!.getAttribute('data-matched')).toBe('false');
      expect(handoff!.textContent).toContain('MML3EW89');
      expect(handoff!.textContent).toContain('其他工作区管理员审批');
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });
});
