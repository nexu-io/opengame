// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider, ensureLocaleLoaded, languages, translate } from '../i18n/I18n';
import { resolveBootLoadingLabel } from '../bootLoading';
import { MotionLoading } from './MotionLoading';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('MotionLoading', () => {
  it('localizes the loading slogan across every supported locale and matches the boot shell', async () => {
    for (const { locale } of languages) {
      await ensureLocaleLoaded(locale);
      const translated = translate(locale, 'Make game great again');
      expect(translated.trim(), locale).not.toBe('');
      if (locale === 'en') {
        expect(translated).toBe('Make game great again');
      } else {
        expect(translated, locale).not.toBe('Make game great again');
      }
      expect(resolveBootLoadingLabel(locale), locale).toBe(translated);
    }
  });

  it('renders the localized default slogan and allows custom label overrides', async () => {
    await ensureLocaleLoaded('zh-CN');
    act(() => {
      root.render(
        <I18nProvider key="zh-CN" initialLocale="zh-CN">
          <MotionLoading />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('让游戏再次伟大');

    act(() => {
      root.render(
        <I18nProvider key="en" initialLocale="en">
          <MotionLoading />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Make game great again');

    act(() => {
      root.render(
        <I18nProvider key="custom" initialLocale="zh-CN">
          <MotionLoading label="Custom loading" />
        </I18nProvider>,
      );
    });
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Custom loading');
  });
});
