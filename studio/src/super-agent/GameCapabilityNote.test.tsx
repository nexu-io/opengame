// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { GameCapabilityNote } from './GameCapabilityNote';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  localStorage.clear();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const report = {
  integrated: ['storage' as const],
  suggestions: [
    { id: 'engagement' as const, reason: 'Players compete on distance.' },
    { id: 'share' as const, reason: 'Bring friends.' },
    { id: 'login' as const, reason: 'Planned.' },
  ],
};

function render(onSend: (prompt: string) => unknown, busy = false) {
  act(() => root.render(
    <I18nProvider initialLocale="en">
      <GameCapabilityNote gameId="runner" report={report} busy={busy} onSend={onSend as (prompt: string) => void} />
    </I18nProvider>,
  ));
}

const buttonIn = (id: string, label: string) => [...container.querySelectorAll<HTMLButtonElement>(`[data-capability="${id}"] button`)]
  .find(button => button.textContent === label);

describe('GameCapabilityNote', () => {
  it('shows integrated capabilities and only available suggestions', () => {
    render(vi.fn());
    expect(container.textContent).toContain('In this game');
    expect(container.textContent).toContain('Save progress');
    expect(container.querySelector('[data-capability="engagement"]')).not.toBeNull();
    expect(container.querySelector('[data-capability="login"]')).toBeNull();
    expect(container.querySelector('[data-capability="storage"]')).toBeNull();
  });

  it('sends the capability request only when the creator adds it', async () => {
    const onSend = vi.fn().mockResolvedValue(true);
    render(onSend);
    expect(onSend).not.toHaveBeenCalled();
    await act(async () => buttonIn('engagement', 'Add')?.click());
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0][0]).toMatch(/best score/);
    expect(container.querySelector('[data-capability="engagement"]')?.textContent).toContain('Sent to the Agent');
  });

  it('restores the Add button when sending is rejected', async () => {
    const onSend = vi.fn().mockResolvedValue(false);
    render(onSend);
    await act(async () => buttonIn('engagement', 'Add')?.click());
    expect(buttonIn('engagement', 'Add')).toBeDefined();
  });

  it('hides a declined suggestion for this game, including after a remount', () => {
    render(vi.fn());
    act(() => buttonIn('share', 'Not needed')?.click());
    expect(container.querySelector('[data-capability="share"]')).toBeNull();
    act(() => root.unmount());
    root = createRoot(container);
    render(vi.fn());
    expect(container.querySelector('[data-capability="share"]')).toBeNull();
  });

  it('disables adding while the Agent is running', () => {
    render(vi.fn(), true);
    expect(buttonIn('engagement', 'Add')?.disabled).toBe(true);
  });
});
