import type { NavigateFunction } from 'react-router';
import { cloudScope } from '@/api/cloud';
import { isApiMounted } from '@/api/transport';
import { getHost } from '@/host';
import { buildWorkspacePath } from '@/router/paths';
import { useAppStore } from '@/store/useAppStore';
import { isStudioEmbed } from '@/utils/studioEmbed';

export async function launchCloudPrompt(options: {
  prompt: string;
  createProject: (input: { name: string }) => Promise<{ id: string; activeCanvasId?: string; canvases?: Array<{ id: string }> } | null | undefined>;
  navigate: NavigateFunction;
  setCreating: (busy: boolean) => void;
  onSuccess: () => void;
  onError: (message: string) => void;
  fallbackError: string;
}): Promise<void> {
  options.setCreating(true);
  try {
    const created = await options.createProject({ name: options.prompt.slice(0, 40) });
    const cid = created?.activeCanvasId || created?.canvases?.[0]?.id;
    if (!created || !cid) return;
    if (isStudioEmbed() && typeof window !== 'undefined' && window.self !== window.top) {
      window.parent.postMessage(
        {
          type: 'opentv:super-agent',
          prompt: options.prompt,
          projectId: created.id,
          canvasId: cid,
        },
        window.location.origin,
      );
      options.onSuccess();
      return;
    }
    const state = useAppStore.getState();
    state.addNode('text', { data: { prompt: options.prompt } });
    await state.saveActiveCanvas(true);
    void options.navigate(buildWorkspacePath(created.id, 'canvas', cid));
    const activeScope = cloudScope();
    if (isApiMounted() && activeScope) {
      void getHost().invoke('events@1', 'publish', {
        topic: 'opentv:director.turn',
        payload: {
          workspaceId: activeScope.id,
          projectId: created.id,
          canvasId: cid,
          sessionId: crypto.randomUUID(),
          prompt: options.prompt,
        },
      });
    }
    options.onSuccess();
  } catch (err) {
    options.onError(err instanceof Error ? err.message : options.fallbackError);
  } finally {
    options.setCreating(false);
  }
}
