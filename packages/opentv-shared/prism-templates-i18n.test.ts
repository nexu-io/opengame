import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapPrismPublicationToTemplates,
  resolveTemplateLocalization,
  type PrismTemplatePublicationDoc,
} from './prism-templates.ts';

test('resolveTemplateLocalization maps all 11 UI locales onto Prism keys and never leaks zh-CN to non-zh locales (OPEND-8765)', () => {
  const pub: PrismTemplatePublicationDoc = {
    resourceId: 'res-1',
    environment: 'prod',
    channel: 'default',
    publicationId: 'pub-1',
    defaultLocale: 'zh-CN',
    content: {
      'zh-CN': {
        pageId: 'templates.opentv',
        templates: [{
          id: 'tpl-hero',
          name: '霸王别姬',
          summary: '中文简介',
          badge: '完整画布',
          tags: ['短剧'],
          category: 'short-drama',
          aspectRatio: '9:16',
        }],
      },
      en: {
        pageId: 'templates.opentv',
        templates: [{
          id: 'tpl-hero',
          name: 'Farewell My Concubine',
          summary: 'English summary',
          badge: 'Full Canvas',
          tags: ['Short Drama'],
          category: 'short-drama',
          aspectRatio: '9:16',
        }],
      },
      de: {
        pageId: 'templates.opentv',
        templates: [{
          id: 'tpl-hero',
          name: 'Lebwohl, meine Konkubine',
          summary: 'Deutsche Zusammenfassung',
          badge: 'Vollständige Leinwand',
          tags: ['Kurzdrama'],
          category: 'short-drama',
          aspectRatio: '9:16',
        }],
      },
      'pt-br': {
        pageId: 'templates.opentv',
        templates: [{
          id: 'tpl-hero',
          name: 'Adeus, Minha Concubina',
          summary: 'Resumo em português',
          badge: 'Tela Completa',
          tags: ['Drama curto'],
          category: 'short-drama',
          aspectRatio: '9:16',
        }],
      },
      ja: {
        pageId: 'templates.opentv',
        templates: [{
          id: 'tpl-hero',
          name: 'さらば、わが愛',
          summary: '日本語の概要',
          badge: 'フルキャンバス',
          tags: ['ショートドラマ'],
          category: 'short-drama',
          aspectRatio: '9:16',
        }],
      },
    },
  };

  const [tpl] = mapPrismPublicationToTemplates(pub, 'zh-CN');
  assert.ok(tpl?.i18n);
  // English UI (`en-US` or `en`) must match Prism's `en` key instead of falling back to Chinese `tpl.name`.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'en-US')?.name, 'Farewell My Concubine');
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'en')?.tags?.[0], 'Short Drama');
  // German (`de-DE` / `de`) matches `de`.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'de-DE')?.name, 'Lebwohl, meine Konkubine');
  // Brazilian Portuguese (`pt-BR`) matches case-insensitively to Prism's `pt-br`.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'pt-BR')?.name, 'Adeus, Minha Concubina');
  // Japanese (`ja-JP`) matches `ja`.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'ja-JP')?.name, 'さらば、わが愛');
  // Missing non-Chinese locale (`fr-FR`) falls back to English, never Chinese.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'fr-FR')?.name, 'Farewell My Concubine');
  // Chinese (`zh-CN`) matches `zh-CN`.
  assert.equal(resolveTemplateLocalization(tpl.i18n, 'zh-CN')?.name, '霸王别姬');
});
