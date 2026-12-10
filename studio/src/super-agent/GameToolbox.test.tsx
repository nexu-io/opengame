// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bundledGameToolbox } from '../../../shared/game-toolbox';
import { GameToolbox } from './GameToolbox';

vi.mock('../motion/game/gameTracking', () => ({ reportGameToolboxShown: vi.fn(), reportGameToolboxClick: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
afterEach(() => { host?.remove(); host = null; });

async function render(targetTitle: string | null, onTry = vi.fn(), attachmentsFull = false) {
  host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => { root.render(createElement(GameToolbox, { catalog: bundledGameToolbox(), targetTitle, attachmentsFull, onTry })); });
  const buttons = Object.fromEntries([...host.querySelectorAll<HTMLLIElement>('.om-sa-toolbox-card')]
    .map(card => [card.dataset.service!, card.querySelector<HTMLButtonElement>('button')!]));
  return { root, buttons, onTry };
}

describe('Game Toolbox cards', () => {
  it('shows each registered thumbnail instead of the icon, and falls back to the icon without one', async () => {
    const { root } = await render('Neon Racer');
    const cards = [...host!.querySelectorAll<HTMLLIElement>('.om-sa-toolbox-card')];
    expect(cards.every(card => card.querySelector('img.om-sa-toolbox-thumb') && !card.querySelector('.om-sa-toolbox-icon'))).toBe(true);
    await act(async () => { root.unmount(); });
    host?.remove();
    host = document.createElement('div');
    document.body.append(host);
    const bare = createRoot(host);
    const catalog = bundledGameToolbox();
    await act(async () => { bare.render(createElement(GameToolbox, { catalog: { services: catalog.services.map(({ thumbnail: _thumbnail, ...rest }) => rest) }, targetTitle: 'Neon Racer', onTry: vi.fn() })); });
    expect(host.querySelectorAll('img.om-sa-toolbox-thumb')).toHaveLength(0);
    expect(host.querySelectorAll('.om-sa-toolbox-icon')).toHaveLength(catalog.services.length);
    await act(async () => { bare.unmount(); });
  });

  it('lists every service and keeps Try it off until the user has a game to act on', async () => {
    const { root, buttons } = await render(null);
    expect(Object.keys(buttons)).toEqual(['publish', 'ip-review', 'playtest', 'wechat-helper', 'trailer']);
    expect(Object.values(buttons).every(button => button.disabled)).toBe(true);
    expect(buttons.publish.textContent).toBe('Make a game first');
    expect(buttons['wechat-helper'].textContent).toBe('Coming soon');
    await act(async () => { root.unmount(); });
  });

  it('puts the service prompt in the composer for the latest game; coming-soon cards stay disabled', async () => {
    const { root, buttons, onTry } = await render('Neon Racer');
    expect(host!.textContent).toContain('Neon Racer');
    expect(buttons['wechat-helper'].disabled).toBe(true);
    await act(async () => { buttons.playtest.click(); });
    expect(onTry).toHaveBeenCalledTimes(1);
    expect(onTry.mock.calls[0][0]).toMatch(/^Playtest the game I just made/);
    await act(async () => { root.unmount(); });
  });

  it('does not fill a prompt when the composer cannot take the game', async () => {
    const { root, buttons, onTry } = await render('Neon Racer', vi.fn(), true);
    expect(buttons.publish.disabled).toBe(true);
    expect(buttons.publish.textContent).toBe('Attachments full');
    await act(async () => { buttons.publish.click(); });
    expect(onTry).not.toHaveBeenCalled();
    await act(async () => { root.unmount(); });
  });
});
