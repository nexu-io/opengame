// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model, ProviderState } from '../../../shared/gateway';
import { buildOpenDesignPreviewModels } from '../../../shared/opendesign-preview-catalog';
import { I18nProvider } from '../i18n/I18n';
import { CreationModelPicker } from './GenerationModelPickers';

describe('CreationModelPicker locked account model gating', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('invokes onLockedModelClick instead of onChoose in video-hero layout for locked account models', async () => {
    const onChoose = vi.fn();
    const onLockedModelClick = vi.fn();

    const lockedVideoModel: Model = {
      id: 'account:seedance-2-5',
      provider: 'account',
      modelId: 'seedance-2-5',
      label: 'SeeDance 2.5',
      modality: 'video',
      mode: 'text-to-video',
      source: 'builtin',
    };
    const providers: ProviderState[] = [
      {
        id: 'account',
        label: 'OpenDesign',
        available: true,
        configured: true,
        credentialSource: 'account',
        mediaEntitlement: 'not-included',
        plan: 'free',
        entitledModelIds: [],
      },
    ];

    await act(async () => {
      root.render(
        <I18nProvider>
          <CreationModelPicker
            models={[lockedVideoModel]}
            providers={providers}
            selected={lockedVideoModel}
            modelHeading={<span>Model</span>}
            disabled={false}
            accountPrompt="upgrade"
            layout="video-hero"
            onChoose={onChoose}
            onLockedModelClick={onLockedModelClick}
          />
        </I18nProvider>,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]');
    expect(trigger).not.toBeNull();
    await act(async () => { trigger!.click(); });

    const lockedOption = document.querySelector<HTMLButtonElement>('button[role="option"][data-locked="true"]');
    expect(lockedOption).not.toBeNull();
    await act(async () => { lockedOption!.click(); });

    expect(onLockedModelClick).toHaveBeenCalledWith(lockedVideoModel);
    expect(onChoose).not.toHaveBeenCalled();
  });


  it.each(['free', 'plus'] as const)('keeps the NB3 Lite choice available and gates only the flagship for %s', async plan => {
    const onChoose = vi.fn();
    const onLockedModelClick = vi.fn();
    const models = buildOpenDesignPreviewModels();
    const lite: Model = { ...models.find(model => model.modelId === 'nano-banana-3-lite')!, source: 'live' };
    const flagship: Model = {
      id: 'opendesign:nano-banana-3', provider: 'opendesign', modelId: 'nano-banana-3',
      label: 'Nano Banana 3', modality: 'image', mode: 'text-to-image',
      source: plan === 'free' ? 'builtin' : 'live',
    };
    const providers: ProviderState[] = [{
      id: 'opendesign',
      label: 'OpenDesign',
      available: true,
      configured: true,
      credentialSource: 'environment',
      plan,
      mediaEntitlement: plan === 'free' ? 'not-included' : 'included',
      signupGrantState: plan === 'free' ? 'active' : 'none',
      signupGrantExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      entitledModelIds: plan === 'free' ? [lite.id] : [lite.id, flagship.id],
    }];
    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <CreationModelPicker models={[lite, flagship]} providers={providers} selected={lite}
            modelHeading={<span>Model</span>} disabled={false} hideProvider
            onChoose={onChoose} onLockedModelClick={onLockedModelClick} />
        </I18nProvider>,
      );
    });

    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]')!.click());
    const options = [...document.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
    const liteOption = options.find(option => option.textContent?.includes(lite.label))!;
    const flagshipOption = options.find(option => option !== liteOption && option.textContent?.includes(flagship.label))!;
    expect(liteOption.getAttribute('data-locked')).toBeNull();
    expect(flagshipOption.getAttribute('data-locked')).toBe(plan === 'free' ? 'true' : null);
    await act(async () => flagshipOption.click());
    if (plan === 'free') {
      expect(onLockedModelClick).toHaveBeenCalledExactlyOnceWith(flagship);
      expect(onChoose).not.toHaveBeenCalled();
    } else {
      expect(onChoose).toHaveBeenCalledExactlyOnceWith(flagship.id);
      expect(onLockedModelClick).not.toHaveBeenCalled();
    }
  });
});
