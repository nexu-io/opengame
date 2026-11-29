// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import { SimpleMarkdown } from './SimpleMarkdown';
import { parseStudioBreadcrumb, parseStudioNavigationHref } from './studioNavigation';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

describe('SimpleMarkdown lists', () => {
  it('renders ordered lists and preserves start numbering across interleaved code blocks', () => {
    const md = [
      '1. **First step**',
      '2. **Second step**',
      '3. **Third step**',
      '',
      '```sql',
      'select 1;',
      '```',
      '',
      '4. **Fourth step**',
      '5. **Fifth step**',
    ].join('\n');

    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <SimpleMarkdown content={md} />
        </I18nProvider>,
      );
    });

    const lists = Array.from(container.querySelectorAll<HTMLOListElement>('ol.om-sa-md-list'));
    expect(lists.length).toBe(2);
    expect(lists[0].getAttribute('start')).toBeNull();
    expect(lists[0].querySelectorAll('li').length).toBe(3);
    expect(lists[1].getAttribute('start')).toBe('4');
    expect(lists[1].querySelectorAll('li').length).toBe(2);
  });

  it('renders unordered lists and task checkboxes', () => {
    const md = [
      '- Bullet one',
      '* Bullet two',
      '+ Bullet three',
      '',
      '- [x] Done task',
      '- [ ] Open task',
    ].join('\n');

    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <SimpleMarkdown content={md} />
        </I18nProvider>,
      );
    });

    const lists = Array.from(container.querySelectorAll<HTMLUListElement>('ul.om-sa-md-list'));
    expect(lists.length).toBe(2);
    expect(lists[0].querySelectorAll('li').length).toBe(3);
    expect(lists[1].querySelectorAll('li.om-sa-md-task').length).toBe(2);
  });
});

describe('SimpleMarkdown Studio deep links & breadcrumbs', () => {
  it('routes explicit studio:// links and auto-detected Studio breadcrumbs through onOpenWebUrl', () => {
    const opened: string[] = [];
    const onOpenWebUrl = vi.fn((url: string) => {
      opened.push(url);
    });

    const md = [
      '1. Open [Cloud Settings](studio://cloud/settings) or visit [Supabase Docs](https://supabase.com/docs).',
      '2. 在 Game Studio 打开 云端 (Cloud) → 设置 (Settings)，填入 URL。',
      '3. 在 Game Studio 打开 Cloud → Database → `game_saves` → Schema → Copy SQL。',
    ].join('\n');

    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <SimpleMarkdown content={md} onOpenWebUrl={onOpenWebUrl} />
        </I18nProvider>,
      );
    });

    const studioButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button.om-sa-studio-link'));
    expect(studioButtons.length).toBe(3);
    expect(studioButtons.map(btn => btn.textContent)).toEqual([
      'Cloud Settings',
      '云端 (Cloud) → 设置 (Settings)',
      'Cloud → Database → game_saves → Schema → Copy SQL',
    ]);

    act(() => {
      studioButtons.forEach(btn => btn.click());
    });

    expect(opened).toEqual([
      'studio://cloud/settings',
      'studio://cloud/settings',
      'studio://cloud/database?table=game_saves&view=schema',
    ]);

    const externalLink = container.querySelector<HTMLAnchorElement>('a.om-sa-link');
    expect(externalLink?.getAttribute('href')).toBe('https://supabase.com/docs');
    act(() => {
      externalLink?.click();
    });
    expect(opened[3]).toBe('https://supabase.com/docs');
  });

  it('parses studio:// and openmotion://studio/ deep-link targets cleanly', () => {
    expect(parseStudioNavigationHref('studio://cloud/database?table=game_saves&view=schema')).toEqual({
      kind: 'cloud',
      section: 'database',
      table: 'game_saves',
      view: 'schema',
    });
    expect(parseStudioNavigationHref('studio://cloud/database?subpage=sql-editor')).toEqual({
      kind: 'cloud',
      section: 'database',
      subpage: 'sql-editor',
    });
    expect(parseStudioNavigationHref('studio://cloud/policies')).toEqual({
      kind: 'cloud',
      section: 'database',
      subpage: 'policies',
    });
    expect(parseStudioNavigationHref('openmotion://studio/code/sdk/game-bridge.js')).toEqual({
      kind: 'code',
      filePath: 'sdk/game-bridge.js',
    });
    expect(parseStudioNavigationHref('studio://publish')).toEqual({ kind: 'publish' });
    expect(parseStudioNavigationHref('https://example.com')).toBeNull();
    expect(parseStudioBreadcrumb('Cloud → Functions')).toEqual({ kind: 'cloud', section: 'functions' });
  });

  it('renders nested bold, italic, inline code, external links, and Studio breadcrumbs without leaking raw delimiters', () => {
    const opened: string[] = [];
    const onOpenWebUrl = vi.fn((url: string) => {
      opened.push(url);
    });

    const md = [
      '2. **连接游戏。** 在 Game Studio 打开 **云端 (Cloud) → 设置 (Settings)**，填入 URL。',
      '3. **创建存档表。** 在 Game Studio 打开 **Cloud → Database → `game_saves` → Schema → Copy SQL**。',
      '4. Visit [**Supabase `anon` Docs**](https://supabase.com/docs) and **[Cloud Functions](studio://cloud/functions)** with **bold *and italic* text**.',
    ].join('\n');

    act(() => {
      root.render(
        <I18nProvider initialLocale="en">
          <SimpleMarkdown content={md} onOpenWebUrl={onOpenWebUrl} />
        </I18nProvider>,
      );
    });

    // Zero raw markdown asterisks or backticks may leak into visible text.
    expect(container.textContent).not.toContain('**');
    expect(container.textContent).not.toContain('`');

    const studioButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('button.om-sa-studio-link'));
    expect(studioButtons.length).toBe(3);
    expect(studioButtons[0].closest('strong')).not.toBeNull();
    expect(studioButtons[1].closest('strong')).not.toBeNull();
    expect(studioButtons[1].querySelector('code.om-sa-inline-code')?.textContent).toBe('game_saves');
    expect(studioButtons[2].closest('strong')).not.toBeNull();

    const externalLink = container.querySelector<HTMLAnchorElement>('a.om-sa-link');
    expect(externalLink?.getAttribute('href')).toBe('https://supabase.com/docs');
    expect(externalLink?.querySelector('strong')).not.toBeNull();
    expect(externalLink?.querySelector('code.om-sa-inline-code')?.textContent).toBe('anon');

    const em = container.querySelector('strong em');
    expect(em?.textContent).toBe('and italic');

    act(() => {
      studioButtons.forEach(btn => btn.click());
      externalLink?.click();
    });

    expect(opened).toEqual([
      'studio://cloud/settings',
      'studio://cloud/database?table=game_saves&view=schema',
      'studio://cloud/functions',
      'https://supabase.com/docs',
    ]);
  });
});
