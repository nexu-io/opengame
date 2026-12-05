// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { SuperAgentArtifact } from '../../../shared/super-agent';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { PreviewLink, PreviewLinkContext } from './PreviewLink';
import { SimpleMarkdown } from './SimpleMarkdown';
import {
  isRelativeInternalAppHref,
  resolveInternalArtifactRoute,
  rewriteInternalPreviewHref,
} from './internalLinkRouting';

const ORIGIN = 'http://127.0.0.1:5176';
const BACKEND_ORIGIN = 'http://127.0.0.1:4176';
const MOTION_ID = '9d57f58a-9af2-4521-b754-21de2a2d6154';
const SESSION_ID = '2d74c662-3c49-49a5-b86c-dc30df2ad764';
const DESIGN_ID = '25f154dc-5079-4f56-89ef-4f30677360f9';
const GAME_ID = 'e79e4af3-14c9-4f38-b4bc-e86db4434b33';
const EXPORT_ID = '5cda4c20-7980-4794-b564-7329dd479f2a';

const baseArtifacts: SuperAgentArtifact[] = [
  {
    id: `motion:${MOTION_ID}`,
    kind: 'motion-project',
    title: '今天，来喝杯咖啡',
    projectId: MOTION_ID,
    createdAt: 1,
    updatedAt: 1,
  },
  {
    id: `design:${DESIGN_ID}`,
    kind: 'design-project',
    title: 'Coffee Landing',
    projectId: DESIGN_ID,
    url: `/motion-api/design/raw/${DESIGN_ID}/index.html`,
    createdAt: 2,
    updatedAt: 2,
  },
  {
    id: `game:${GAME_ID}`,
    kind: 'game-project',
    title: 'Coffee Dash',
    projectId: GAME_ID,
    url: `/motion-api/games/${GAME_ID}/play/index.html`,
    createdAt: 3,
    updatedAt: 3,
  },
  {
    id: `export:${EXPORT_ID}`,
    kind: 'motion-export',
    title: 'Exported MP4',
    jobId: EXPORT_ID,
    projectId: MOTION_ID,
    downloadUrl: `/api/exports/${EXPORT_ID}/file`,
    createdAt: 4,
    updatedAt: 4,
  },
];

describe('resolveInternalArtifactRoute — editor & artifact links open in right-pane editor/preview', () => {
  it('routes Motion editor links across same origin, backend origin, and stale loopback ports to the native Motion editor', () => {
    const stalePortUrl = `http://127.0.0.1:5183/editor/${MOTION_ID}?session=${SESSION_ID}&embed=1#project/${MOTION_ID}`;
    expect(resolveInternalArtifactRoute(stalePortUrl, baseArtifacts, ORIGIN, [BACKEND_ORIGIN])).toEqual({
      kind: 'artifact',
      artifactId: `motion:${MOTION_ID}`,
    });

    const otherMotionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    expect(
      resolveInternalArtifactRoute(
        `http://127.0.0.1:5183/editor/${otherMotionId}?session=${SESSION_ID}&embed=1#project/${otherMotionId}`,
        baseArtifacts,
        ORIGIN,
        [BACKEND_ORIGIN],
      ),
    ).toEqual({
      kind: 'motion-editor',
      projectId: otherMotionId,
      sessionId: SESSION_ID,
    });

    expect(
      resolveInternalArtifactRoute(
        `/?project=${otherMotionId}&session=${SESSION_ID}#project/${otherMotionId}`,
        [],
        ORIGIN,
        [BACKEND_ORIGIN],
      ),
    ).toEqual({
      kind: 'motion-editor',
      projectId: otherMotionId,
      sessionId: SESSION_ID,
    });
  });

  it('routes Design, Game, Brand Kit, and Export artifact URLs to native artifact editors/previews', () => {
    expect(
      resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/design/projects/${DESIGN_ID}`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'artifact', artifactId: `design:${DESIGN_ID}` });

    expect(
      resolveInternalArtifactRoute('/design/projects/dproj-new', [], ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'design-editor', projectId: 'dproj-new' });

    expect(
      resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/studios/game?game=${GAME_ID}`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'artifact', artifactId: `game:${GAME_ID}` });

    expect(
      resolveInternalArtifactRoute('/studios/game?game=new-game', [], ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'game-editor', projectId: 'new-game', url: '/motion-api/games/new-game/play/index.html' });

    expect(
      resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/brand-kit/kit-coffee`, [], ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'brand-kit-preview', kitId: 'kit-coffee' });

    expect(
      resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/api/exports/${EXPORT_ID}/file`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'artifact', artifactId: `export:${EXPORT_ID}` });

    expect(
      resolveInternalArtifactRoute('/api/exports/job-new/file', [], ORIGIN, [BACKEND_ORIGIN]),
    ).toEqual({ kind: 'motion-export', jobId: 'job-new', downloadUrl: '/motion-api/exports/job-new/file' });
  });
});

