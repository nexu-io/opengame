// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SuperAgentArtifact } from '../../../shared/super-agent';
import { I18nProvider } from '../i18n/I18n';
import { GameStudioTopbar, type GameStudioTabId, type GameStudioTabRole } from './GameStudioTopbar';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

const workingGame: SuperAgentArtifact = {
  id: 'game:stack-moon-2',
  kind: 'game-project',
  title: 'Stack the Moon',
  subtitle: 'casual · Full-stack',
  projectId: 'stack-moon-2',
  presentedAt: 200,
};

const olderGame: SuperAgentArtifact = {
  id: 'game:stack-moon-1',
  kind: 'game-project',
  title: 'Stack the Moon',
  subtitle: 'casual · Game Studio',
  projectId: 'stack-moon-1',
  presentedAt: 100,
};

const recommendedGame: SuperAgentArtifact = {
  id: 'game:turbo-tails',
  kind: 'game-project',
  title: 'Turbo Tails',
  subtitle: '@petergyang · Claude Fable 5.2',
  url: 'https://example.com/turbo-tails',
};

function renderTopbar(overrides: Partial<Parameters<typeof GameStudioTopbar>[0]> = {}) {
  const roleMap: Record<string, GameStudioTabRole> = {
    [workingGame.id]: 'working',
    [olderGame.id]: 'project',
    [recommendedGame.id]: 'explore',
  };
  act(() => {
    root.render(
      <I18nProvider initialLocale="en">
        <GameStudioTopbar
          active
          activeTab="preview"
          activeArtifact={workingGame}
          openTabs={[olderGame, workingGame, recommendedGame]}
          showNewTab={false}
          expanded={false}
          hasCodeView
          hasPublishView
          hasTrailerView={false}
          hasCloudView
          hasCloudActive
          updatedTabs={new Set<GameStudioTabId>(['cloud'])}
          workingTabId={workingGame.id}
          workingTabRunning
          tabRoleFor={tab => roleMap[tab.id] ?? null}
          targetIcon="gamepad-line"
          targetDisplayLabel={workingGame.title}
          addressDraft=""
          onAddressDraftChange={() => {}}
          onSubmitAddress={() => {}}
          normalizeAddress={() => null}
          quickOpenItems={[]}
          webTabTitles={{}}
          canGoBack={false}
          canGoForward={false}
          onBack={() => {}}
          onForward={() => {}}
          onReload={() => {}}
          onSelectTab={vi.fn()}
          onCloseTab={vi.fn()}
          onNewTab={vi.fn()}
          onOpenResource={vi.fn()}
          onSelectStudioTab={vi.fn()}
          onToggleExpand={vi.fn()}
          onClosePane={vi.fn()}
          tabIconFor={() => 'gamepad-line'}
          {...overrides}
        />
      </I18nProvider>,
    );
  });
}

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

describe('GameStudioTopbar', () => {
  it('marks updated topbar tabs and distinguishes working, project, and recommended open tabs', () => {
    renderTopbar();

    const cloudTab = container.querySelector<HTMLElement>('[data-tab-id="cloud"]');
    expect(cloudTab?.getAttribute('data-updated')).toBe('true');
    const cloudDot = cloudTab?.querySelector<HTMLElement>('.om-sa-game-tab-dot');
    expect(cloudDot?.getAttribute('data-tone')).toBe('accent');
    expect(cloudDot?.getAttribute('data-updated')).toBe('true');

    // Topbar switcher trigger shows live running dot when viewing the working tab
    expect(container.querySelector('.om-sa-game-target-trigger .om-sa-game-live-dot[data-running="true"]')).not.toBeNull();

    // Open the tab switcher popover
    const trigger = container.querySelector<HTMLButtonElement>('.om-sa-game-target-trigger');
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.click();
    });

    const rows = Array.from(document.body.querySelectorAll<HTMLElement>('.om-sa-game-tab-row'));
    expect(rows.length).toBe(3);

    const workingRow = rows.find(row => row.getAttribute('data-working') === 'true');
    expect(workingRow).toBeDefined();
    expect(workingRow?.getAttribute('data-running')).toBe('true');
    expect(workingRow?.textContent).toContain('Working');

    const projectRow = rows.find(row => row.getAttribute('data-tab-role') === 'project');
    expect(projectRow?.textContent).toContain('Project');

    const exploreRow = rows.find(row => row.getAttribute('data-tab-role') === 'explore');
    expect(exploreRow?.textContent).toContain('Recommended');
  });

  it('highlights background running status on tab count when browsing a recommended tab', () => {
    renderTopbar({
      activeArtifact: recommendedGame,
      targetDisplayLabel: recommendedGame.title,
      workingTabId: workingGame.id,
      workingTabRunning: true,
    });

    const countBadge = container.querySelector<HTMLElement>('.om-sa-game-tab-count');
    expect(countBadge?.getAttribute('data-bg-running')).toBe('true');
    expect(container.querySelector('.om-sa-game-target-trigger .om-sa-game-live-dot')).toBeNull();
  });
});
