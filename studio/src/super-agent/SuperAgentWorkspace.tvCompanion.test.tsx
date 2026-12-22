// @vitest-environment happy-dom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { OPENTV_WORKSPACE_HEADER } from '../../../packages/opentv-contracts';
import { I18nProvider } from '../i18n/I18n';
import { setPrivateSwrIdentity } from '../motion/swrCache';
import { setCachedCloudDisklessMode, setCloudAuthHint } from '../utils/cloudRuntime';
import { preloadArtifactBrowserPane, SuperAgentWorkspace } from './SuperAgentWorkspace';
import { clearSuperAgentCache } from './superAgentClient';

function mountTvCompanionTest(fetchHandler: (url: URL, init?: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearSuperAgentCache();
  setCachedCloudDisklessMode(true);
  setCloudAuthHint('authenticated');
  setPrivateSwrIdentity({ userId: 'tv-user', workspaceId: 'ws-1' });
  const settings = window.happyDOM.settings;
  const loadFrames = settings.enableIframePageLoading;
  settings.enableIframePageLoading = false;
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    settings.enableIframePageLoading = loadFrames;
    setCloudAuthHint(null);
    setCachedCloudDisklessMode(null);
    setPrivateSwrIdentity(null);
    clearSuperAgentCache();
    vi.unstubAllGlobals();
  });

  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.pathname.endsWith('/account/summary')) {
      return Response.json({
        authenticated: true,
        user: { id: 'tv-user', email: 'tv@example.test' },
        activeWorkspace: { id: 'ws-1', externalWorkspaceId: 'ws-1' },
      });
    }
    return await fetchHandler(url, init);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { container, root, fetchMock };
}

