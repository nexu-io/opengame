// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commerceSampleScript } from '../../../shared/drama-ad-template';
import {
  BUILTIN_WORKFLOW_APPS,
  DRAMA_AD_MODEL_PRESETS,
  MAX_BATCH_ITEMS,
  workflowAppsApiPath,
  workflowAssetContentPath,
  type WorkflowAppRunRecord,
} from '../../../shared/workflow-apps';
import { I18nProvider } from '../i18n/I18n';
import * as assetClient from '../motion/assetClient';
import { invalidateGatewayCache } from '../motion/gatewayClient';
import { dispatchPrivateAccountChanged } from '../motion/swrCache';
import { WorkflowAppPage } from './WorkflowAppPage';
import { buildExportTreePreview, estimateDraftBatch, runPricingPreset } from './dramaAdHelpers';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

function makeSampleRun(overrides: Partial<WorkflowAppRunRecord> = {}): WorkflowAppRunRecord {
  const now = new Date().toISOString();
  return {
    runId: 'run_test_001',
    batchId: 'batch_test_01',
    appSlug: 'drama-ad',
    workspaceId: 'ws-1',
    userId: 'user-1',
    title: 'Alien & Crispy Yam Chips',
    mode: 'confirm_turnaround',
    status: 'awaiting_confirmation',
    currentStep: 'confirm_turnaround',
    input: { title: 'Alien & Crispy Yam Chips', script: 'Girl: Test\nAlien: Ready', modelPresetId: 'seedance25' },
    state: {
      steps: [
        { id: 'plan', label: 'Script breakdown & storyboard', kind: 'llm', status: 'succeeded', summary: '2 characters · 2 shots' },
        { id: 'turnaround', label: 'Character turnaround sheet', kind: 'image', status: 'succeeded', summary: 'Turnaround V1 ready' },
        { id: 'confirm_turnaround', label: 'Confirm turnaround sheet', kind: 'checkpoint', status: 'awaiting_confirmation' },
      ],
      shots: [8, 5].map((durationSec, i) => ({
        index: i + 1,
        slot: `shot_0${i + 1}`,
        label: `Clip 0${i + 1}`,
        durationSec,
        dialogue: 'Original line',
        visualPrompt: 'Studio scene',
        version: 1,
        status: 'pending',
      })),
      turnaround: {
        version: 1,
        prompt: '3:2 sheet',
        status: 'succeeded',
        url: workflowAssetContentPath('a1', 'v1'),
        versions: [{ version: 1, prompt: '3:2 sheet', url: workflowAssetContentPath('a1', 'v1'), createdAt: now }],
      },
      outputs: {
        turnaround: {
          slot: 'turnaround',
          label: 'Turnaround V1',
          kind: 'image',
          mimeType: 'image/png',
          url: workflowAssetContentPath('a1', 'v1'),
        },
        subtitles: {
          slot: 'subtitles',
          label: 'Subtitles',
          kind: 'subtitle',
          mimeType: 'text/plain',
          url: workflowAppsApiPath('/drama-ad/runs/run_test_001/artifacts/subtitles'),
        },
      },
      traces: [
        {
          id: 'trace_1',
          stepId: 'plan',
          operation: 'atomic_llm',
          model: 'deepseek-v3',
          requestId: 'run_test_001:llm_plan',
          status: 'succeeded',
          startedAt: now,
        },
      ],
    },
    errorMessage: null,
    creditsCharged: 0,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invalidateGatewayCache();
  vi.restoreAllMocks();
});

const dramaRunsPath = workflowAppsApiPath('/drama-ad/runs');
const confirmPath = `${dramaRunsPath}/run_test_001/confirm`;
const queue = () => container.querySelector('section[aria-label="24h Production Queue"]');
const stage = () => container.querySelector('section[aria-label="Stage & Delivery"]');

async function enterDialogue(editor: HTMLTextAreaElement, dialogue: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor, dialogue);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function button(text: string, scope: Element = container) {
  const match = Array.from(scope.querySelectorAll('button')).find((b) => b.textContent?.includes(text));
  expect(match, text).toBeDefined();
  return match!;
}

function withFinalVideo(run: WorkflowAppRunRecord): WorkflowAppRunRecord {
  const url = workflowAssetContentPath(run.runId, 'final');
  return {
    ...run,
    status: 'succeeded',
    currentStep: 'completed',
    state: {
      ...run.state,
      outputs: {
        ...run.state.outputs,
        final: { slot: 'final', label: 'Final Video', kind: 'video', mimeType: 'video/mp4', url },
      },
    },
  };
}

async function renderWorkbench(
  initialRuns: WorkflowAppRunRecord[] = [],
  intercept?: (url: string) => Promise<Response> | Response | undefined,
) {
  const server = { runs: initialRuns };
  const requests = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const response = intercept?.(url);
    if (response) return response;
    const method = (init?.method ?? 'GET').toUpperCase();

    if (url === workflowAppsApiPath() && method === 'GET') {
      return Response.json({ apps: BUILTIN_WORKFLOW_APPS });
    }
    if (url === workflowAppsApiPath('/drama-ad/bootstrap') && method === 'GET') {
      return Response.json({
        bootstrap: {
          workspaceId: 'ws-1',
          userId: 'user-1',
          role: 'owner',
          concurrencyLimit: 3,
          activeRuns: server.runs.filter((run) => run.status === 'running').length,
          todayCompleted: 4,
          modelPresets: DRAMA_AD_MODEL_PRESETS,
        },
      });
    }
    if (url.startsWith(`${dramaRunsPath}?`) && method === 'GET') {
      return Response.json({ runs: server.runs });
    }
    if (url === dramaRunsPath && method === 'POST') {
      const createdRun = makeSampleRun();
      server.runs.unshift(createdRun);
      return Response.json({ batchId: createdRun.batchId, runs: [createdRun] }, { status: 201 });
    }
    if (url === confirmPath && method === 'POST') {
      const run = makeSampleRun({ status: 'running', currentStep: 'shots' });
      server.runs = server.runs.map((r) => (r.runId === run.runId ? run : r));
      return Response.json({ run });
    }
    return Response.json({ error: `Unexpected ${method} ${url}` }, { status: 404 });
  });
  vi.stubGlobal('fetch', requests);
  await act(async () => {
    root.render(
      <I18nProvider>
        <WorkflowAppPage slug="drama-ad" />
      </I18nProvider>,
    );
  });
  return { requests, server };
}

