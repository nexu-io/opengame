// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { I18nProvider } from '../i18n/I18n';
import { closeMonetizationGate, getMonetizationGateSnapshot } from '../motion/monetization/monetizationGateBus';
import { TvStageQuoteCard } from './TvStageQuoteCard';
import { resetTvQuoteConfirmationCacheForTest, type TvStageQuoteCardData } from './tvStageQuote';

const QUOTE_ID = 'c'.repeat(128);

function makeCard(overrides: Partial<TvStageQuoteCardData> = {}): TvStageQuoteCardData {
  return {
    id: QUOTE_ID,
    quoteId: QUOTE_ID,
    projectId: 'proj-tv-1',
    canvasId: 'canvas-tv-1',
    expectedRevision: '15',
    batchId: 'stage-casting',
    stage: 'casting',
    baselineCost: '2352',
    retakeCap: '470',
    retakeCapPercent: 20,
    nodeIds: ['char_luli', 'char_suyao'],
    pricedNodeIds: ['char_luli', 'char_suyao'],
    canConfirmInChat: true,
    alreadyExecutedInChat: false,
    canvasArtifactId: 'art-tv-1',
    canvasWorkspaceId: 'ws-tv-1',
    ...overrides,
  };
}

describe('TvStageQuoteCard (OPEND-8429)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    resetTvQuoteConfirmationCacheForTest();
    closeMonetizationGate();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
    resetTvQuoteConfirmationCacheForTest();
    closeMonetizationGate();
  });

  it('confirms a TV stage quote against same-origin /confirm and focuses confirmed nodes on canvas', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (init?.method === 'GET' && url.includes(`/api/opentv/quotes/${QUOTE_ID}`)) {
        return new Response('', { status: 404 });
      }
      if (init?.method === 'POST' && url.includes(`/api/opentv/projects/proj-tv-1/quote-confirmations/${QUOTE_ID}/confirm`)) {
        return new Response(JSON.stringify({ executedRunId: 'run-42' }), { status: 200 });
      }
      return new Response('', { status: 500 });
    });

    const onFocus = vi.fn();
    const onNotify = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard
            card={makeCard()}
            isLatest
            onFocusTvCanvasNodes={onFocus}
            onNotify={onNotify}
          />
        </I18nProvider>,
      );
    });

    const confirmBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Confirm & run'),
    );
    expect(confirmBtn).toBeTruthy();

    await act(async () => {
      confirmBtn!.click();
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      `/api/opentv/projects/proj-tv-1/quote-confirmations/${QUOTE_ID}/confirm`,
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
      }),
    );
    expect(onFocus).toHaveBeenCalledWith({
      projectId: 'proj-tv-1',
      canvasId: 'canvas-tv-1',
      nodeIds: ['char_luli', 'char_suyao'],
      artifactId: 'art-tv-1',
    });
    expect(container.querySelector('.om-sa-tv-quote')?.getAttribute('data-tv-quote-state')).toBe('confirmed');
    expect(container.textContent).toContain('TV canvas stage running');
  });

  it('syncs already-confirmed status on mount via GET /api/opentv/quotes/:quoteId', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ quote_id: QUOTE_ID }), { status: 200 }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard card={makeCard()} isLatest />
        </I18nProvider>,
      );
    });

    expect(container.querySelector('.om-sa-tv-quote')?.getAttribute('data-tv-quote-state')).toBe('confirmed');
    expect(container.textContent).not.toContain('Confirm & run');
  });

  it('syncs confirmed status for non-latest historical quote cards and caches the confirmed result', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ quote_id: QUOTE_ID }), { status: 200 }),
    );

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard card={makeCard()} isLatest={false} />
        </I18nProvider>,
      );
    });

    const quoteStatusCalls = () =>
      fetchSpy.mock.calls.filter(([url]) => String(url).includes(`/api/opentv/quotes/${QUOTE_ID}`));

    expect(container.querySelector('.om-sa-tv-quote')?.getAttribute('data-tv-quote-state')).toBe('confirmed');
    expect(container.textContent).not.toContain('Confirm & run');
    expect(quoteStatusCalls()).toHaveLength(1);

    // Remounting the same historical card reuses cached confirmation without re-fetching.
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard card={makeCard()} isLatest={false} />
        </I18nProvider>,
      );
    });

    expect(container.querySelector('.om-sa-tv-quote')?.getAttribute('data-tv-quote-state')).toBe('confirmed');
    expect(quoteStatusCalls()).toHaveLength(1);
  });

  it('fails closed on truncated subset quotes without posting /confirm', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const onFocus = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard
            card={makeCard({ canConfirmInChat: false })}
            isLatest
            onFocusTvCanvasNodes={onFocus}
          />
        </I18nProvider>,
      );
    });

    const openBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Open canvas to confirm'),
    );
    expect(openBtn).toBeTruthy();
    await act(async () => {
      openBtn!.click();
    });
    expect(onFocus).toHaveBeenCalledTimes(1);
    const opentvCalls = fetchSpy.mock.calls.filter(([url]) => String(url).includes('/api/opentv/'));
    expect(opentvCalls).toHaveLength(0);
  });

  it('opens balance gate on 402 and shows conflict error on 409 REVISION_CONFLICT', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method === 'GET') return new Response('', { status: 404 });
      return new Response(JSON.stringify({ error: 'INSUFFICIENT_BALANCE' }), { status: 402 });
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard card={makeCard()} isLatest />
        </I18nProvider>,
      );
    });

    const confirmBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Confirm & run'),
    );
    await act(async () => {
      confirmBtn!.click();
    });

    expect(getMonetizationGateSnapshot()?.kind).toBe('balance');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('Insufficient balance');

    // Now test 409 REVISION_CONFLICT
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method === 'GET') return new Response('', { status: 404 });
      return new Response(JSON.stringify({ error: 'REVISION_CONFLICT' }), { status: 409 });
    });

    await act(async () => {
      confirmBtn!.click();
    });

    expect(container.querySelector('[role="alert"]')?.textContent).toContain('expired');
    // OPEND-8758: 409 conflict replaces the primary action with a live 1-click "Refresh quote" button.
    const refreshBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Refresh quote'),
    );
    expect(refreshBtn).toBeDefined();
    expect((refreshBtn as HTMLButtonElement).disabled).toBe(false);
  });

  it('displays human-readable node labels, partial-stage scope ratio, and offers one-click continuation after confirming a partial stage', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ quote_id: QUOTE_ID }), { status: 200 }),
    );
    const onContinue = vi.fn();

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <TvStageQuoteCard
            card={makeCard({
              stage: undefined,
              nodeId: 'n-char-linye',
              nodeIds: undefined,
              pricedNodeIds: ['n-char-linye'],
              pricedNodeLabels: { 'n-char-linye': '主角三视图 · 侦探林夜' },
              totalCanvasNodeCount: 10,
              baselineCost: '0',
            })}
            isLatest
            onContinueTvWorkflow={onContinue}
          />
        </I18nProvider>,
      );
    });

    expect(container.textContent).toContain('Partial stage · 1/10 nodes');
    expect(container.textContent).toContain('Included nodes (1): 主角三视图 · 侦探林夜');
    expect(container.querySelector('.om-sa-approval-pre')?.textContent).toBe('主角三视图 · 侦探林夜');
    expect(container.textContent).toContain('Confirmed 1 of 10 nodes (0 credits)');
    expect(container.textContent).toContain('9 remaining workflow nodes have not started yet');

    const continueBtn = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Continue remaining nodes'),
    );
    expect(continueBtn).toBeTruthy();

    await act(async () => {
      continueBtn!.click();
    });
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onContinue.mock.calls[0]?.[0]).toContain('remaining unfinished nodes');
  });

  it('states base estimate plus separate retake reserve accurately in en and zh-CN without claiming baseline includes buffer', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 404 }));

    const partialCard = makeCard({
      baselineCost: '364',
      retakeCap: '72',
      retakeCapPercent: 20,
      nodeIds: ['c1', 'c2'],
      pricedNodeIds: ['c1', 'c2'],
      totalCanvasNodeCount: 10,
    });

    await act(async () => {
      root.render(
        <I18nProvider key="en" initialLocale="en">
          <TvStageQuoteCard card={partialCard} isLatest />
        </I18nProvider>,
      );
    });
    expect(container.textContent).toContain('Base estimate 364 credits');
    expect(container.textContent).toContain('+ up to 20% / 72 credits separate retake reserve');
    expect(container.textContent).not.toContain('includes up to');

    await act(async () => {
      root.render(
        <I18nProvider key="zh-CN" initialLocale="zh-CN">
          <TvStageQuoteCard card={partialCard} isLatest />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain('本阶段基础预计 364 积分');
    expect(container.textContent).toContain('另预留最高 20% / 72 积分重拍额度');
    expect(container.textContent).not.toContain('含最高');

    const remainingFinalCard = makeCard({
      baselineCost: '364',
      retakeCap: '72',
      retakeCapPercent: 20,
      nodeIds: ['c1', 'c2'],
      pricedNodeIds: ['c1', 'c2'],
      totalCanvasNodeCount: 10,
      remainingUnfinishedNodeCount: 0,
    });
    await act(async () => {
      root.render(
        <I18nProvider key="zh-CN-remaining" initialLocale="zh-CN">
          <TvStageQuoteCard card={remainingFinalCard} isLatest />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain('剩余全部 2/10 个节点基础预计消耗 364 积分');
    expect(container.textContent).toContain('另预留最高 20% / 72 积分重拍额度');
    expect(container.textContent).not.toContain('含最高');

    const zeroRetakeCard = makeCard({
      baselineCost: '0',
      retakeCap: '0',
      retakeCapPercent: 20,
      nodeIds: undefined,
      nodeId: undefined,
      pricedNodeIds: ['s1'],
      totalCanvasNodeCount: undefined,
    });
    await act(async () => {
      root.render(
        <I18nProvider key="zh-CN-zero" initialLocale="zh-CN">
          <TvStageQuoteCard card={zeroRetakeCard} isLatest />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    expect(container.textContent).toContain('基础预计消耗 0 积分（另预留最高 20% 重拍额度）');
    expect(container.textContent).not.toContain('含最高');
  });
});
