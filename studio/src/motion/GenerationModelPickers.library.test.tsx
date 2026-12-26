// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Model } from '../../../shared/gateway';
import { I18nProvider } from '../i18n/I18n';
import { GenerationModelPickers } from './GenerationModelPickers';

const image: Model = {
  id: 'opendesign:gpt-image-2', provider: 'opendesign', modelId: 'gpt-image-2', label: 'gpt-image-2',
  modality: 'image', mode: 'text-to-image', source: 'live',
};

async function openModels(second: Model) {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const onChoose = vi.fn();
  const close = async () => { await act(async () => root.unmount()); host.remove(); };
  await act(async () => root.render(<I18nProvider initialLocale="en">
    <GenerationModelPickers models={[image, second]} preferred={image} modelHeading="Model" disabled={false} onChoose={onChoose} />
  </I18nProvider>));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]')!.click());
  return { items: [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')], onChoose, close };
}

it('aligns the library picker to the start and shows shared model metadata once', async () => {
  const second = { ...image, id: 'opendesign:seedream', label: 'seedream', modelId: 'seedream' };
  const { items, onChoose, close } = await openModels(second);
  try {
    const trigger = document.querySelector('button[aria-label="Generation model"]')!;
    expect(trigger.classList.contains('justify-start')).toBe(true);
    expect(document.querySelector('[role="menu"]')?.textContent?.match(/opendesign · text-to-image/g)).toHaveLength(1);
    expect(items.map(item => item.textContent)).toEqual([image.label, second.label]);
    for (const item of items) expect(item.querySelector(':scope > [data-slot="dropdown-item-icon"]')).toBeTruthy();
    expect(items[0].getAttribute('aria-checked')).toBe('true');
    await act(async () => items[1].click());
    expect(onChoose).toHaveBeenCalledWith(second.id);
  } finally { await close(); }
});

it('keeps differing providers and modes visible for identical model names', async () => {
  const { items, close } = await openModels({ ...image, id: 'account:edit', provider: 'account', mode: 'image-to-image' });
  try {
    expect(items[0].textContent).toContain('opendesign · text-to-image');
    expect(items[1].textContent).toContain('account · image-to-image');
  } finally { await close(); }
});
