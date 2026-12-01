// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GameCard } from '../../../shared/game-contract';
import { GAME_RESKIN_PRESETS } from '../../../shared/game-reskin';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { I18nProvider } from '../i18n/I18n';
import * as superAgentClient from './superAgentClient';
import { GameReskinDrawer } from './GameReskinDrawer';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setTimeout(resolve, 15));
  });
}

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

const sampleTemplate: GameCard = {
  id: 'lantern-hop',
  title: 'Lantern Hop',
  description: 'Leap across moonlit rooftops.',
  genre: 'platformer',
  style: 'pixel',
  setting: 'fantasy',
  multiplayer: false,
  maxPlayers: 1,
  orientation: 'landscape',
  reskinnable: true,
  status: 'published',
  cover: null,
  playUrl: '/api/games/lantern-hop/play/index.html',
  plays: 120,
  likes: 0,
  dislikes: 0,
  reaction: 0,
  favorite: false,
  source: 'template',
  remixOf: null,
  controls: 'Arrow keys + Space',
  createdAt: '2026-11-20T00:00:00.000Z',
  updatedAt: '2026-11-20T00:00:00.000Z',
};

function renderDrawer(props: Partial<Parameters<typeof GameReskinDrawer>[0]> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const onClose = props.onClose ?? vi.fn();
  const onSubmit = props.onSubmit ?? vi.fn();
  const onNotify = props.onNotify ?? vi.fn();
  const onResourcesUploaded = props.onResourcesUploaded ?? vi.fn();

  act(() => {
    root.render(
      <I18nProvider>
        <GameReskinDrawer
          template={props.template === undefined ? sampleTemplate : props.template}
          submitting={props.submitting}
          onClose={onClose}
          onSubmit={onSubmit}
          onNotify={onNotify}
          onResourcesUploaded={onResourcesUploaded}
        />
      </I18nProvider>,
    );
  });

  return { root, onClose, onSubmit, onNotify, onResourcesUploaded };
}

describe('GameReskinDrawer', () => {
  it('renders single-select visual style presets and submits selected preset + custom text', async () => {
    const { root, onSubmit } = renderDrawer();
    await flush();

    const presetButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.om-sa-reskin-preset-card'));
    expect(presetButtons.length).toBe(10);
    expect(presetButtons.length).toBe(GAME_RESKIN_PRESETS.length);
    const previewImgs = Array.from(document.querySelectorAll<HTMLImageElement>('.om-sa-reskin-preset-media img'));
    expect(previewImgs.length).toBe(10);
    expect(previewImgs.every(img => Boolean(img.getAttribute('src')))).toBe(true);
    expect(document.querySelector('.om-sa-reskin-swatches')).toBeNull();
    expect(document.querySelector('.om-sa-reskin-subtitle')).toBeNull();
    expect(document.querySelector('.om-sa-reskin-lock-note svg')).toBeNull();
    expect(document.querySelector('.om-sa-reskin-preset-desc')).toBeNull();
    expect(document.querySelector('.om-sa-reskin-footer-hint')).toBeNull();

    const submitBtn = document.querySelector<HTMLButtonElement>('.om-sa-reskin-submit-btn');
    expect(submitBtn?.disabled).toBe(true);

    // Select first preset ("Quirky Doodle Cartoon")
    await act(async () => {
      presetButtons[0].click();
    });
    expect(presetButtons[0].getAttribute('aria-checked')).toBe('true');
    expect(submitBtn?.disabled).toBe(false);

    // Switching to second preset keeps single-select semantics
    await act(async () => {
      presetButtons[1].click();
    });
    expect(presetButtons[0].getAttribute('aria-checked')).toBe('false');
    expect(presetButtons[1].getAttribute('aria-checked')).toBe('true');

    // Custom notes textarea stays collapsed by default below the reference upload zone
    expect(document.querySelector('.om-sa-reskin-textarea')).toBeNull();
    const notesToggle = document.querySelector<HTMLButtonElement>('.om-sa-reskin-notes-toggle')!;
    expect(notesToggle.getAttribute('aria-expanded')).toBe('false');

    await act(async () => {
      notesToggle.click();
    });
    expect(notesToggle.getAttribute('aria-expanded')).toBe('true');

    // Add custom description text
    const textarea = document.querySelector<HTMLTextAreaElement>('.om-sa-reskin-textarea')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
      setter?.call(textarea, 'Add golden ink particles');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      submitBtn!.click();
    });

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      template: sampleTemplate,
      preset: GAME_RESKIN_PRESETS[1],
      customPrompt: 'Add golden ink particles',
      referenceAttachment: null,
    });

    act(() => root.unmount());
  });

  it('allows uploading a style reference image and submitting without selecting any preset', async () => {
    const uploadedRef: SuperAgentResourceAttachment = {
      id: 'asset-style-99',
      kind: 'asset',
      title: 'moodboard.png',
      modality: 'image',
      versionId: 'v1',
      previewUrl: '/motion-api/assets/asset-style-99/versions/v1/media',
    };
    const uploadSpy = vi.spyOn(superAgentClient, 'uploadSuperAgentFile').mockResolvedValue(uploadedRef);

    const { root, onSubmit, onResourcesUploaded } = renderDrawer();
    await flush();

    const fileInput = document.querySelector<HTMLInputElement>('.om-sa-reskin-file-input')!;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'moodboard.png', { type: 'image/png' });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });

    await act(async () => {
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flush();

    expect(uploadSpy).toHaveBeenCalledTimes(1);
    expect(onResourcesUploaded).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.om-sa-reskin-ref-preview')?.textContent).toContain('moodboard.png');

    const submitBtn = document.querySelector<HTMLButtonElement>('.om-sa-reskin-submit-btn')!;
    expect(submitBtn.disabled).toBe(false);

    await act(async () => {
      submitBtn.click();
    });

    expect(onSubmit).toHaveBeenCalledWith({
      template: sampleTemplate,
      preset: null,
      customPrompt: '',
      referenceAttachment: uploadedRef,
    });

    act(() => root.unmount());
  });
});
