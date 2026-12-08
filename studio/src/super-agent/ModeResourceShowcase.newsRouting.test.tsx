// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import {
  clearCommunityTabRequest,
  communityFeed,
  requestCommunityFeed,
  requestCommunityPost,
} from '../motion/game/gameCommunityFeedData';
import { findSuperAgentMode, ModeResourceShowcase } from './ModeResourceShowcase';

const gameMode = findSuperAgentMode('game')!;

describe('ModeResourceShowcase Explore news routing (OPEND-6481)', () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  beforeEach(() => {
    sessionStorage.clear();
    clearCommunityTabRequest();
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline in test')));
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    sessionStorage.clear();
    clearCommunityTabRequest();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderShowcase = (browseGameTemplates: boolean) => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root!.render(
        <I18nProvider initialLocale="en">
          <ModeResourceShowcase
            active
            browseGameTemplates={browseGameTemplates}
            mode={gameMode}
            attachments={[]}
            composer={<div />}
            onToggleAttachment={vi.fn()}
            onApplyTemplate={vi.fn()}
            onPickPrompt={vi.fn()}
            onOpenAllResources={vi.fn()}
            onClose={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const getTab = (label: string) =>
      [...container!.querySelectorAll<HTMLButtonElement>('.om-sa-game-showcase-tab')].find(
        button => button.textContent?.trim() === label,
      );
    return { getTab };
  };

  it('opens the News top-level tab when entering from an Explore news post', () => {
    const firstPost = communityFeed()[0]!;
    requestCommunityPost(firstPost.id);

    const { getTab } = renderShowcase(true);
    expect(getTab('News')?.getAttribute('aria-selected')).toBe('true');
    expect(getTab('Templates')?.getAttribute('aria-selected')).toBe('false');
  });

  it('opens the News top-level tab when entering from Explore News View all', () => {
    requestCommunityFeed();

    const { getTab } = renderShowcase(true);
    expect(getTab('News')?.getAttribute('aria-selected')).toBe('true');
    expect(getTab('Templates')?.getAttribute('aria-selected')).toBe('false');
  });

  it('keeps the Templates top-level tab selected for normal template browsing', () => {
    const { getTab } = renderShowcase(true);
    expect(getTab('Templates')?.getAttribute('aria-selected')).toBe('true');
    expect(getTab('News')?.getAttribute('aria-selected')).toBe('false');
  });
});
