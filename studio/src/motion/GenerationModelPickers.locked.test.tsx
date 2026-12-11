// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Model, ProviderState } from '../../../shared/gateway';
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

  it.each(['free', 'go'] as const)(
    'does not show a Free badge for %s accounts when Flare / Seedream 5.0 Flash are not server-entitled',
    async plan => {
      const onChoose = vi.fn();
      const flare: Model = {
        id: 'account:gpt-image-2.6-flare',
        provider: 'account',
        modelId: 'gpt-image-2.6-flare',
        label: 'GPT Image 2.6 Flare',
        modality: 'image',
        mode: 'text-to-image',
        source: 'builtin',
      };
      const seedreamFlash: Model = {
        id: 'account:seedream-5.0-flash',
        provider: 'account',
        modelId: 'seedream-5.0-flash',
        label: 'Seedream 5.0 Flash',
        modality: 'image',
        mode: 'text-to-image',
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
          plan,
          entitledModelIds: [],
        },
      ];

      await act(async () => {
        root.render(
          <I18nProvider initialLocale="en">
            <CreationModelPicker
              models={[flare, seedreamFlash]}
              providers={providers}
              selected={flare}
              account={{ state: 'signed-in', plan, balance: '10', billingUnavailable: false }}
              modelHeading={<span>Model</span>}
              disabled={false}
              accountPrompt="upgrade"
              onChoose={onChoose}
            />
          </I18nProvider>,
        );
      });

      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]')!;
      expect(trigger.querySelector('[data-testid="picker-free-badge"]')).toBeNull();
      expect(trigger.querySelector('[data-testid="picker-lock-plus"]')?.textContent).toBe('Plus');

      await act(async () => { trigger.click(); });
      const options = [...document.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
      expect(options).toHaveLength(2);
      for (const option of options) {
        expect(option.getAttribute('data-locked')).toBe('true');
        expect(option.querySelector('[data-testid="picker-option-free-badge"]')).toBeNull();
        expect(option.querySelector('[data-testid="picker-option-lock-plus"]')?.textContent).toBe('Plus');
      }
    },
  );

  it('shows the Free badge and keeps Flare selectable when the account provider explicitly entitles it', async () => {
    const onChoose = vi.fn();
    const flare: Model = {
      id: 'account:gpt-image-2.6-flare',
      provider: 'account',
      modelId: 'gpt-image-2.6-flare',
      label: 'GPT Image 2.6 Flare',
      modality: 'image',
      mode: 'text-to-image',
      source: 'live',
    };
    const sunburst: Model = {
      id: 'account:gpt-image-2.6-sunburst',
      provider: 'account',
      modelId: 'gpt-image-2.6-sunburst',
      label: 'GPT Image 2.6 Sunburst',
      modality: 'image',
      mode: 'text-to-image',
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
        plan: 'go',
        entitledModelIds: [flare.id],
      },
    ];

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <CreationModelPicker
            models={[flare, sunburst]}
            providers={providers}
            selected={sunburst}
            account={{ state: 'signed-in', plan: 'go', balance: '10', billingUnavailable: false }}
            modelHeading={<span>Model</span>}
            disabled={false}
            accountPrompt="upgrade"
            onChoose={onChoose}
          />
        </I18nProvider>,
      );
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Generation model"]')!;
    expect(trigger.querySelector('[data-testid="picker-lock-plus"]')?.textContent).toBe('Plus');

    await act(async () => { trigger.click(); });
    const options = [...document.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
    const flareOption = options.find(el => el.textContent?.includes('GPT Image 2.6 Flare'))!;
    const sunburstOption = options.find(el => el.textContent?.includes('GPT Image 2.6 Sunburst'))!;
    expect(flareOption.getAttribute('data-locked')).toBeNull();
    expect(flareOption.querySelector('[data-testid="picker-option-free-badge"]')?.textContent).toBe('Free');
    expect(sunburstOption.getAttribute('data-locked')).toBe('true');
    expect(sunburstOption.querySelector('[data-testid="picker-option-lock-plus"]')?.textContent).toBe('Plus');

    await act(async () => { flareOption.click(); });
    expect(onChoose).toHaveBeenCalledExactlyOnceWith(flare.id);
  });
});