describe('WorkflowAppPage (Feed Drama Ad Workbench)', () => {
  it('starts with one blank script and keeps the queue and review closed until requested', async () => {
    const { requests } = await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const submit = button('Generate turnarounds & queue');
    expect(intake.querySelectorAll('[aria-label^="Select script "]')).toHaveLength(1);
    expect(intake.textContent).not.toContain('4 samples');
    expect(editor.value).toBe('');
    expect(submit.disabled).toBe(true);
    expect(button('24h Queue').getAttribute('aria-expanded')).toBe('false');
    expect(queue()).toBeNull();
    expect(stage()).toBeNull();

    const dialogue = 'Girl: Test\nAlien: Ready';
    await enterDialogue(editor, dialogue);
    expect(intake.textContent).toContain('$0.04');
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    expect(JSON.parse(String(request?.[1]?.body)).items).toMatchObject([{ script: dialogue }]);
    expect(button('24h Queue').getAttribute('aria-expanded')).toBe('true');
    expect(queue()?.textContent).toContain('Approve all');
    expect(stage()).toBeNull();

    await act(async () => button('24h Queue').click());
    expect(queue()).toBeNull();
    expect(container.querySelector<HTMLTextAreaElement>('section[aria-label="Script Intake"] textarea')?.value).toBe(dialogue);

    await act(async () => button('24h Queue').click());
    await act(async () => button('Alien & Crispy Yam Chips', queue()!).click());
    expect(stage()?.textContent).toContain('Alien & Crispy Yam Chips');
    await act(async () => button('Confirm & render', stage()!).click());
    expect(requests).toHaveBeenCalledWith(confirmPath, expect.objectContaining({ method: 'POST' }));
  });

  it('defaults to valid script timing even with dense dialogue and sends an explicit opt-out', async () => {
    const { requests } = await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const script = [
      '（1）12S', '画面：站台', '店主：' + '甲'.repeat(62) + '。',
      '（2）15S', '旅客：' + '乙'.repeat(75) + '。',
      '（3）6秒', '旁白：' + '丙'.repeat(35) + '。',
    ].join('\n');
    await enterDialogue(editor, script);
    const summary = intake.querySelector('.od-wa-editor-foot')!;
    expect(editor.getAttribute('aria-describedby')).toBe(summary.id);
    const timing = summary.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(timing.checked).toBe(true);
    expect(summary.textContent).toContain('Clips: 5 · 33s');
    expect(summary.textContent).toContain('Script timing: 12s + 15s + 6s');
    expect(summary.textContent).not.toContain('recommended');
    expect(summary.textContent).toContain('Dialogue may sound rushed. Uncheck “Use original timing” to adjust timing automatically.');
    expect(button('Generate turnarounds & queue', intake).disabled).toBe(false);
    await act(async () => timing.click());
    expect(timing.checked).toBe(false);
    expect(summary.textContent).toContain('≈ Clips: 5 · 33s');
    expect(summary.textContent).toContain('Script timing: 12s + 15s + 6s → 12s + 14s + 7s');
    expect(summary.querySelector('.od-wa-script-warning')).toBeNull();
    expect(intake.textContent).toContain('Est. video: $0.35 · Total: $0.39');
    await act(async () => button('Generate turnarounds & queue', intake).click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    expect(JSON.parse(String(request?.[1]?.body)).items).toMatchObject([{ script, timingMode: 'smart' }]);
  });

  it('keeps original timing per script and rechecks model compatibility when it changes', async () => {
    const { requests } = await renderWorkbench([], videoCatalog);
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const timing = () => intake.querySelector<HTMLInputElement>('.od-wa-editor-foot input[type="checkbox"]');
    const submit = button('Generate turnarounds & queue', intake);
    await enterDialogue(editor, '（1）2秒\n售票员：你好。');
    expect(timing()).toBeNull();
    const script = '（1）8秒\n售票员：你好。';
    await enterDialogue(editor, script);
    expect(timing()!.checked).toBe(true);
    expect(intake.textContent).toContain('Seedance 2.6');
    await selectVideo('Magi 2');
    expect(intake.textContent).toContain('Magi 2 cannot render 8s clips.');
    expect(submit.disabled).toBe(true);
    await act(async () => timing()!.click());
    expect(intake.textContent).toContain('Original 8s → recommended 4s');
    expect(submit.disabled).toBe(false);
    await act(async () => timing()!.click());
    expect(submit.disabled).toBe(true);
    await selectVideo('Seedance 2.6');
    expect(submit.disabled).toBe(false);
    await act(async () => button('New script', intake).click());
    await enterDialogue(editor, '旅客：再见。');
    expect(timing()).toBeNull();
    await act(async () => submit.click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    const { items } = JSON.parse(String(request?.[1]?.body));
    expect(items[0]).toMatchObject({ script, timingMode: 'original' });
    expect(items[1]).toMatchObject({ script: '旅客：再见。', timingMode: 'smart' });
  });

  it('estimates eligible untimed Chinese dialogue with the template minimum of five scenes and 45 seconds', async () => {
    await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const dialogue = [31, 31, 38, 37, 18, 17].map((length, i) =>
      (i % 2 ? '店主：' : '旅客：') + '甲'.repeat(length) + '。',
    );
    await enterDialogue(intake.querySelector('textarea')!, dialogue.join('\n'));
    const summary = intake.querySelector('.od-wa-editor-foot')!;
    expect(summary.textContent).toContain('≈ Clips: 5 · 45s');
    expect(summary.textContent).not.toContain('Use original timing');
  });

  it('previews script sections, speaker turns and timed clips, and reprices selected scripts on edit', async () => {
    await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const summary = () => intake.querySelector('.od-wa-editor-foot')?.textContent;
    const estimate = () => intake.querySelector('.od-wa-pane-foot')?.textContent;
    await enterDialogue(editor, '（1）12S\n画面：站台\n店主：上车了吗？\n（2）15S\n旅客：到了。\n（3）6秒\n旁白：下一站。');
    expect(summary()).toContain('Cast: 店主, 旅客');
    expect(summary()).not.toContain('旁白');
    expect(summary()).not.toContain('画面');
    expect(summary()).toContain('Dialogue turns: 3');
    expect(summary()).toContain('Clips: 5 · 33s');
    expect(estimate()).toContain('Est. video: $0.35 · Total: $0.39');
    await act(async () => intake.querySelector<HTMLInputElement>('.od-wa-editor-foot input[type="checkbox"]')!.click());
    expect(summary()).toContain('Script timing: 12s + 15s + 6s → 4s + 4s + 4s');
    expect(summary()).toContain('Original 33s → recommended 12s · Clips 3');
    expect(estimate()).toContain('Est. per clip: $0.07');
    expect(estimate()).toContain('Est. video: $0.21 · Total: $0.25');

    await act(async () => button('New script', intake).click());
    await enterDialogue(editor, 'An open-ended description with no speaker cues.');
    expect(summary()).toContain('The director will plan the clips and timing.');
    expect(summary()).not.toContain('Dialogue turns');
    expect(estimate()).toContain('Est. video: $0.59 · Total: $0.67');

    await enterDialogue(editor, '（1）4秒\n售票员：这段台词在指定的时间以内很难以自然语速完整地读完。');
    expect(summary()).toContain('Clips: 1 · 4s');
    expect(summary()).toContain('Dialogue may sound rushed.');
    expect(estimate()).toContain('Est. video: $0.28 · Total: $0.36');
    await enterDialogue(editor, '（1）2秒\n售票员：下一站。');
    expect(summary()).toContain('≈ Clips: 1 · 4s');
    expect(summary()).toContain('Some timing marks could not be used.');
    expect(summary()).not.toContain('Use original timing');
    await enterDialogue(editor, '（1）90秒\n售票员：下一站。');
    expect(summary()).toContain('≈ Clips: 1 · 4s');
    expect(summary()).toContain('Some timing marks could not be used.');
    expect(summary()).not.toContain('Too many clips.');
    await enterDialogue(editor, '（1）6秒\n售票员：下一站。');
    expect(summary()).toContain('Clips: 1 · 6s');
    expect(summary()).not.toContain('recommended');
    await act(async () => button('Full auto 24h', intake).click());
    expect(estimate()).toContain('$0.36');
    await act(async () => intake.querySelector<HTMLElement>('[aria-label="Select script Script 1"]')!.click());
    expect(estimate()).toContain('$0.11');
  });

  it('distinguishes unusable timing marks from dialogue that still exceeds the clip budget', async () => {
    await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const summary = () => intake.querySelector('.od-wa-editor-foot')?.textContent;
    await enterDialogue(editor, '(1) 5s\nA: Hi!\nSome text with no speaker cue.');
    expect(summary()).toContain('Some timing marks could not be used.');
    expect(summary()).toContain('The director will plan the clips and timing.');
    expect(summary()).not.toContain('recommended');
    await enterDialogue(editor, '（1）15秒\n售票员：' + '下一站。'.repeat(100));
    expect(summary()).toContain('Clips: 2 · 15s');
    expect(summary()).toContain('Dialogue may sound rushed.');
    await act(async () => intake.querySelector<HTMLInputElement>('.od-wa-editor-foot input[type="checkbox"]')!.click());
    expect(summary()).toContain('Too many clips.');
    expect(summary()).toContain('Dialogue may sound rushed. Split the script or shorten the lines.');
    expect(summary()).toContain('Clips: 6 · 60s');
    expect(summary()).not.toContain('recommended');
  });

  it('uses the saved shots and run model at review, and never counts pending clips as rendering', async () => {
    const run = makeSampleRun();
    const saved = { ...run, input: { ...run.input, videoModel: 'magi-2' } };
    await renderWorkbench([saved]);
    await act(async () => button('24h Queue').click());
    expect(queue()?.textContent).toContain('Clips: 2 · 13s');
    await act(async () => button(saved.title, queue()!).click());
    expect(button('Confirm & render', stage()!).textContent).toContain('Clips: 2 · 13s · Est. $0.22');
    await act(async () => button('Shots', stage()!).click());
    expect(stage()?.textContent).toContain('Clips: 2 · 13s');
    expect(stage()?.textContent).not.toContain('rendering');
    expect(stage()?.textContent).not.toContain('Queued');
    expect(stage()?.textContent).not.toContain('Reroll');
    expect(stage()?.querySelector('.od-wa-shot-progress')).toBeNull();
    expect(stage()?.querySelector('.od-wa-shots-progress')).toBeNull();
    expect(buildExportTreePreview(saved, ['raw_clips'])).toContain('01.mp4 .. 02.mp4');
  });

  it('uses workspace rates for known models only and handles scripts without a local shot plan', () => {
    const run = makeSampleRun();
    const custom = { ...DRAMA_AD_MODEL_PRESETS[0], shotUsd: 0.24, videoUsd: 1, castUsd: 0.10 };
    expect(runPricingPreset(run, [custom])).toEqual(custom);
    expect(runPricingPreset({ ...run, input: { ...run.input, videoModel: 'unpriced' } }, [custom])).toBeUndefined();
    const batch = estimateDraftBatch(custom, [2, 0], 'confirm_turnaround');
    expect(batch.stageNowUsd).toBeCloseTo(0.20);
    expect(batch.remainingAfterApprovalUsd).toBeCloseTo(1.48);
    expect(batch.totalUsd).toBeCloseTo(1.68);
    const auto = estimateDraftBatch(custom, [2, 0], 'auto');
    expect(auto.stageNowUsd).toBeCloseTo(batch.totalUsd);
    expect(auto.remainingAfterApprovalUsd).toBe(0);
  });

  it('keeps an oversized import editable and blocks submission until the selection fits', async () => {
    await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const input = intake.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = new DataTransfer();
    const scripts = Array.from({ length: MAX_BATCH_ITEMS + 1 }, (_, i) => `脚本${i + 1}：故事${i + 1}\n店主：早上好。`);
    files.items.add(new File([scripts.join('\n')], 'stories.txt'));
    await act(async () => {
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const submit = button('Generate turnarounds & queue', intake);
    expect(submit.disabled).toBe(true);
    expect(intake.textContent).toContain(`Select up to ${MAX_BATCH_ITEMS} scripts per batch.`);
    await act(async () => intake.querySelector<HTMLElement>('[aria-label^="Select script "]')!.click());
    expect(submit.disabled).toBe(false);
    expect(intake.textContent).not.toContain('scripts per batch.');
  });

  it('imports one file as separately editable scripts and submits them in document order', async () => {
    const { requests } = await renderWorkbench();
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const input = intake.querySelector<HTMLInputElement>('input[type="file"]')!;
    const files = new DataTransfer();
    files.items.add(new File(['脚本1：早餐铺\n店主：开门了。\n脚本2：花店\n店主：花到了。'], 'shops.txt'));
    await act(async () => {
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(intake.querySelectorAll('[aria-label^="Select script "][aria-checked="true"]')).toHaveLength(2);
    const editor = intake.querySelector('textarea')!;
    expect(editor.value).toBe('店主：开门了。');
    await act(async () => button('花店', intake).click());
    expect(editor.value).toBe('店主：花到了。');
    await enterDialogue(editor, '店主：鲜花到了。');
    await act(async () => button('早餐铺', intake).click());
    expect(editor.value).toBe('店主：开门了。');

    await act(async () => button('Generate turnarounds & queue', intake).click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    expect(JSON.parse(String(request?.[1]?.body)).items).toMatchObject([
      { title: '早餐铺', script: '店主：开门了。' },
      { title: '花店', script: '店主：鲜花到了。' },
    ]);
  });

  it('keeps a manually opened task on cast review while planning finishes', async () => {
    const queued = makeSampleRun({ status: 'queued', currentStep: 'plan' });
    const { server } = await renderWorkbench([queued]);
    await act(async () => button('24h Queue').click());
    await act(async () => button(queued.title, queue()!).click());
    server.runs = [makeSampleRun()];
    await act(async () => queue()!.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click());
    expect(button('Confirm & render', stage()!).textContent).toContain('Clips: 2 · 13s');
  });

  it('opens the final video once for a newly completed personal run while the queue stays closed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const mine = makeSampleRun({ status: 'running', currentStep: 'shots' });
    const teammate = { ...mine, runId: 'team', userId: 'user-2' };
    const noVideo = { ...mine, runId: 'no-video' };
    const history = withFinalVideo({ ...mine, runId: 'history' });
    const { server, requests } = await renderWorkbench([history, teammate, noVideo, mine]);
    const poll = async () => {
      requests.mockClear();
      await act(async () => { await vi.advanceTimersByTimeAsync(2200); });
      expect(requests).toHaveBeenCalledWith(expect.stringContaining(`${dramaRunsPath}?`), expect.anything());
      expect(requests).not.toHaveBeenCalledWith(workflowAppsApiPath('/drama-ad/bootstrap'), expect.anything());
    };
    expect(queue()).toBeNull();
    expect(stage()).toBeNull();

    server.runs = [history, withFinalVideo(teammate), { ...noVideo, status: 'succeeded' }, mine];
    await poll();
    expect(stage()).toBeNull();

    server.runs = [history, withFinalVideo(teammate), withFinalVideo(mine)];
    await poll();
    expect(queue()).toBeNull();
    expect(stage()?.querySelector('video')?.getAttribute('src')).toBe(workflowAssetContentPath(mine.runId, 'final'));

    await act(async () => stage()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(stage()).toBeNull();
    await act(async () => button('24h Queue').click());
    await act(async () => queue()!.querySelector<HTMLButtonElement>('button[aria-label="Refresh"]')!.click());
    expect(stage()).toBeNull();
  });

  it('reuses CreationModelPicker from live catalog and submits chosen imageModel & videoModel', async () => {
    const postedBodies: Array<Record<string, unknown>> = [];
    const createdRun = makeSampleRun();
    const appsRoot = workflowAppsApiPath();
    const dramaRunsPath = workflowAppsApiPath('/drama-ad/runs');
    const dramaBootstrapPath = workflowAppsApiPath('/drama-ad/bootstrap');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();

        if (url === appsRoot && method === 'GET') {
          return Response.json({ apps: BUILTIN_WORKFLOW_APPS });
        }
        if (url === dramaBootstrapPath && method === 'GET') {
          return Response.json({
            bootstrap: {
              workspaceId: 'ws-1',
              userId: 'user-1',
              role: 'owner',
              concurrencyLimit: 3,
              activeRuns: 0,
              todayCompleted: 0,
              modelPresets: DRAMA_AD_MODEL_PRESETS,
            },
          });
        }
        if (url.startsWith(`${dramaRunsPath}?`) && method === 'GET') {
          return Response.json({ runs: [] });
        }
        if (url.includes('/models/capabilities') || url.includes('/models/status')) {
          return Response.json({
            providers: [
              {
                id: 'opendesign',
                label: 'OpenDesign',
                enabled: true,
                configured: true,
                available: true,
                credentialSource: 'environment',
                verification: 'verified',
                reason: 'Ready',
                plan: 'pro',
                mediaEntitlement: 'included',
              },
            ],
            agents: [],
            routes: {},
            capabilities: [],
          });
        }
        if ((url.includes('/models/catalog') || /\/models(?:\?|$)/.test(url)) && method === 'GET') {
          return Response.json({
            mode: 'opendesign',
            models: [
              {
                id: 'opendesign:seedream-5.0-flash',
                provider: 'opendesign',
                modelId: 'seedream-5.0-flash',
                label: 'Seedream 5.0 Flash',
                modality: 'image',
                source: 'live',
                mode: 'text-to-image',
              },
              {
                id: 'opendesign:magi-2',
                provider: 'opendesign',
                modelId: 'magi-2',
                label: 'Magi 2',
                modality: 'video',
                source: 'live',
                mode: 'text-to-video',
              },
            ],
          });
        }
        if (url === dramaRunsPath && method === 'POST') {
          postedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
          return Response.json({ batchId: 'batch_picker_01', runs: [createdRun] }, { status: 201 });
        }
        return Response.json({}, { status: 200 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider>
          <WorkflowAppPage slug="drama-ad" />
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.textContent).toContain('Turnaround image model');
    expect(container.textContent).toContain('Seedream 5.0 Flash');
    expect(container.textContent).toContain('Magi 2');

    const editor = container.querySelector<HTMLTextAreaElement>('section[aria-label="Script Intake"] textarea')!;
    await enterDialogue(editor, createdRun.input.script!);
    const submitButton = button('Generate turnarounds & queue');
    expect(submitButton.disabled).toBe(false);
    await act(async () => submitButton.click());

    expect(postedBodies).toHaveLength(1);
    expect(postedBodies[0].imageModel).toBe('seedream-5.0-flash');
    expect(postedBodies[0].videoModel).toBe('magi-2');
  });

  function videoCatalog(url: string, includePhotoModel = false) {
    const base = { provider: 'opendesign', modality: 'video', mode: 'text-to-video', source: 'live', maxInputImages: 4 };
    if (url.includes('/models/status') || url.includes('/models/capabilities')) {
      return Response.json({
        providers: [{ id: 'opendesign', available: true, enabled: true, configured: true, credentialSource: 'environment', mediaEntitlement: 'included', plan: 'pro' }],
        agents: [], routes: {}, capabilities: [],
      });
    }
    if (url.includes('/models/catalog') || /\/models(?:\?|$)/.test(url)) {
      return Response.json({ mode: 'opendesign', models: [
        ...(includePhotoModel ? [{
          ...base, id: 'opendesign:seedream-5.0-flash', modelId: 'seedream-5.0-flash', label: 'Seedream',
          modality: 'image', mode: 'text-to-image', supportsImageReference: true,
        }] : []),
        { ...base, id: 'opendesign:magi-2', modelId: 'magi-2', label: 'Magi 2', nativeOptions: { durations: [4, 5] } },
        { ...base, id: 'opendesign:doubao-seedance-2-6-261215', modelId: 'doubao-seedance-2-6-261215', label: 'Seedance 2.6', nativeOptions: { durations: [4, 5, 6, 7, 8, 9, 10] } },
        { ...base, id: 'opendesign:frame', modelId: 'frame', label: 'Frame only', nativeOptions: { image_roles: ['first_frame'] } },
        { ...base, id: 'opendesign:single', modelId: 'single', label: 'One reference', maxInputImages: 1, nativeOptions: { image_roles: ['reference'] } },
        { ...base, id: 'opendesign:flash', modelId: 'doubao-seedance-2-5-flash-261115', label: 'Adaptive Flash', nativeOptions: { ratios: ['9:16', 'adaptive'], image_roles: ['reference'] } },
      ] });
    }
  }

  function productAsset(id = 'v1') {
    return {
      id: 'product', name: 'product', modality: 'image' as const, currentVersionId: id, createdAt: 0, updatedAt: 0,
      versions: [{
        id, createdAt: 0, source: 'upload' as const, filename: 'product.png',
        mimeType: 'image/png', bytes: 32, sha256: '', references: [],
      }],
    };
  }

  async function chooseFile(file: File, selector = 'input[accept*="image/jpeg"]') {
    const input = container.querySelector<HTMLInputElement>(selector)!;
    const files = new DataTransfer();
    files.items.add(file);
    await act(async () => {
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  it('keeps an in-flight product photo on the first imported script even after switching drafts', async () => {
    let finish!: (asset: ReturnType<typeof productAsset>) => void;
    vi.spyOn(assetClient, 'uploadLibraryAsset').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    const { requests } = await renderWorkbench([], (url) => videoCatalog(url, true));
    await chooseFile(new File(['image'], 'bun.jpg', { type: 'image/jpeg' }));
    await chooseFile(new File(['脚本1：早餐铺\n店主：开门了。\n脚本2：花店\n店主：花到了。'], 'shops.txt'), 'input[accept*=".docx"]');
    const submit = button('Generate turnarounds & queue');
    expect(submit.disabled).toBe(true);
    await act(async () => button('花店').click());
    await act(async () => finish(productAsset()));
    expect(container.querySelector('[aria-label="Preview product photo"]')).toBeNull();
    await act(async () => button('早餐铺').click());
    expect(container.querySelector('[aria-label="Preview product photo"] img')?.getAttribute('src')).toContain('/product/versions/v1/file');
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    const { items } = JSON.parse(String(request?.[1]?.body));
    expect(items[0].productReference).toEqual({ assetId: 'product', versionId: 'v1' });
    expect(items[1]).not.toHaveProperty('productReference');
  });

  it('blocks rejected or failed photos, ignores replaced uploads and lets users remove the reference', async () => {
    let finish!: (asset: ReturnType<typeof productAsset>) => void;
    const upload = vi.spyOn(assetClient, 'uploadLibraryAsset')
      .mockRejectedValueOnce(new Error('Upload failed'))
      .mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(productAsset('v2'));
    await renderWorkbench([], (url) => videoCatalog(url, true));
    await enterDialogue(container.querySelector('textarea')!, '店主：开门了。');
    const submit = button('Generate turnarounds & queue');
    await chooseFile(new File(['gif'], 'product.gif', { type: 'image/gif' }));
    expect(submit.disabled).toBe(true);
    await chooseFile(new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.jpg', { type: 'image/jpeg' }));
    expect(upload).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Choose one JPG, PNG or WebP image up to 10 MB.');
    const file = new File(['image'], 'product.webp', { type: 'image/webp' });
    await chooseFile(file);
    expect(container.textContent).toContain('Could not upload product.webp');
    expect(upload.mock.calls[0][1]?.stageFallback).toBeTypeOf('function');
    expect(submit.disabled).toBe(true);
    await chooseFile(file);
    await chooseFile(new File(['new'], 'new.png', { type: 'image/png' }));
    expect(upload.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => finish(productAsset()));
    expect(container.querySelector('[aria-label="Preview product photo"] img')?.getAttribute('src')).toContain('/product/versions/v2/file');
    expect(submit.disabled).toBe(false);
    await selectVideo('One reference');
    expect(submit.disabled).toBe(true);
    expect(container.textContent).toContain('Choose a video model that accepts both the cast and product photos.');
    await selectVideo('Seedance 2.6');
    await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Remove product photo"]')!.click());
    expect(container.querySelector('[aria-label="Preview product photo"]')).toBeNull();
    expect(submit.disabled).toBe(false);
  });

  it('accepts one video reference for the template cast sheet while keeping the photo for turnaround generation', async () => {
    vi.spyOn(assetClient, 'uploadLibraryAsset').mockResolvedValue(productAsset());
    const { requests } = await renderWorkbench([], (url) => videoCatalog(url, true));
    const editor = container.querySelector('textarea')!;
    await enterDialogue(editor, commerceSampleScript);
    await chooseFile(new File(['image'], 'product.png', { type: 'image/png' }));
    await selectVideo('One reference');
    const submit = button('Generate turnarounds & queue');
    expect(container.textContent).toContain('≈ Clips: 6 · 55s');
    expect(submit.disabled).toBe(false);
    await enterDialogue(editor, 'Shopkeeper: Hello there.');
    expect(submit.disabled).toBe(true);
    expect(container.textContent).toContain('Choose a video model that accepts both the cast and product photos.');
    await enterDialogue(editor, '（1）8秒\n店主：早上好，开门了。');
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    const { items } = JSON.parse(String(request?.[1]?.body));
    expect(items[0]).toMatchObject({
      productReference: { assetId: 'product', versionId: 'v1' }, videoModel: 'single', timingMode: 'original',
    });
  });

  it('requires a compatible image model for a selected script with a product photo', async () => {
    vi.spyOn(assetClient, 'uploadLibraryAsset').mockResolvedValue(productAsset());
    await renderWorkbench([], videoCatalog);
    await enterDialogue(container.querySelector('textarea')!, '店主：早上好。');
    await chooseFile(new File(['image'], 'product.png', { type: 'image/png' }));
    const submit = button('Generate turnarounds & queue');
    expect(submit.disabled).toBe(true);
    expect(container.textContent).toContain('Choose a turnaround model that supports product photos.');
    await act(async () => button('New script').click());
    await enterDialogue(container.querySelector('textarea')!, '店主：再见。');
    await act(async () => container.querySelector<HTMLElement>('[aria-label="Select script Script 1"]')!.click());
    expect(submit.disabled).toBe(false);
  });

  async function selectVideo(label: string) {
    const pickers = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Generation model"]');
    await act(async () => pickers[pickers.length - 1].click());
    await act(async () => button(label, document.querySelector('[role="listbox"][aria-label="Generation model"]')!).click());
  }

  it('selects a compatible model for the entire batch and keeps an explicit choice while preventing invalid submissions', async () => {
    const { requests } = await renderWorkbench([], videoCatalog);
    const intake = container.querySelector('section[aria-label="Script Intake"]')!;
    const editor = intake.querySelector('textarea')!;
    const submit = button('Generate turnarounds & queue', intake);
    await enterDialogue(editor, '（1）6秒\n店主：早上好。');
    await act(async () => button('New script', intake).click());
    await enterDialogue(editor, '店主：再见。');
    expect(intake.textContent).toContain('Seedance 2.6');
    expect(submit.disabled).toBe(false);

    await selectVideo('Magi 2');
    expect(intake.querySelector('[role="alert"]')?.textContent).toContain('Magi 2 cannot render 6s clips.');
    expect(submit.disabled).toBe(true);
    await act(async () => submit.click());
    expect(requests.mock.calls.some(([url, init]) => url === dramaRunsPath && init?.method === 'POST')).toBe(false);
    await act(async () => intake.querySelector<HTMLElement>('[aria-label="Select script Script 1"]')!.click());
    expect(intake.querySelector('[role="alert"]')).toBeNull();
    expect(submit.disabled).toBe(false);
    const pickers = intake.querySelectorAll<HTMLButtonElement>('button[aria-label="Generation model"]');
    await act(async () => pickers[pickers.length - 1].click());
    const list = document.querySelector('[role="listbox"][aria-label="Generation model"]')!;
    expect(list.textContent).not.toContain('Frame only');
    expect(list.textContent).not.toContain('Adaptive Flash');
    await act(async () => button('Seedance 2.6', list).click());
    expect(submit.disabled).toBe(false);
    await act(async () => submit.click());
    const request = requests.mock.calls.find(([url, init]) => url === dramaRunsPath && init?.method === 'POST');
    expect(JSON.parse(String(request?.[1]?.body)).videoModel).toBe('doubao-seedance-2-6-261215');
  });

  it('keeps adaptive presets out of the price list while the live catalogue is unavailable', async () => {
    await renderWorkbench();
    await act(async () => button('Compare pricing').click());
    const dialog = document.querySelector('[aria-label="Compare pricing"]')!;
    expect(dialog.textContent).toContain('Magi 2');
    expect(dialog.textContent).toContain('Seedance 2.6');
    expect(dialog.textContent).not.toContain('Seedance 2.5 Flash');
  });

  it('blocks paid submission when the whole catalogue follows the landscape input', async () => {
    const { requests } = await renderWorkbench([], (url) => {
      if (!url.includes('/models/catalog') && !/\/models(?:\?|$)/.test(url)) return videoCatalog(url);
      return Response.json({ mode: 'opendesign', models: [
        { id: 'opendesign:flash', provider: 'opendesign', modelId: 'doubao-seedance-2-5-flash-261115',
          label: 'Adaptive Flash', modality: 'video', source: 'live', mode: 'text-to-video',
          nativeOptions: { ratios: ['9:16', 'adaptive'], image_roles: ['reference'] } },
      ] });
    });
    await enterDialogue(container.querySelector('textarea')!, '店主：开门了。');
    const submit = button('Generate turnarounds & queue');
    expect(container.textContent).toContain('Adaptive Flash cannot use a turnaround for portrait video.');
    expect(submit.disabled).toBe(true);
    await act(async () => submit.click());
    expect(requests.mock.calls.some(([url, init]) => url === dramaRunsPath && init?.method === 'POST')).toBe(false);
  });

  function interruptedVideo(status: 'failed' | 'pending'): WorkflowAppRunRecord {
    const run = makeSampleRun({ status: 'failed', currentStep: 'shots', mode: 'auto', errorMessage: 'Interrupted' });
    return {
      ...run,
      input: { ...run.input, videoModel: 'magi-2' },
      state: {
        ...run.state,
        plan: { title: run.title, sourceTimeline: true, visualStyle: 'Film', characters: [], beats: [], srt: '' },
        shots: [
          { ...run.state.shots![0], status: 'succeeded', mediaJobId: 'existing' },
          { ...run.state.shots![1], durationSec: 6, status, mediaJobId: status === 'failed' ? 'original' : undefined },
        ],
      },
    };
  }

  it('resumes only the unsubmitted clips after switching model on an interrupted automatic run', async () => {
    const run = interruptedVideo('pending');
    const path = `${dramaRunsPath}/${run.runId}/shots/2/reroll`;
    const { requests } = await renderWorkbench([run], (url) =>
      url === path ? Response.json({ run: { ...run, status: 'queued' } }) : videoCatalog(url));
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    expect(button('Continue with Seedance 2.6 (1)', stage()!).disabled).toBe(false);
    await selectVideo('Magi 2');
    expect(stage()?.textContent).toContain('Script Intake → Video model engine');
    expect(button('Continue with Magi 2 (1)', stage()!).disabled).toBe(true);
    expect(stage()?.textContent).not.toContain('Check and recover original jobs');
    await selectVideo('Seedance 2.6');
    const resume = button('Continue with Seedance 2.6 (1)', stage()!);
    expect(resume.textContent).toContain('Est. $0.07');
    await act(async () => resume.click());
    const posts = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.map(([url]) => url)).toEqual([path]);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({ retryAllFailed: true, videoModel: 'doubao-seedance-2-6-261215' });
  });

  it('keeps authored scenes intact and never offers a paid split or recovery for an invalid render', async () => {
    const base = interruptedVideo('failed');
    const run: WorkflowAppRunRecord = {
      ...base,
      input: {
        ...base.input, videoModel: 'doubao-seedance-2-6-261215', productReference: { assetId: 'product', versionId: 'v1' },
      },
      state: {
        ...base.state,
        plan: { ...base.state.plan, templateId: 'commerce-dialogue/yam-v1' },
        shots: [base.state.shots[0], { ...base.state.shots[1], durationSec: 9, stage: 'invalid_output' }],
      },
    };
    const { requests } = await renderWorkbench([run], videoCatalog);
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    await selectVideo('Magi 2');
    const panel = stage()!;
    expect(panel.textContent).not.toContain('Split and retry');
    expect(panel.textContent).not.toContain('Check and recover original jobs');
    expect(panel.textContent).toContain('Magi 2 cannot render 9s clips.');
    const retry = button('Retry failed with Magi 2 (1)', panel);
    expect(retry.disabled).toBe(true);
    await act(async () => retry.click());
    expect(requests.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    await selectVideo('Seedance 2.6');
    expect(button('Retry all failed (1)', panel).disabled).toBe(false);
    await selectVideo('One reference');
    expect(button('Retry failed with One reference (1)', panel).disabled).toBe(false);
  });

  it('quotes and retries split clips in one guarded batch without changing the original shot index', async () => {
    const base = interruptedVideo('failed');
    const run: WorkflowAppRunRecord = {
      ...base,
      input: { ...base.input, videoModel: 'doubao-seedance-2-6-261215' },
      state: { ...base.state, shots: [
        base.state.shots![0],
        ...[8, 10, 8, 10].map((durationSec, i) => ({
          ...base.state.shots![1], index: i + 2, slot: `shot_0${i + 2}`, durationSec, mediaJobId: `failed${i + 2}`,
        })),
      ] },
    };
    const path = `${dramaRunsPath}/${run.runId}/shots/2/reroll`;
    const { requests } = await renderWorkbench([run], (url) =>
      url === path ? Response.json({ run: { ...run, status: 'queued' } }) : videoCatalog(url));
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    await selectVideo('Seedance 2.6');
    expect(button('Retry all failed (4)', stage()!).textContent).toContain('Est. $0.28');
    await selectVideo('Magi 2');
    await act(async () => button('Delivery', stage()!).click());
    expect(stage()?.textContent).toContain('Total duration stays the same.');
    expect(stage()?.textContent).not.toContain('cannot render');
    expect(button('Split and retry with Magi 2 (8 clips)', stage()!).textContent).toContain('Billed again · Est. $0.88');
    await act(async () => button('View clips and retry individually', stage()!).click());
    expect(button('Retry · Billed again', stage()!).disabled).toBe(true);
    const retry = button('Split and retry with Magi 2 (8 clips)', stage()!);
    expect(retry.disabled).toBe(false);
    await act(async () => retry.click());
    const posts = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.map(([url]) => url)).toEqual([path]);
    expect(JSON.parse(String(posts[0][1]?.body))).toEqual({
      videoModel: 'magi-2', retryAllFailed: true,
      expectedFailedClips: ['2:1:failed2', '3:1:failed3', '4:1:failed4', '5:1:failed5'],
      retrySplits: [
        { index: 2, firstSec: 4 }, { index: 3, firstSec: 5 },
        { index: 4, firstSec: 4 }, { index: 5, firstSec: 5 },
      ],
    });
  });

  it('keeps split retries unavailable while another clip is rendering', async () => {
    const base = interruptedVideo('failed');
    const run: WorkflowAppRunRecord = {
      ...base, status: 'running',
      state: { ...base.state, shots: [
        { ...base.state.shots![0], status: 'running', progress: 60 },
        { ...base.state.shots![1], durationSec: 8 },
      ] },
    };
    const { requests } = await renderWorkbench([run], videoCatalog);
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    await selectVideo('Magi 2');
    expect(stage()?.textContent).not.toContain('Split and retry');
    expect(button('Retry all failed (1)', stage()!).disabled).toBe(true);
    expect(requests.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('checks the original failed jobs without a generation payload, independently of the current model', async () => {
    const run = interruptedVideo('failed');
    const path = `${dramaRunsPath}/${run.runId}/recover-clips`;
    const { requests } = await renderWorkbench([run], (url) =>
      url === path ? Response.json({ run: { ...run, status: 'queued' } }) : videoCatalog(url));
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    await selectVideo('Magi 2');
    expect(stage()?.textContent).not.toContain('Continue with');
    const retry = button('Retry all failed', stage()!);
    expect(retry.textContent).toContain('Billed again');
    expect(retry.disabled).toBe(true);
    await act(async () => button('Check and recover original jobs', stage()!).click());
    const posts = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts.map(([url]) => url)).toEqual([path]);
    expect(posts[0][1]?.body).toBeUndefined();
    expect(stage()?.textContent).not.toContain('Check and recover original jobs');
  });

  it('identifies unconfirmed clips in delivery and opens individual recovery without submitting anything', async () => {
    const base = interruptedVideo('failed');
    const run: WorkflowAppRunRecord = {
      ...base,
      state: { ...base.state, shots: [
        base.state.shots![0],
        { ...base.state.shots![1], stage: 'request_state_unknown' },
      ] },
    };
    const { requests } = await renderWorkbench([run], videoCatalog);
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    expect(queue()?.textContent).toContain('Awaiting confirmation');
    await act(async () => button('Delivery', stage()!).click());
    expect(stage()?.textContent).toContain('Check clips 02');
    expect(stage()?.textContent).toContain('1/2 clips ready');
    expect(stage()?.textContent).toContain('Completed clips are kept');
    expect(stage()?.textContent).toContain('A new attempt may incur another charge');
    expect(button('Check and recover original jobs', stage()!).disabled).toBe(false);
    expect(stage()?.textContent).toContain('Billed again');
    await act(async () => button('View clips and retry individually', stage()!).click());
    expect(button('Retry · Billed again', stage()!).textContent).toContain('Est. $');
    expect(requests.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('never counts an AMR receipt under reconciliation as a rendering clip or offers another payment', async () => {
    const base = interruptedVideo('failed');
    const run: WorkflowAppRunRecord = {
      ...base, status: 'running', errorMessage: null,
      state: { ...base.state, shots: [
        base.state.shots![0],
        { ...base.state.shots![1], status: 'running', stage: 'awaiting_confirmation', progress: 80 },
      ] },
    };
    await renderWorkbench([run], videoCatalog);
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    expect(queue()?.textContent).toContain('Awaiting confirmation');
    expect(stage()?.textContent).toContain('Awaiting confirmation (1)');
    expect(stage()?.textContent).toContain('Checking the original job without resubmitting');
    expect(stage()?.textContent).toContain('50%');
    expect(stage()?.textContent).not.toContain('80%');
    expect(stage()?.textContent).not.toContain('1 rendering');
    expect(stage()?.textContent).not.toContain('Billed again');
  });

  it('distinguishes querying the original job from clips held without a submission', async () => {
    const base = interruptedVideo('pending');
    const run: WorkflowAppRunRecord = {
      ...base, status: 'running', errorMessage: null,
      state: { ...base.state, shots: [
        { ...base.state.shots![0], status: 'pending', stage: 'checking_original' },
        { ...base.state.shots![1], stage: 'recovery_only' },
      ] },
    };
    const { requests } = await renderWorkbench([run], videoCatalog);
    await act(async () => button('24h Queue').click());
    await act(async () => button(run.title, queue()!).click());
    expect(stage()?.textContent).toContain('Checking the original job without resubmitting');
    expect(stage()?.textContent).toContain('Not submitted');
    expect(stage()?.textContent).not.toContain('Queued for submission...');
    expect(requests.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  for (const paid of [false, true]) {
    it(`offers early ${paid ? 'explicit retry' : 'original job recovery'} without disturbing a rendering clip`, async () => {
      const base = interruptedVideo('failed');
      const run: WorkflowAppRunRecord = {
        ...base, status: 'running', errorMessage: null,
        input: { ...base.input, videoModel: 'doubao-seedance-2-6-261215' },
        state: { ...base.state, shots: [
          { ...base.state.shots![0], status: 'running', progress: 80 },
          { ...base.state.shots![1], version: 3 },
        ] },
      };
      const path = `${dramaRunsPath}/${run.runId}/${paid ? 'shots/2/reroll' : 'recover-clips'}`;
      const { requests } = await renderWorkbench([run], (url) =>
        url === path ? Response.json({ run: { ...run, status: 'queued' } }) : videoCatalog(url));
      await act(async () => button('24h Queue').click());
      await act(async () => button(run.title, queue()!).click());
      await selectVideo('Seedance 2.6');
      const recover = button('Check and recover original jobs', stage()!);
      const retry = button('Retry all failed (1)', stage()!);
      expect(retry.textContent).toContain('Billed again');
      expect(retry.textContent).toContain('Est. $0.07');
      expect(retry.disabled || recover.disabled).toBe(false);
      expect(stage()?.textContent).toContain('80%');
      await act(async () => (paid ? retry : recover).click());
      const posts = requests.mock.calls.filter(([, init]) => init?.method === 'POST');
      expect(posts.map(([url]) => url)).toEqual([path]);
      if (paid) {
        expect(JSON.parse(String(posts[0][1]?.body))).toEqual({
          videoModel: 'doubao-seedance-2-6-261215', retryAllFailed: true, expectedFailedClips: ['2:3:original'],
        });
      } else expect(posts[0][1]?.body).toBeUndefined();
    });
  }

  it('renders real per-shot stage, percentage, and blended top progress bar for running clips', async () => {
    const runningRun = makeSampleRun({
      status: 'running',
      currentStep: 'shots',
      state: {
        ...makeSampleRun().state,
        shots: [
          {
            index: 1,
            slot: 'shot_01',
            label: 'Clip 01',
            version: 1,
            durationSec: 5,
            dialogue: 'Line 1',
            visualPrompt: 'Prompt 1',
            status: 'succeeded',
            progress: 100,
            stage: 'completed',
            url: workflowAssetContentPath('s1', 'v1'),
          },
          {
            index: 2,
            slot: 'shot_02',
            label: 'Clip 02',
            version: 1,
            durationSec: 5,
            dialogue: 'Line 2',
            visualPrompt: 'Prompt 2',
            status: 'running',
            progress: 62,
            stage: 'generating',
          },
          {
            index: 3,
            slot: 'shot_03',
            label: 'Clip 03',
            version: 1,
            durationSec: 5,
            dialogue: 'Line 3',
            visualPrompt: 'Prompt 3',
            status: 'running',
            progress: 25,
            stage: 'submitted',
          },
        ],
      },
    });
    const appsRoot = workflowAppsApiPath();
    const dramaBootstrapPath = workflowAppsApiPath('/drama-ad/bootstrap');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === appsRoot) return Response.json({ apps: BUILTIN_WORKFLOW_APPS });
        if (url === dramaBootstrapPath) {
          return Response.json({
            bootstrap: {
              workspaceId: 'ws-1',
              userId: 'user-1',
              role: 'owner',
              concurrencyLimit: 3,
              activeRuns: 1,
              todayCompleted: 0,
              modelPresets: DRAMA_AD_MODEL_PRESETS,
            },
          });
        }
        if (url.startsWith(`${dramaRunsPath}?`)) return Response.json({ runs: [runningRun] });
        return Response.json({}, { status: 200 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider>
          <WorkflowAppPage slug="drama-ad" />
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await act(async () => button('24h Queue').click());
    await act(async () => button('Alien & Crispy Yam Chips', queue()!).click());
    await act(async () => {
      const shotsTab = Array.from(stage()!.querySelectorAll<HTMLElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes('Shots'),
      );
      expect(shotsTab).toBeDefined();
      shotsTab!.click();
    });

    const stageText = stage()!.textContent ?? '';
    expect(stageText).toContain('Rendering video...');
    expect(stageText).toContain('62%');
    expect(stageText).toContain('Waiting for cloud GPU...');
    expect(stageText).toContain('25%');
    // Blended aggregate: round((100 + 62 + 25) / 3) = 62%
    const summaryPct = stage()!.querySelector('.od-wa-shots-progress-head .od-wa-mono')?.textContent;
    expect(summaryPct).toBe('62%');
    const shotFills = Array.from(stage()!.querySelectorAll<HTMLElement>('.od-wa-shot-progress .od-wa-q-bar-fill'));
    expect(shotFills.map((el) => el.style.width)).toEqual(['62%', '25%']);
    // Completed clip 1 renders an inline video preview right in the shot card
    const shotVideo = stage()!.querySelector<HTMLVideoElement>('.od-wa-shot-preview video');
    expect(shotVideo?.getAttribute('src')).toBe(workflowAssetContentPath('s1', 'v1'));

    // Switching back to Delivery must NOT fall back to turnaround image on the Final Video tab
    await act(async () => {
      const deliveryTab = Array.from(stage()!.querySelectorAll<HTMLElement>('[role="tab"]')).find((el) =>
        el.textContent?.includes('Delivery'),
      );
      expect(deliveryTab).toBeDefined();
      deliveryTab!.click();
    });
    expect(stage()!.querySelector('.od-wa-cinema-viewport img')).toBeNull();
  });

  it('auto-clears the 401 login banner and reloads bootstrap + runs after silent sign-in', async () => {
    let authenticated = false;
    const sampleRun = makeSampleRun();
    const bootstrapPath = workflowAppsApiPath('/drama-ad/bootstrap');
    const requests = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url === workflowAppsApiPath() && method === 'GET') {
        return Response.json({ apps: BUILTIN_WORKFLOW_APPS });
      }
      if (url === bootstrapPath && method === 'GET') {
        if (!authenticated) {
          return Response.json({ code: 'UNAUTHORIZED', error: 'Sign in required' }, { status: 401 });
        }
        return Response.json({
          bootstrap: {
            workspaceId: 'ws-1',
            userId: 'user-1',
            role: 'owner',
            concurrencyLimit: 4,
            activeRuns: 0,
            todayCompleted: 2,
            modelPresets: DRAMA_AD_MODEL_PRESETS,
          },
        });
      }
      if (url.startsWith(`${dramaRunsPath}?`) && method === 'GET') {
        if (!authenticated) {
          return Response.json({ code: 'UNAUTHORIZED', error: 'Sign in required' }, { status: 401 });
        }
        return Response.json({ runs: [sampleRun] });
      }
      return Response.json({}, { status: 200 });
    });
    vi.stubGlobal('fetch', requests);

    await act(async () => {
      root.render(
        <I18nProvider>
          <WorkflowAppPage slug="drama-ad" />
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(container.querySelector('.od-wa-notice-auth')?.textContent).toContain('Sign in to OpenDesign');

    authenticated = true;
    requests.mockClear();
    await act(async () => {
      dispatchPrivateAccountChanged(false);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(container.querySelector('.od-wa-notice-auth')).toBeNull();
    expect(requests).toHaveBeenCalledWith(bootstrapPath, expect.anything());
    expect(requests).toHaveBeenCalledWith(expect.stringContaining(`${dramaRunsPath}?`), expect.anything());
    expect(container.querySelector('.od-wa-slot-pill')?.textContent).toContain('0/4');
    await act(async () => button('24h Queue').click());
    expect(queue()?.textContent).toContain('Alien & Crispy Yam Chips');
  });

  it.each(['apps', 'bootstrap'])('ignores a late guest %s 401 after the signed-in queue loads', async endpoint => {
    const target = endpoint === 'apps' ? workflowAppsApiPath() : workflowAppsApiPath('/drama-ad/bootstrap');
    let signedIn = false;
    let finish!: (response: Response) => void;
    const stale = new Promise<Response>(resolve => { finish = resolve; });
    const unauthorized = () => Response.json({ error: 'Sign in required' }, { status: 401 });
    const run = makeSampleRun();
    await renderWorkbench([run], url => {
      if (signedIn || !url.startsWith(workflowAppsApiPath())) return;
      return url === target ? stale : unauthorized();
    });
    expect(container.querySelector('.od-wa-notice-auth')).toBeTruthy();
    await act(async () => button('24h Queue').click());
    signedIn = true;
    await act(async () => { dispatchPrivateAccountChanged(false); });
    expect(queue()?.textContent).toContain(run.title);
    expect(container.querySelector('.od-wa-notice-auth')).toBeNull();
    await act(async () => finish(unauthorized()));
    expect(container.querySelector('.od-wa-notice-auth')).toBeNull();
    expect(queue()?.textContent).toContain(run.title);
  });

  it('populates pricing comparison rows from live catalog, labels close as Close, and uses layout-agnostic queue empty copy', async () => {
    const bootstrapPath = workflowAppsApiPath('/drama-ad/bootstrap');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url === workflowAppsApiPath() && method === 'GET') {
          return Response.json({ apps: BUILTIN_WORKFLOW_APPS });
        }
        if (url === bootstrapPath && method === 'GET') {
          return Response.json({
            bootstrap: {
              workspaceId: 'ws-1',
              userId: 'user-1',
              role: 'owner',
              concurrencyLimit: 3,
              activeRuns: 0,
              todayCompleted: 0,
              modelPresets: DRAMA_AD_MODEL_PRESETS,
            },
          });
        }
        if (url.startsWith(`${dramaRunsPath}?`) && method === 'GET') {
          return Response.json({ runs: [] });
        }
        if (url.includes('/models/capabilities') || url.includes('/models/status')) {
          return Response.json({
            providers: [{ id: 'opendesign', label: 'OpenDesign', enabled: true, configured: true, available: true, credentialSource: 'environment', verification: 'verified', reason: 'Ready', plan: 'pro', mediaEntitlement: 'included' }],
            agents: [],
            routes: {},
            capabilities: [],
          });
        }
        if ((url.includes('/models/catalog') || /\/models(?:\?|$)/.test(url)) && method === 'GET') {
          return Response.json({
            mode: 'opendesign',
            models: [
              { id: 'opendesign:magi-2', provider: 'opendesign', modelId: 'magi-2', label: 'Magi 2 Live', modality: 'video', source: 'live', mode: 'text-to-video', recommendedCapabilities: ['high_quality'] },
              { id: 'opendesign:flash', provider: 'opendesign', modelId: 'doubao-seedance-2-5-flash-261115', label: 'Seedance 2.5 Flash', modality: 'video', source: 'live', mode: 'text-to-video', nativeOptions: { first_frame_requires_adaptive_ratio: false } },
              { id: 'opendesign:wan-2.7', provider: 'opendesign', modelId: 'wan-2.7', label: 'Wan 2.7 Live', modality: 'video', source: 'live', mode: 'text-to-video', description: 'Balanced cinematic motion', nativeOptions: { first_frame_requires_adaptive_ratio: false } },
            ],
          });
        }
        return Response.json({}, { status: 200 });
      }),
    );

    await act(async () => {
      root.render(
        <I18nProvider>
          <WorkflowAppPage slug="drama-ad" />
        </I18nProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await act(async () => button('24h Queue').click());
    const emptyText = queue()?.textContent ?? '';
    expect(emptyText).toContain('Add or import scripts in Script Intake to queue a 24h cloud batch.');
    expect(emptyText).not.toContain('on the left');

    await act(async () => button('Compare pricing').click());
    const dialog = document.querySelector('[aria-label="Compare pricing"]')!;
    expect(dialog).toBeTruthy();
    expect(dialog.textContent).toContain('Magi 2 Live');
    expect(dialog.textContent).toContain('Wan 2.7 Live');
    expect(dialog.textContent).toContain('Balanced cinematic motion');
    const row = (label: string) => Array.from(dialog.querySelectorAll('tbody tr'))
      .find(tr => tr.textContent?.includes(label))?.textContent;
    expect(row('Seedance 2.5 Flash')).toContain('$0.30');
    expect(row('Magi 2 Live')).toContain('$0.68');
    expect(row('Wan 2.7 Live')).toContain('Estimate unavailable');
    expect(row('Wan 2.7 Live')).not.toContain('$');
    const footerBtn = dialog.querySelector('.od-wa-modal-ft button')!;
    expect(footerBtn.textContent?.trim()).toBe('Close');
  });

  it('reserves --stage-inset clearance on .od-wa-page so floating collapsed/top-right Studio bars never overlap the workbench topbar', () => {
    const css = readFileSync(path.resolve(__dirname, 'workflowApps.css'), 'utf8');
    expect(css).toMatch(/\.od-wa-page\s*\{[^}]*box-sizing:\s*border-box;[^}]*padding-block-start:\s*var\(--stage-inset,\s*0px\);/);
  });
});
