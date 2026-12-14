// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { GameCapabilityMenu } from './GameCapabilityMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
let cleanup: () => void = () => undefined;
afterEach(() => cleanup());

async function open(draftText: string, onPick = vi.fn()) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  cleanup = () => { act(() => root.unmount()); container.remove(); };
  act(() => root.render(
    <I18nProvider initialLocale="en">
      <GameCapabilityMenu draftText={draftText} onPick={onPick} />
    </I18nProvider>,
  ));
  await act(async () => container.querySelector<HTMLButtonElement>('.om-game-cap-trigger')?.click());
  await flush();
  return onPick;
}

const option = (id: string) => document.querySelector<HTMLButtonElement>(`.om-game-cap-option[data-capability="${id}"]`);

describe('GameCapabilityMenu', () => {
  it('drafts the request for an available capability', async () => {
    const onPick = await open('');
    await act(async () => option('share')?.click());
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toMatch(/Show off my score/);
  });

  it('keeps coming-soon capabilities visible but not pickable', async () => {
    const onPick = await open('');
    expect(option('cloud-save')?.disabled).toBe(true);
    expect(option('cloud-save')?.textContent).toContain('Coming soon');
    await act(async () => option('cloud-save')?.click());
    expect(onPick).not.toHaveBeenCalled();
  });

  it('marks a request that is already in the message and does not add it twice', async () => {
    const draft = 'Make it faster.\nAdjust the top HUD so it automatically avoids the iPhone notch and the mini-game capsule button in the top-right corner.';
    const onPick = await open(draft);
    expect(option('device')?.textContent).toContain('In message');
    await act(async () => option('device')?.click());
    expect(onPick).not.toHaveBeenCalled();
  });
});
