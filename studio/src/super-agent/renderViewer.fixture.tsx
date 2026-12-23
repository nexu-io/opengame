import { act, useState } from 'react';
import { type Root } from 'react-dom/client';
import { vi } from 'vitest';
import { NEW_VIEWER_TAB_ID, type SuperAgentArtifact } from '../../../shared/super-agent';
import { I18nProvider } from '../i18n/I18n';
import { ArtifactBrowserPane, type GameFeedPaneBridge } from './ArtifactBrowserPane';

type RenderViewerOptions = {
  studioMode?: 'default' | 'game';
  chatId?: string | null;
  chatRunning?: boolean;
  localPreviewArtifactIds?: ReadonlySet<string>;
  pendingCodeFile?: { artifactId: string; filePath: string; seq: number } | null;
  onOpenWebUrl?: (url: string) => void;
  onCloseTab?: (tabId: string) => void;
  onAttachBrowserAnnotation?: (attachment: any, sendImmediately?: boolean) => void;
  onModelCatalogAction?: (action: { query?: string } | { id: string }) => Promise<void>;
  onUseGameInAgent?: (artifact: SuperAgentArtifact) => void;
  onOpenInGameStudio?: (projectId: string) => void;
  onNotify?: (notice: { tone?: string; title?: string; message: string; key?: string }) => void;
  gameFeed?: GameFeedPaneBridge;
  onPlayWhileBuilding?: (artifact: SuperAgentArtifact, intent?: 'play' | 'follow') => void;
};

function isGameFeedBridge(value: unknown): value is GameFeedPaneBridge {
  return Boolean(value && typeof value === 'object' && 'currentGame' in value && 'onSurpriseMe' in value);
}

export function createViewerRenderer(getRoot: () => Root) {
  return async function renderViewer(
    artifacts: SuperAgentArtifact[],
    initialTabId = artifacts[0]?.id ?? NEW_VIEWER_TAB_ID,
    optionsOrCatalogAction?:
      | RenderViewerOptions
      | GameFeedPaneBridge
      | ((action: { query?: string } | { id: string }) => Promise<void>),
    positionalOpenWebUrl?: (url: string) => void,
  ) {
    const options: RenderViewerOptions | undefined =
      typeof optionsOrCatalogAction === 'function'
        ? { onModelCatalogAction: optionsOrCatalogAction, ...(positionalOpenWebUrl ? { onOpenWebUrl: positionalOpenWebUrl } : {}) }
        : isGameFeedBridge(optionsOrCatalogAction)
          ? { gameFeed: optionsOrCatalogAction, ...(positionalOpenWebUrl ? { onOpenWebUrl: positionalOpenWebUrl } : {}) }
          : positionalOpenWebUrl
            ? { ...optionsOrCatalogAction, onOpenWebUrl: positionalOpenWebUrl }
            : optionsOrCatalogAction;
    const defaultCatalogAction = vi.fn(async (_action: { query?: string } | { id: string }) => {});
    const noop = () => {};
    let setTabExternal: ((tabId: string) => void) | null = null;
    function Harness({
      extraArtifacts,
      extraOptions,
    }: {
      extraArtifacts?: SuperAgentArtifact[];
      extraOptions?: RenderViewerOptions;
    }) {
      const merged = extraOptions ?? options;
      const activeArtifacts = extraArtifacts ?? artifacts;
      const [activeTabId, setActiveTabId] = useState(initialTabId);
      setTabExternal = setActiveTabId;
      return (
        <ArtifactBrowserPane
          studioMode={merged?.studioMode}
          chatId={merged && 'chatId' in merged ? merged.chatId ?? null : 'chat-game-1'}
          chatRunning={merged?.chatRunning}
          previewBrowserSessionId="preview-session-1"
          localPreviewArtifactIds={merged?.localPreviewArtifactIds}
          pendingCodeFile={merged?.pendingCodeFile}
          artifacts={activeArtifacts}
          openTabIds={activeArtifacts.map(item => item.id)}
          activeTabId={activeTabId}
          expanded={false}
          workspaceItems={[]}
          onSelectTab={setActiveTabId}
          onCloseTab={merged?.onCloseTab ?? noop}
          onNewTab={() => setActiveTabId(NEW_VIEWER_TAB_ID)}
          onOpenWebUrl={merged?.onOpenWebUrl ?? noop}
          onOpenArtifact={setActiveTabId}
          onModelCatalogAction={merged?.onModelCatalogAction ?? defaultCatalogAction}
          onOpenResource={noop}
          onToggleExpand={noop}
          onClosePane={noop}
          onAttachArtifact={noop}
          onAttachBrowserAnnotation={merged?.onAttachBrowserAnnotation}
          onOpenInDesignStudio={noop}
          onOpenInMotionStudio={noop}
          onOpenInGameStudio={merged?.onOpenInGameStudio}
          onOpenInAssets={noop}
          onOpenInBrandKit={noop}
          onUseGameInAgent={merged?.onUseGameInAgent}
          onNotify={merged?.onNotify as any}
          gameFeed={merged?.gameFeed}
          onPlayWhileBuilding={merged?.onPlayWhileBuilding}
        />
      );
    }
    await act(async () => {
      getRoot().render(
        <I18nProvider initialLocale="en">
          <Harness />
        </I18nProvider>,
      );
      await Promise.resolve();
    });
    return {
      selectTab: async (tabId: string) => {
        await act(async () => {
          setTabExternal?.(tabId);
          await Promise.resolve();
        });
      },
      rerenderOptions: async (nextOptions: typeof options, nextArtifacts?: SuperAgentArtifact[]) => {
        await act(async () => {
          getRoot().render(
            <I18nProvider initialLocale="en">
              <Harness extraArtifacts={nextArtifacts} extraOptions={nextOptions} />
            </I18nProvider>,
          );
          await Promise.resolve();
        });
      },
    };
  };
}
