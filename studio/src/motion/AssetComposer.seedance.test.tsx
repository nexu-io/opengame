// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { AssetComposer } from './AssetComposer';
import { mediaEditorDestination } from './creativeStudios';
import { guestMediaCatalog } from './guestMediaCatalog';
import { withOpenDesignModels } from './imageMenuModels';
import { resolveStudioModelForHub } from './mediaHubTargets';
import { applyStudioUrlPrefill, readStudioUrlPrefill } from './studioUrlPrefill';

vi.mock('../i18n/I18n', () => ({ useI18n: () => ({ t: (text: string) => text, locale: 'en' }) }));
vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({}) }));

it('shows the same Seedance 2.6 guest model for a community remix and a vertical 10s landing link', async () => {
  const params = new URLSearchParams('model=opendesign:doubao-seedance-2-6-261215&ratio=9:16&duration=10');
  const modelId = params.get('model')!;
  const placeholder = withOpenDesignModels([], []).find(model => model.id === 'account:doubao-seedance-2-6-261215');
  expect(placeholder?.maxInputImages).toBe(30);
  expect(placeholder?.nativeOptions).toMatchObject({ max_input_videos: 10, max_input_audios: 10, max_total_inputs: 50 });
  const remix = resolveStudioModelForHub('seedance-2-6', guestMediaCatalog.models, guestMediaCatalog.status.providers);
  expect(remix?.id).toBe(modelId);
  const draft = applyStudioUrlPrefill('video', undefined, readStudioUrlPrefill(params, 'video')!, modelId);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<AssetComposer
      active draft={draft} setDraft={vi.fn()} agentReferences={[]} setAgentReferences={vi.fn()}
      jobs={[]} mode="direct" onMode={vi.fn()} taskIds={{}} selectingTask={false}
      history={{ tasks: [], loading: false, onRetry: vi.fn(), onSelect: vi.fn() }}
      onNew={vi.fn()} onChatChanged={vi.fn()} onChatStarted={vi.fn()} onCancel={vi.fn()}
      onView={vi.fn()} onReference={vi.fn()} onCreated={vi.fn()} onError={vi.fn()} onClose={vi.fn()}
      studio={{
        guestPreview: true, destination: mediaEditorDestination('text-to-video', modelId),
        catalog: { catalog: guestMediaCatalog, failed: false, retry: vi.fn() }, chooseModel: vi.fn(), remember: vi.fn(),
      }}
    />));
    expect(container.querySelector('button[aria-label="Generation model"]')?.textContent).toContain('Seedance 2.6');
    const strip = container.querySelector('button.om-video-param-strip')?.textContent;
    expect(strip).toContain('9:16');
    expect(strip).toContain('10s');
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
