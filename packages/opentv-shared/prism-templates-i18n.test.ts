import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mapPrismPublicationToTemplates,
  resolveTemplateLocalization,
  type PrismTemplatePublicationDoc,
} from './prism-templates.ts';
import { getLocalizedInteractiveTemplates } from './interactive-templates.ts';
import { getMaterialPresetPromptSnippet, OFFICIAL_MATERIAL_PRESETS } from './material-presets.ts';
import { BUILTIN_WORKFLOW_TEMPLATES } from './builtin-workflow-templates.ts';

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

test('OPEND-8765: interactive templates & categories localize cleanly to English with zero CJK bleed', () => {
  const enTemplates = getLocalizedInteractiveTemplates('en-US');
  assert.equal(enTemplates.length, 7);
  const cjk = /[\u4e00-\u9fff]/;
  for (const item of enTemplates) {
    assert.equal(cjk.test(item.title), false, `title leaked CJK: ${item.title}`);
    assert.equal(cjk.test(item.description), false, `description leaked CJK: ${item.description}`);
    assert.equal(cjk.test(item.category ?? ''), false, `category leaked CJK: ${item.category}`);
    for (const tag of item.tags) {
      assert.equal(cjk.test(tag), false, `tag leaked CJK: ${tag}`);
    }
  }
  const zhTemplates = getLocalizedInteractiveTemplates('zh-CN');
  assert.equal(zhTemplates.find(t => t.id === 'midnight-station')?.title, '午夜末班车');
});

test('OPEND-8859: material presets return Chinese prompts in zh-CN locale and English prompts in en-US locale', () => {
  const linYe = OFFICIAL_MATERIAL_PRESETS.find(p => p.id === 'char-linye-detective')!;
  assert.ok(linYe);
  assert.match(getMaterialPresetPromptSnippet(linYe, 'zh-CN'), /[\u4e00-\u9fff]/);
  assert.doesNotMatch(getMaterialPresetPromptSnippet(linYe, 'en-US'), /[\u4e00-\u9fff]/);
  for (const preset of OFFICIAL_MATERIAL_PRESETS) {
    assert.match(
      getMaterialPresetPromptSnippet(preset, 'zh-CN'),
      /[\u4e00-\u9fff]/,
      `Official preset ${preset.id} missing Chinese promptSnippetZh`,
    );
  }
});

test('OPEND-8875: built-in short-drama & comic-changan workflow templates expose story keywords and cloud-compatible models/voices', () => {
  const shortDrama = BUILTIN_WORKFLOW_TEMPLATES.find(t => t.id === 'tpl-short-drama-9x16')!;
  const changan = BUILTIN_WORKFLOW_TEMPLATES.find(t => t.id === 'tpl-comic-changan-16x9')!;
  assert.ok(shortDrama && changan);
  assert.ok(shortDrama.name.includes('霓虹雨夜') && shortDrama.tags.includes('霓虹雨夜'));
  assert.ok(changan.name.includes('赛博长安') && changan.tags.includes('赛博长安'));
  for (const tpl of [shortDrama, changan]) {
    for (const node of tpl.nodes) {
      const model = String((node.data as Record<string, unknown>)?.model ?? '');
      assert.equal(model.includes('minimax/h3'), false, `${tpl.id}/${node.id} must not default to unavailable MiniMax H3`);
      assert.equal(model.includes('gemini-2.5-flash-tts'), false, `${tpl.id}/${node.id} must not default to English Gemini TTS`);
    }
    const tts = tpl.nodes.find(n => n.type === 'audio');
    assert.equal((tts?.data as Record<string, unknown>)?.model, 'byteplus-tts-2');
    assert.match(String((tts?.data as Record<string, unknown>)?.voiceId ?? ''), /^zh_/);
  }
});