describe('SuperAgentWorkspace TV canvas companion', () => {
  it('opens an empty left SuperAgent chat and right TV canvas editor when requestedTvCanvas is set', async () => {
    const createBodies: Array<Record<string, unknown>> = [];
    const seenHeaders: Array<string | null> = [];
    const onChatIdChange = vi.fn();
    let createdConversation: Record<string, unknown> | null = null;
    const { container, root } = mountTvCompanionTest(async (url, init) => {
      if (url.pathname === '/api/opentv/projects/tv-proj-1') {
        const headers = new Headers(init?.headers);
        seenHeaders.push(headers.get(OPENTV_WORKSPACE_HEADER));
        return Response.json({ project: { id: 'tv-proj-1', name: 'Neon Rain Short Drama', activeCanvasId: 'tv-canvas-1' } });
      }
      if (url.pathname.endsWith('/super-agent/chats') && (!init?.method || init.method === 'GET')) {
        return Response.json({ conversations: [], externalTasks: [] });
      }
      if (url.pathname.endsWith('/super-agent/chats') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
        createBodies.push(body);
        const now = Date.now();
        createdConversation = {
          id: 'sa-tv-chat-1',
          title: body.title ?? 'TV Studio',
          intent: body.intent ?? 'tv',
          state: 'idle',
          messages: [],
          approvals: [],
          artifacts: body.initialArtifact ? [body.initialArtifact] : [],
          activeArtifactId: (body.initialArtifact as { id?: string } | undefined)?.id,
          createdAt: now,
          updatedAt: now,
        };
        return Response.json({ conversation: createdConversation });
      }
      if (url.pathname.endsWith('/super-agent/chats/sa-tv-chat-1')) {
        return Response.json({ conversation: createdConversation });
      }
      return Response.json({});
    });

    function Harness() {
      const [chatId, setChatId] = useState<string | null>(null);
      return (
        <SuperAgentWorkspace
          active
          chatId={chatId}
          requestedMode={chatId ? null : 'tv'}
          requestedTvCanvas={chatId ? null : { projectId: 'tv-proj-1', canvasId: 'tv-canvas-1', workspaceId: 'ws-1' }}
          onChatIdChange={(nextId, replace) => {
            onChatIdChange(nextId, replace);
            setChatId(nextId);
          }}
          onOpenDesignProject={vi.fn()}
          onOpenMotionProject={vi.fn()}
          onOpenAsset={vi.fn()}
          onOpenBrandKit={vi.fn()}
          onOpenAgentSettings={vi.fn()}
          onOpenMcp={vi.fn()}
        />
      );
    }

    await act(async () => {
      await preloadArtifactBrowserPane();
      root.render(
        <I18nProvider initialLocale="en">
          <Harness />
        </I18nProvider>,
      );
    });

    await vi.waitFor(() => expect(onChatIdChange).toHaveBeenCalledWith('sa-tv-chat-1', true));
    expect(seenHeaders).toContain('ws-1');
    expect(createBodies).toHaveLength(1);
    expect(createBodies[0]).toMatchObject({
      intent: 'tv',
      title: 'Neon Rain Short Drama',
      requestId: 'open-tv:tv-proj-1:tv-canvas-1',
      interactionTrack: 'direct',
      supportsChoiceCard: false,
    });
    const initialArtifact = createBodies[0]?.initialArtifact as { id?: string; kind?: string; url?: string };
    expect(initialArtifact?.id).toBe('tv:tv-proj-1:tv-canvas-1');
    expect(initialArtifact?.kind).toBe('web');
    expect(initialArtifact?.url).toContain('/opentv-app/projects/tv-proj-1/canvas/tv-canvas-1');

    await vi.waitFor(() => {
      const iframe = container.querySelector<HTMLIFrameElement>('.om-sa-iframe-frame iframe');
      expect(iframe?.src).toContain('/opentv-app/projects/tv-proj-1/canvas/tv-canvas-1');
      expect(iframe?.src).toContain('pane=1');
    });

    // Must render Design-aligned companion empty state (not the creation home landing hero).
    await vi.waitFor(() => {
      const empty = container.querySelector('.om-sa-viewer-empty');
      expect(empty?.textContent).toContain('Neon Rain Short Drama');
      expect(empty?.textContent).toContain('Describe what you want Super Agent to change');
    });
    expect(container.querySelector('.om-sa-home')).toBeNull();
  });

  it('reuses an existing SuperAgent conversation bound to the TV project instead of creating duplicates', async () => {
    const createBodies: Array<Record<string, unknown>> = [];
    const onChatIdChange = vi.fn();
    const { root } = mountTvCompanionTest(async (url, init) => {
      if (url.pathname.endsWith('/super-agent/chats') && (!init?.method || init.method === 'GET')) {
        if (url.searchParams.get('gameId') === 'tv-proj-2') {
          return Response.json({
            conversations: [{ id: 'sa-existing-tv-2', title: 'Existing TV Drama', intent: 'tv', state: 'idle' }],
            externalTasks: [],
          });
        }
        return Response.json({ conversations: [], externalTasks: [] });
      }
      if (url.pathname.endsWith('/super-agent/chats') && init?.method === 'POST') {
        createBodies.push(JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>);
        return Response.json({});
      }
      return Response.json({});
    });

    await act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <SuperAgentWorkspace
            active
            chatId={null}
            requestedMode="tv"
            requestedTvCanvas={{ projectId: 'tv-proj-2', canvasId: 'tv-canvas-2' }}
            onChatIdChange={onChatIdChange}
            onOpenDesignProject={vi.fn()}
            onOpenMotionProject={vi.fn()}
            onOpenAsset={vi.fn()}
            onOpenBrandKit={vi.fn()}
            onOpenAgentSettings={vi.fn()}
            onOpenMcp={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    await vi.waitFor(() => expect(onChatIdChange).toHaveBeenCalledWith('sa-existing-tv-2', true));
    expect(createBodies).toHaveLength(0);
  });

  it('clears the TV companion loading state when chat creation fails so fallback preview stays usable', async () => {
    const onChatIdChange = vi.fn();
    const { container, root } = mountTvCompanionTest(async (url, init) => {
      if (url.pathname === '/api/opentv/projects/tv-proj-err') {
        return Response.json({ project: { id: 'tv-proj-err', name: 'Offline TV Project', activeCanvasId: 'tv-canvas-err' } });
      }
      if (url.pathname.endsWith('/super-agent/chats') && (!init?.method || init.method === 'GET')) {
        return Response.json({ conversations: [], externalTasks: [] });
      }
      if (url.pathname.endsWith('/super-agent/chats') && init?.method === 'POST') {
        return new Response(JSON.stringify({ error: 'temporary failure' }), { status: 500 });
      }
      return Response.json({});
    });

    await act(async () => {
      await preloadArtifactBrowserPane();
      root.render(
        <I18nProvider initialLocale="en">
          <SuperAgentWorkspace
            active
            chatId={null}
            requestedMode="tv"
            requestedTvCanvas={{ projectId: 'tv-proj-err', canvasId: 'tv-canvas-err' }}
            onChatIdChange={onChatIdChange}
            onOpenDesignProject={vi.fn()}
            onOpenMotionProject={vi.fn()}
            onOpenAsset={vi.fn()}
            onOpenBrandKit={vi.fn()}
            onOpenAgentSettings={vi.fn()}
            onOpenMcp={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    await vi.waitFor(() => {
      expect(container.querySelector('.om-sa-loading')).toBeNull();
      const iframe = container.querySelector<HTMLIFrameElement>('.om-sa-iframe-frame iframe');
      expect(iframe?.src).toContain('/opentv-app/projects/tv-proj-err/canvas/tv-canvas-err');
    });
    expect(onChatIdChange).not.toHaveBeenCalled();
  });
});
