// @vitest-environment happy-dom
import { act, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../shared/game-contract';
import type { SuperAgentChat } from '../../../shared/super-agent';
import { I18nProvider } from '../i18n/I18n';
import { bundledGames, gameApi } from '../motion/game/gameCatalog';
import * as skins from '../motion/game/gameSkins';
import { agentDrawPrompt } from './GameRemixHost';
import * as client from './superAgentClient';
import { SuperAgentWorkspace } from './SuperAgentWorkspace';

type StreamProps = ComponentProps<typeof import('./ConversationStream').ConversationStream>;
type ViewerProps = ComponentProps<typeof import('./ArtifactBrowserPane').ArtifactBrowserPane>;
const boundary = vi.hoisted(() => ({ stream: vi.fn(), viewer: vi.fn() }));

// Keep the workspace's real remix/send/chat callbacks; replace only its expensive UI children.
vi.mock('./ConversationStream', () => ({ ConversationStream: (props: StreamProps) => { boundary.stream(props); return null; } }));
vi.mock('./ArtifactBrowserPane', () => ({ ArtifactBrowserPane: (props: ViewerProps) => { boundary.viewer(props); return null; } }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const template = bundledGames.find(game => game.id === 'gold-miner')!;
const copy: GameCard = { ...template, id: 'remix-copy', source: 'mine', remixOf: template.id, playUrl: '/motion-api/games/remix-copy/play/index.html' };
const chatId = '82100000-0000-4000-8000-000000000001';
const translate = (key: string, vars?: Record<string, string | number>) => key.replace(/\{(\w+)\}/g, (_, name: string) => String(vars?.[name] ?? ''));
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let createdChat: SuperAgentChat;
const stream = () => boundary.stream.mock.lastCall![0] as StreamProps;
const viewer = () => boundary.viewer.mock.lastCall![0] as ViewerProps;
const flush = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });

function Harness() {
  const [id, setId] = useState<string | null>(null);
  return <SuperAgentWorkspace active chatId={id} onChatIdChange={setId}
    onOpenDesignProject={vi.fn()} onOpenMotionProject={vi.fn()} onOpenAsset={vi.fn()}
    onOpenBrandKit={vi.fn()} onOpenAgentSettings={vi.fn()} onOpenMcp={vi.fn()} />;
}

beforeEach(() => {
  boundary.stream.mockClear(); boundary.viewer.mockClear();
  localStorage.clear(); sessionStorage.clear(); skins.resetGameSkinsForTest(); client.clearSuperAgentCache();
  window.history.replaceState(null, '', '/agent');
  // No request reaches a real service, including background account/catalog checks.
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ agents: [], runtimes: [], games: [], conversations: [], items: [], counts: {} })));
  vi.spyOn(client, 'subscribeSuperAgentChat').mockReturnValue(() => {});
  vi.spyOn(client, 'createSuperAgentChat').mockImplementation(async input => {
    const artifact = { ...input!.initialArtifact!, createdAt: 1000, updatedAt: 1000 } as SuperAgentChat['artifacts'][number];
    createdChat = {
      id: chatId, title: 'Remix drawing', engine: 'codex', model: 'default', permissionMode: 'auto',
      state: 'idle', messages: [], approvals: [], artifacts: [artifact], activeArtifactId: artifact.id,
      createdAt: 1000, updatedAt: 1000,
    };
    return { conversation: createdChat };
  });
  vi.spyOn(client, 'getSuperAgentChat').mockImplementation(async () => ({ conversation: createdChat }));
  vi.spyOn(client, 'startSuperAgentTurn').mockImplementation(async () => ({ conversation: createdChat }));
  vi.spyOn(gameApi, 'remix').mockResolvedValue({ game: copy, agentInstruction: 'Edit the existing copy.' });
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(<I18nProvider initialLocale="en"><Harness /></I18nProvider>));
  await flush();
}

describe('SuperAgentWorkspace template AI remix', () => {
  it.each(['theme', 'hero'] as const)('copies once, creates one fresh chat, and sends the described %s request once', async kind => {
    await mount();
    // Establish a real local trial tab before the fresh conversation is created.
    await act(async () => { stream().onPlayGame!(template); });
    await flush();
    expect(viewer().artifacts.map(artifact => artifact.id)).toContain(`game:${template.id}`);
    expect(client.createSuperAgentChat).not.toHaveBeenCalled();
    const prompt = agentDrawPrompt({ kind, description: 'a candy island with a corgi' }, translate);
    const overrides = { skinId: kind === 'theme' ? 'original' : 'sea', params: { time: 90 } };
    let result: GameCard | null | void = undefined;
    await act(async () => {
      result = await viewer().onUseGameInAgent!(viewer().artifacts[0], overrides, { kind: kind === 'hero' ? 'swap' : 'gameplay', prompt });
    });
    await flush();
    expect(result).toMatchObject({ id: copy.id });
    expect(gameApi.remix).toHaveBeenCalledExactlyOnceWith(template.id, { ready: true, ...overrides });
    expect(client.createSuperAgentChat).toHaveBeenCalledTimes(1);
    expect(client.createSuperAgentChat).toHaveBeenCalledWith(expect.objectContaining({
      initialArtifact: expect.objectContaining({ id: `game:${copy.id}`, projectId: copy.id }),
      interactionTrack: 'direct', supportsChoiceCard: false,
    }));
    expect(client.startSuperAgentTurn).toHaveBeenCalledExactlyOnceWith(chatId, expect.objectContaining({
      text: prompt, attachments: [expect.objectContaining({ id: copy.id, kind: 'game-project' })],
      interactionTrack: 'direct', supportsChoiceCard: false,
    }));
    expect(skins.getRemixState().agentEdits[copy.id]).toMatchObject({ prompt, kind: kind === 'hero' ? 'swap' : 'gameplay', chatId });
    expect(viewer().artifacts.map(artifact => artifact.id)).toEqual([`game:${copy.id}`]);
    expect(viewer().openTabIds).toEqual([`game:${copy.id}`]);
    expect(viewer().activeTabId).toBe(`game:${copy.id}`);
  });

  it.each(['turn rejection', 'chat creation rejection'] as const)('clears the agent edit and restores the prompt to draftSeed after %s', async failure => {
    const clear = vi.spyOn(skins, 'clearAgentEdit');
    if (failure === 'turn rejection') vi.mocked(client.startSuperAgentTurn).mockRejectedValueOnce(new Error('Send failed'));
    else vi.mocked(client.createSuperAgentChat).mockRejectedValueOnce(new Error('Chat failed'));
    await mount();
    await act(async () => { stream().onPlayGame!(template); });
    await flush();
    const prompt = agentDrawPrompt({ kind: 'hero', description: 'a corgi' }, translate);
    await act(async () => {
      await viewer().onUseGameInAgent!(viewer().artifacts[0], { skinId: 'sea', params: { time: 90 } }, { kind: 'swap', prompt });
    });
    await flush();
    expect(clear).toHaveBeenCalledExactlyOnceWith(copy.id);
    expect(skins.getRemixState().agentEdits[copy.id]).toBeUndefined();
    expect(stream().draftSeed).toMatchObject({ text: prompt, mode: 'game' });
    expect(stream().attachments).toEqual([expect.objectContaining({ id: copy.id, kind: 'game-project' })]);
    expect(gameApi.remix).toHaveBeenCalledTimes(1);
    expect(client.createSuperAgentChat).toHaveBeenCalledTimes(1);
    expect(client.startSuperAgentTurn).toHaveBeenCalledTimes(failure === 'turn rejection' ? 1 : 0);
  });
});
