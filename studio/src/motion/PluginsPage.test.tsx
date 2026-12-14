// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { I18nProvider, type Locale } from '../i18n/I18n';
import { ensureLocaleLoaded, ensureLocaleNamespaces } from '../i18n/I18n';
import { PluginsPage } from './PluginsPage';
import { mcpClients, supportsLocalConnection } from './mcpClients';

vi.mock('./useWorkspace', () => ({
  motionApi: vi.fn().mockRejectedValue(new Error('Offline test')),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const info = {
  name: 'OpenMotion',
  version: '1.2.3',
  previewUrl: 'http://127.0.0.1:4567',
  dataDirectory: '/fixture/data',
  transport: { type: 'stdio', command: 'node', args: ['/fixture/mcp.ts'], cwd: '/fixture', env: { APP_DATA_DIR: '/fixture/data' } },
  tools: [],
};

let root: Root | undefined;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mount(locale: Locale = 'en', onOpenMcp = vi.fn(), onOpenAllSkills = vi.fn()) {
  if (locale !== 'en') {
    await ensureLocaleLoaded(locale);
  }
  function Harness() {
    const [skillId, setSkillId] = useState<string | null>(null);
    return (
      <I18nProvider initialLocale={locale}>
        <PluginsPage
          skillId={skillId}
          onSkillChange={setSkillId}
          onOpenMcp={onOpenMcp}
          onOpenAllSkills={onOpenAllSkills}
        />
      </I18nProvider>
    );
  }
  await act(async () => {
    root!.render(<Harness />);
  });
  return { onOpenMcp, onOpenAllSkills };
}

it('renders supported MCP products and opens the existing connection dialog when a product card is clicked', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(info)));
  const onOpenMcp = vi.fn();
  await mount('en', onOpenMcp);

  const mcpCards = host.querySelectorAll('.om-plugins-mcp-card');
  expect(mcpCards).toHaveLength(mcpClients.filter(supportsLocalConnection).length);

  const cursorCard = host.querySelector<HTMLButtonElement>('[data-client-id="cursor"]')!;
  expect(cursorCard).toBeTruthy();

  await act(async () => {
    cursorCard.click();
  });

  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain('Connect Agent');
  expect(dialog?.textContent).toContain('Cursor');

  const fullGuideBtn = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')]
    .find(btn => btn.textContent?.includes('Full MCP guide'))!;
  await act(async () => {
    fullGuideBtn.click();
  });
  expect(onOpenMcp).toHaveBeenCalledWith('cursor');
});

it('renders featured skills and opens the existing skill detail drawer on click', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  const copy = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
  await mount('en');

  const skillCards = host.querySelectorAll('.om-skill-gallery-card');
  expect(skillCards.length).toBe(12);

  const firstSkill = skillCards[0] as HTMLButtonElement;
  await act(async () => {
    firstSkill.click();
  });

  const detail = host.querySelector('.om-skill-detail');
  expect(detail).toBeTruthy();
  expect(detail?.getAttribute('aria-hidden')).toBeNull();

  const copyBtn = [...host.querySelectorAll<HTMLButtonElement>('.om-skill-detail button')]
    .find(btn => btn.textContent?.includes('Copy for Agent'))!;
  await act(async () => {
    copyBtn.click();
  });
  expect(copy).toHaveBeenCalledOnce();
});

it('localizes headings in zh-CN', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  await mount('zh-CN');
  expect(host.querySelector('h1')?.textContent).toBe('插件');
  expect(host.textContent).toContain('MCP 支持产品');
  expect(host.textContent).toContain('热门 Skill 精选');
});
