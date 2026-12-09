// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { clearDesignCatalogCache } from '../design/designClient';
import { I18nProvider } from '../i18n/I18n';
import { invalidateAssetListCache } from '../motion/assetClient';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { ComposerMentionMenu } from './ComposerMentionMenu';
import { clearSuperAgentCache } from './superAgentClient';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let container: HTMLDivElement | null = null;
let anchor: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  clearSuperAgentCache();
  invalidateAssetListCache();
  clearDesignCatalogCache();
  container = document.body.appendChild(document.createElement('div'));
  anchor = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  if (root) act(() => { root!.unmount(); });
  root = null;
  container?.remove();
  anchor?.remove();
  container = null;
  anchor = null;
  clearSuperAgentCache();
  invalidateAssetListCache();
  clearDesignCatalogCache();
  setCachedCloudDisklessMode(null);
  setCloudAuthHint(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function createCloudFetchStub(requestedUrls: string[]) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    requestedUrls.push(url);
    if (url.includes('/super-agent/files')) {
      return jsonResponse({
        items: [
          {
            id: 'game:g1:a/x.json',
            kind: 'file',
            title: 'x.json',
            subtitle: 'a',
            filePath: 'a/x.json',
            rootKey: 'game:g1',
            mimeType: 'application/json',
          },
          {
            id: 'game:g1:b/x.json',
            kind: 'file',
            title: 'x.json',
            subtitle: 'b',
            filePath: 'b/x.json',
            rootKey: 'game:g1',
            mimeType: 'application/json',
          },
        ],
      });
    }
    if (url.includes('/super-agent/resources')) {
      return jsonResponse({
        items: [
          {
            id: 'g1',
            kind: 'game-project',
            title: 'Neon Hopper',
            subtitle: 'platformer · Single player',
          },
        ],
        counts: {
          assets: 0,
          brandKits: 0,
          officialBrandKits: 0,
          motionTemplates: 0,
          designTemplates: 0,
          skills: 0,
          designSkills: 0,
          designProjects: 0,
          motionProjects: 0,
          mediaProvidersAvailable: 0,
          workflows: 0,
          models: 0,
          games: 1,
        },
      });
    }
    if (url.includes('/phase1/call') && init?.method === 'POST') {
      return jsonResponse({
        assets: [
          {
            id: 'asset-hero-1',
            name: 'Hero Sprite Sheet',
            modality: 'image',
            currentVersionId: 'ver-1',
            versions: [{ id: 'ver-1', model: 'gpt-image-1', source: 'generated' }],
          },
        ],
        total: 1,
      });
    }
    if (url.includes('/template-catalog')) {
      return jsonResponse({
        items: [
          {
            id: 'kinetic-launch',
            title: 'Kinetic Launch Reel',
            subtitle: 'Product launch',
            collection: 'launch',
            posterUrl: '/motion-api/templates/kinetic-launch/poster.webp',
            tags: ['launch'],
          },
        ],
        total: 1,
        next: null,
      });
    }
    if (url.includes('/design/catalog/templates')) {
      return jsonResponse({
        items: [
          {
            id: 'saas-landing-01',
            title: 'SaaS Hero Landing',
            description: 'Clean landing page',
            scenario: 'website',
            category: 'marketing',
            tags: ['saas'],
            entry: 'index.html',
            previewUrl: '/motion-api/design/catalog/templates/saas-landing-01/preview/',
            examplePrompt: null,
            license: 'MIT',
            source: 'builtin',
          },
        ],
        nextCursor: null,
      });
    }
    if (url.includes('/design/projects')) {
      return jsonResponse({
        projects: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            title: 'Launch Microsite',
            scenario: 'website',
            entry: 'index.html',
            designSystemId: null,
            templateId: null,
            source: 'blank',
            createdAt: 1,
            updatedAt: 2,
            trashedAt: null,
            revision: 'r1',
            versionId: null,
            versionLabel: null,
          },
        ],
      });
    }
    return jsonResponse({});
  });
}

