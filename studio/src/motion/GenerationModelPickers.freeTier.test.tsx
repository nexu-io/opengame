// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Model } from '../../../shared/gateway';
import { I18nProvider } from '../i18n/I18n';

vi.mock('./tracking', () => ({ trackMotion: vi.fn(async () => 'queued') }));
vi.mock('./gatewayClient', () => ({ gatewayRequest: vi.fn(async () => ({ state: 'authorizing' })) }));

import { CreationModelPicker } from './GenerationModelPickers';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.body.appendChild(document.createElement('div')); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); document.body.innerHTML = ''; });

const imageModel = (modelId: string, label: string): Model => ({ id: `account:${modelId}`, provider: 'account', modelId, label, modality: 'image' } as Model);
const models = [imageModel('nano-banana-3-lite', 'Nano Banana 3 Lite'), imageModel('gpt-image-2.6-flare', 'GPT Image 2.6 Flare'), imageModel('nano-banana-3', 'Nano Banana 3')];

async function openPicker(props: Partial<Parameters<typeof CreationModelPicker>[0]>, onChoose = vi.fn()) {
  await act(async () => root.render(<I18nProvider initialLocale="en"><CreationModelPicker models={props.models ?? models} providers={[{ id: 'account', label: 'OpenDesign', available: !props.accountPrompt } as never]}
    selected={models[1]} modelHeading="Model" disabled={false} onChoose={onChoose} {...props} /></I18nProvider>));
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]')!.click());
  return Object.fromEntries([...document.querySelectorAll('[role="option"]')].map(option =>
    [option.querySelector('strong')?.textContent, option.querySelector('.om-picker-free-badge, .om-picker-lock-badge, .om-account-offer')?.textContent ?? null]));
}

it('signed in on Free, Nano Banana 3 Lite is a selectable Free model like Flare', async () => {
  const onChoose = vi.fn();
  const badges = await openPicker({ account: { state: 'signed-in', plan: 'free', balance: '0.1000' } as never }, onChoose);
  expect(badges).toEqual({ 'Nano Banana 3 Lite': 'Free', 'GPT Image 2.6 Flare': 'Free', 'Nano Banana 3': 'Plus' });
  const nano = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent?.includes('Nano Banana 3 Lite'))!;
  await act(async () => nano.click());
  expect(onChoose).toHaveBeenCalledExactlyOnceWith('account:nano-banana-3-lite');
});

it('signed out, the free models carry the plain Free tag and the rest keep the Plus-and-above lock', async () => {
  const badges = await openPicker({ account: { state: 'signed-out' } as never, accountPrompt: 'sign-in' });
  expect(badges).toEqual({ 'Nano Banana 3 Lite': 'Free', 'GPT Image 2.6 Flare': 'Free', 'Nano Banana 3': 'Plus and above' });
});

it('HappyWan Lite is a selectable Free video model signed out and on Free; full HappyWan keeps the lock', async () => {
  const video = (modelId: string, label: string): Model => ({ id: `account:${modelId}`, provider: 'account', modelId, label, modality: 'video' } as Model);
  const videoModels = [video('happywan-lite', 'HappyWan Lite'), video('happywan', 'HappyWan')];
  for (const props of [{ account: { state: 'signed-out' } as never, accountPrompt: 'sign-in' as const },
    { account: { state: 'signed-in', plan: 'free', balance: '0.1000' } as never, accountPrompt: 'upgrade' as const }]) {
    const onChoose = vi.fn(), onLockedModelClick = vi.fn();
    const badges = await openPicker({ ...props, models: videoModels, selected: videoModels[1], onLockedModelClick }, onChoose);
    expect(badges['HappyWan Lite']).toBe('Free');
    expect(badges.HappyWan).not.toBe('Free');
    const lite = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent?.includes('HappyWan Lite'))!;
    await act(async () => lite.click());
    expect(onChoose).toHaveBeenCalledExactlyOnceWith('account:happywan-lite');
    expect(onLockedModelClick).not.toHaveBeenCalled();
    act(() => root.unmount()); root = createRoot(container);
  }
});