describe('resolveInternalArtifactRoute — product navigation links navigate directly to workspace pages', () => {
  it('routes settings, models, providers, MCP, explore, templates, brand-kit index, and studios to workspace pages with embed stripped', () => {
    const models = resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/settings/models`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(models?.kind).toBe('workspace-page');
    if (models?.kind === 'workspace-page') {
      expect(models.href).toBe('/settings/models');
      expect(models.page.settings).toBe('models');
    }

    const staleModels = resolveInternalArtifactRoute('http://127.0.0.1:5183/settings/models', baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(staleModels?.kind).toBe('workspace-page');
    if (staleModels?.kind === 'workspace-page') {
      expect(staleModels.href).toBe('/settings/models');
    }

    const providers = resolveInternalArtifactRoute(
      `${BACKEND_ORIGIN}/settings/providers?provider=account&entry_from=agent_media_signed_out&embed=1`,
      baseArtifacts,
      ORIGIN,
      [BACKEND_ORIGIN],
    );
    expect(providers?.kind).toBe('workspace-page');
    if (providers?.kind === 'workspace-page') {
      expect(providers.href).toContain('/settings/providers');
      expect(providers.href).toContain('provider=account');
      expect(providers.href).toContain('entry_from=agent_media_signed_out');
      expect(providers.href).not.toContain('embed=1');
      expect(providers.entryFrom).toBe('agent_media_signed_out');
    }

    const legacyModels = resolveInternalArtifactRoute(
      `${BACKEND_ORIGIN}/?page=settings&section=models&embed=1#project/${MOTION_ID}`,
      baseArtifacts,
      ORIGIN,
      [BACKEND_ORIGIN],
    );
    expect(legacyModels?.kind).toBe('workspace-page');
    if (legacyModels?.kind === 'workspace-page') {
      expect(legacyModels.href).toBe('/settings/models');
      expect(legacyModels.page.settings).toBe('models');
    }

    const explore = resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/explore?embed=1#project/${MOTION_ID}`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(explore?.kind).toBe('workspace-page');
    if (explore?.kind === 'workspace-page') {
      expect(explore.href).toBe('/explore');
      expect(explore.page.explore).toBe(true);
    }

    const templates = resolveInternalArtifactRoute(`${BACKEND_ORIGIN}/?templates=1&embed=1`, baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(templates?.kind).toBe('workspace-page');
    if (templates?.kind === 'workspace-page') {
      expect(templates.href).toBe('/?templates=1');
      expect(templates.page.templates).toBe(true);
    }

    const mcp = resolveInternalArtifactRoute('/mcp-setup', baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(mcp?.kind).toBe('workspace-page');
    if (mcp?.kind === 'workspace-page') {
      expect(mcp.href).toContain('/mcp-setup');
      expect(mcp.page.settings).toBe('mcp');
    }

    const brandKitIndex = resolveInternalArtifactRoute('/brand-kit', baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(brandKitIndex?.kind).toBe('workspace-page');
    if (brandKitIndex?.kind === 'workspace-page') {
      expect(brandKitIndex.href).toBe('/brand-kit');
    }

    const gameStudioIndex = resolveInternalArtifactRoute('/studios/game', baseArtifacts, ORIGIN, [BACKEND_ORIGIN]);
    expect(gameStudioIndex?.kind).toBe('workspace-page');
    if (gameStudioIndex?.kind === 'workspace-page') {
      expect(gameStudioIndex.href).toBe('/studios/game');
    }
  });

  it('never hijacks external websites or user local dev servers', () => {
    expect(resolveInternalArtifactRoute('https://example.com/settings/models', baseArtifacts, ORIGIN, [BACKEND_ORIGIN])).toBeNull();
    expect(resolveInternalArtifactRoute('http://localhost:3000/', baseArtifacts, ORIGIN, [BACKEND_ORIGIN])).toBeNull();
    expect(resolveInternalArtifactRoute('http://localhost:5173', baseArtifacts, ORIGIN, [BACKEND_ORIGIN])).toBeNull();
    expect(resolveInternalArtifactRoute('http://localhost:3000/dashboard', baseArtifacts, ORIGIN, [BACKEND_ORIGIN])).toBeNull();

    const withDevServer: SuperAgentArtifact[] = [
      ...baseArtifacts,
      {
        id: 'web-dev-3000',
        kind: 'web',
        title: 'localhost:3000',
        subtitle: 'Local dev server',
        url: 'http://localhost:3000/',
        createdAt: 10,
        updatedAt: 10,
      },
    ];
    expect(
      resolveInternalArtifactRoute('http://localhost:3000/settings/models', withDevServer, ORIGIN, [BACKEND_ORIGIN]),
    ).toBeNull();
  });
});

describe('SimpleMarkdown & PreviewLink internal app link integration', () => {
  it('classifies relative SPA links as internal app hrefs without breaking local file links', () => {
    expect(isRelativeInternalAppHref('/settings/models')).toBe(true);
    expect(isRelativeInternalAppHref(`/editor/${MOTION_ID}?embed=1#project/${MOTION_ID}`)).toBe(true);
    expect(isRelativeInternalAppHref('/?page=settings&section=providers')).toBe(true);
    expect(isRelativeInternalAppHref('/?templates=1')).toBe(true);
    expect(isRelativeInternalAppHref('/assets/hero.glb')).toBe(false);
    expect(isRelativeInternalAppHref('/project/hero.glb')).toBe(false);
    expect(isRelativeInternalAppHref('/workspace/demo/video.mp4')).toBe(false);
  });

  it('routes relative Markdown links to onOpenWebUrl and rewrites stale loopback ports on PreviewLink href', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    const onOpenWebUrl = vi.fn();
    const onOpenFilePath = vi.fn();

    await act(async () =>
      root.render(
        <PreviewLinkContext.Provider value={{ chatId: 'chat-1' }}>
          <SimpleMarkdown
            content={[
              '[去设置模型](/settings/models)',
              `[打开可编辑工程](http://127.0.0.1:5183/editor/${MOTION_ID}?session=${SESSION_ID}&embed=1#project/${MOTION_ID})`,
              '[Hero](/assets/hero.glb)',
            ].join(' ')}
            onOpenWebUrl={onOpenWebUrl}
            onOpenFilePath={onOpenFilePath}
          />
        </PreviewLinkContext.Provider>,
      ),
    );

    try {
      const links = [...host.querySelectorAll('a')];
      expect(links).toHaveLength(3);
      expect(links[0].getAttribute('href')).toBe('/settings/models');
      // Stale port 5183 rewritten to current window.location.origin and embed=1 stripped
      expect(links[1].getAttribute('href')).toBe(
        `${window.location.origin}/editor/${MOTION_ID}?session=${SESSION_ID}#project/${MOTION_ID}`,
      );

      for (const link of links) {
        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      }
      expect(onOpenWebUrl.mock.calls).toEqual([
        ['/settings/models'],
        [`http://127.0.0.1:5183/editor/${MOTION_ID}?session=${SESSION_ID}&embed=1#project/${MOTION_ID}`],
      ]);
      expect(onOpenFilePath.mock.calls).toEqual([['/assets/hero.glb', 'Hero']]);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it('rewrites internal workspace URLs in rewriteInternalPreviewHref while preserving external URLs', () => {
    expect(
      rewriteInternalPreviewHref(
        `${BACKEND_ORIGIN}/settings/providers?provider=account&embed=1`,
        ORIGIN,
        [BACKEND_ORIGIN],
      ),
    ).toBe(`${ORIGIN}/settings/providers?provider=account`);
    expect(rewriteInternalPreviewHref('https://example.com/settings/models', ORIGIN, [BACKEND_ORIGIN])).toBe(
      'https://example.com/settings/models',
    );
    expect(rewriteInternalPreviewHref('http://localhost:3000/', ORIGIN, [BACKEND_ORIGIN])).toBe(
      'http://localhost:3000/',
    );
  });

  it('renders PreviewLink with rewritten href for stale-port workspace settings link', async () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <PreviewLink href="http://127.0.0.1:5183/settings/models?embed=1">Model Settings</PreviewLink>,
      ),
    );
    try {
      expect(host.querySelector('a')?.getAttribute('href')).toBe(`${window.location.origin}/settings/models`);
    } finally {
      await act(async () => root.unmount());
    }
  });
});