describe('ComposerMentionMenu in cloud diskless mode (CTX-05, CTX-08, CTX-09)', () => {
  it('shows disambiguated workspace file paths, cloud library assets, cloud templates, and cloud projects', async () => {
    setCachedCloudDisklessMode(true);
    setCloudAuthHint('signed-in');

    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', createCloudFetchStub(requestedUrls));

    const selectedItems: SuperAgentResourceAttachment[] = [];
    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <ComposerMentionMenu
            open
            source="plus"
            anchorRef={{ current: anchor }}
            query=""
            category="all"
            selected={[]}
            activeArtifacts={[]}
            conversations={[]}
            currentChatId="chat-ctx"
            onQueryChange={vi.fn()}
            onSelectItem={item => { selectedItems.push(item); }}
            onUploadFiles={vi.fn()}
            onUploadFolder={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush(8);

    const text = document.body.textContent ?? '';
    // CTX-05: disambiguated relative file paths
    expect(text).toContain('a/x.json');
    expect(text).toContain('b/x.json');
    // CTX-08: cloud library asset
    expect(text).toContain('Hero Sprite Sheet');
    // CTX-09: cloud Motion and Design templates
    expect(text).toContain('Kinetic Launch Reel');
    expect(text).toContain('SaaS Hero Landing');
    // Cloud Game & Design projects
    expect(text).toContain('Neon Hopper');
    expect(text).toContain('Launch Microsite');

    // Selecting each duplicate-basename file emits its distinct relative filePath
    const buttons = [...document.body.querySelectorAll<HTMLButtonElement>('button.om-sa-mention-row')];
    const btnA = buttons.find(btn => btn.textContent?.includes('a/x.json'))!;
    const btnB = buttons.find(btn => btn.textContent?.includes('b/x.json'))!;
    const btnAsset = buttons.find(btn => btn.textContent?.includes('Hero Sprite Sheet'))!;
    const btnTpl = buttons.find(btn => btn.textContent?.includes('Kinetic Launch Reel'))!;
    const btnDesignTpl = buttons.find(btn => btn.textContent?.includes('SaaS Hero Landing'))!;
    expect(btnA).toBeTruthy();
    expect(btnB).toBeTruthy();
    expect(btnAsset).toBeTruthy();
    expect(btnTpl).toBeTruthy();
    expect(btnDesignTpl).toBeTruthy();

    await act(async () => {
      btnA.click();
      btnB.click();
      btnAsset.click();
      btnTpl.click();
      btnDesignTpl.click();
    });

    expect(selectedItems.map(item => [item.kind, item.filePath ?? item.id])).toEqual([
      ['file', 'a/x.json'],
      ['file', 'b/x.json'],
      ['asset', 'asset-hero-1'],
      ['motion-template', 'kinetic-launch'],
      ['design-template', 'saas-landing-01'],
    ]);
    expect(selectedItems[2]?.versionId).toBe('ver-1');
  });

  it('skips private cloud assets and design projects for guests while keeping public templates available', async () => {
    setCachedCloudDisklessMode(true);
    setCloudAuthHint('guest');

    const requestedUrls: string[] = [];
    vi.stubGlobal('fetch', createCloudFetchStub(requestedUrls));

    await act(async () => {
      root!.render(
        <I18nProvider initialLocale="en">
          <ComposerMentionMenu
            open
            source="plus"
            anchorRef={{ current: anchor }}
            query=""
            category="all"
            selected={[]}
            activeArtifacts={[]}
            conversations={[]}
            currentChatId="chat-guest"
            onQueryChange={vi.fn()}
            onSelectItem={vi.fn()}
            onUploadFiles={vi.fn()}
            onUploadFolder={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    await flush(8);

    const text = document.body.textContent ?? '';
    expect(text).toContain('Kinetic Launch Reel');
    expect(text).toContain('SaaS Hero Landing');
    expect(text).not.toContain('Hero Sprite Sheet');
    expect(text).not.toContain('Launch Microsite');
    expect(requestedUrls.some(url => url.includes('/phase1/call'))).toBe(false);
    expect(requestedUrls.some(url => url.includes('/design/projects'))).toBe(false);
  });
});
