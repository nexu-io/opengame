// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n/I18n';
import {
  applyVisualPatchToElement,
  applyVisualPatchToHtml,
  canDeleteVisualElement,
  createVisualHistory,
  describeVisualElement,
  inspectElementInHtml,
  pushVisualSnapshot,
  redoVisualHistory,
  undoVisualHistory,
  VISUAL_OUTLINE_ATTR,
  type CloudVisualSelectedElement,
} from '../../../packages/opendesign-studio/src/edit-mode/cloud-visual-engine';
import { CloudVisualEditPanel } from '../../../packages/opendesign-studio/src/components/cloud/CloudVisualEditPanel';

function parseHtml(bodyInnerHtml: string): Document {
  return new DOMParser().parseFromString(`<!DOCTYPE html><html><body>${bodyInnerHtml}</body></html>`, 'text/html');
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('cloud-visual-engine last visible element guard (OPEND-7910)', () => {
  it('blocks deleting the sole visible element in body', () => {
    const html = '<!DOCTYPE html><html><body><h1 id="only">Hello</h1></body></html>';
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const heading = doc.getElementById('only')!;

    expect(canDeleteVisualElement(heading, doc)).toBe(false);
    expect(describeVisualElement(heading, doc)?.canDelete).toBe(false);
    expect(applyVisualPatchToElement(heading, { delete: true })).toBe(false);
    expect(doc.getElementById('only')).not.toBeNull();

    const patched = applyVisualPatchToHtml(html, '#only', { delete: true }, 'only');
    expect(patched.applied).toBe(false);
    expect(patched.html).toBe(html);
  });

  it('ignores editor overlays, non-rendered tags, empty containers, and hidden elements', () => {
    const doc = parseHtml(`
      <div ${VISUAL_OUTLINE_ATTR}="select">overlay</div>
      <div data-om-hover="1">hover</div>
      <script>console.log('x')</script>
      <style>.a { color: red; }</style>
      <noscript>fallback</noscript>
      <template><p>in template</p></template>
      <p hidden>hidden attr</p>
      <div style="display:none">display none</div>
      <div style="display:none"><span style="visibility:visible">still hidden</span></div>
      <span style="visibility:hidden">visibility hidden</span>
      <input type="hidden" value="secret" />
      <div class="empty-shell">   </div>
      <section id="wrap"><p id="sole">Only visible text</p></section>
    `);
    const sole = doc.getElementById('sole')!;
    const wrap = doc.getElementById('wrap')!;

    expect(canDeleteVisualElement(sole, doc)).toBe(false);
    expect(canDeleteVisualElement(wrap, doc)).toBe(false);
  });

  it('allows deletion when another visible text, media, graphics, or sized box remains', () => {
    const withSiblingText = parseHtml('<h1 id="a">First</h1><p id="b">Second</p>');
    expect(canDeleteVisualElement(withSiblingText.getElementById('a')!, withSiblingText)).toBe(true);

    const withImage = parseHtml('<h1 id="a">Title</h1><img src="hero.png" alt="Hero" />');
    expect(canDeleteVisualElement(withImage.getElementById('a')!, withImage)).toBe(true);

    const withSvg = parseHtml('<h1 id="a">Title</h1><svg viewBox="0 0 10 10"><circle r="4" /></svg>');
    expect(canDeleteVisualElement(withSvg.getElementById('a')!, withSvg)).toBe(true);

    const withSizedBox = parseHtml('<h1 id="a">Title</h1><div style="width:120px;height:60px;background:red"></div>');
    expect(canDeleteVisualElement(withSizedBox.getElementById('a')!, withSizedBox)).toBe(true);

    const withVisibleChild = parseHtml(
      '<h1 id="a">Title</h1><div style="visibility:hidden"><span style="visibility:visible">Visible child</span></div>',
    );
    expect(canDeleteVisualElement(withVisibleChild.getElementById('a')!, withVisibleChild)).toBe(true);

    const withAudioControls = parseHtml('<h1 id="a">Title</h1><audio controls src="track.mp3"></audio>');
    expect(canDeleteVisualElement(withAudioControls.getElementById('a')!, withAudioControls)).toBe(true);
  });

  it('ignores zero-sized SVG sprites, 0x0 images, and controls-less audio in both layout and detached DOM', () => {
    const detached = parseHtml(`
      <svg width="0" height="0" aria-hidden="true"><defs><symbol id="icon"></symbol></defs></svg>
      <img width="0" height="0" src="pixel.png" alt="" />
      <audio src="bgm.mp3"></audio>
      <h1 id="sole">Visible</h1>
    `);
    expect(canDeleteVisualElement(detached.getElementById('sole')!, detached)).toBe(false);

    const liveLike = parseHtml('<svg id="sprite"><defs></defs></svg><div id="card"></div><h1 id="sole">Visible</h1>');
    vi.spyOn(liveLike.body, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 1024, height: 768, top: 0, left: 0, right: 1024, bottom: 768, toJSON: () => ({}),
    });
    vi.spyOn(liveLike.getElementById('sprite')!, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}),
    });
    const cardRect = vi.spyOn(liveLike.getElementById('card')!, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}),
    });
    expect(canDeleteVisualElement(liveLike.getElementById('sole')!, liveLike)).toBe(false);

    cardRect.mockReturnValue({
      x: 0, y: 0, width: 200, height: 120, top: 0, left: 0, right: 200, bottom: 120, toJSON: () => ({}),
    });
    expect(canDeleteVisualElement(liveLike.getElementById('sole')!, liveLike)).toBe(true);
  });

  it('recomputes canDelete across delete, undo, and redo', () => {
    const initialHtml = '<!DOCTYPE html><html><body><h1 id="first">A</h1><p id="second">B</p></body></html>';
    let history = createVisualHistory(initialHtml);

    const initialDoc = new DOMParser().parseFromString(history.present, 'text/html');
    const secondBefore = describeVisualElement(initialDoc.getElementById('second')!, initialDoc)!;
    expect(secondBefore.canDelete).toBe(true);

    const deletedFirst = applyVisualPatchToHtml(history.present, '#first', { delete: true }, 'first');
    expect(deletedFirst.applied).toBe(true);
    history = pushVisualSnapshot(history, deletedFirst.html);

    const secondAfterDelete = inspectElementInHtml(history.present, secondBefore)!;
    expect(secondAfterDelete.canDelete).toBe(false);
    expect(applyVisualPatchToHtml(history.present, '#second', { delete: true }, 'second').applied).toBe(false);

    history = undoVisualHistory(history);
    const secondAfterUndo = inspectElementInHtml(history.present, secondAfterDelete)!;
    expect(secondAfterUndo.canDelete).toBe(true);

    history = redoVisualHistory(history);
    const secondAfterRedo = inspectElementInHtml(history.present, secondAfterUndo)!;
    expect(secondAfterRedo.canDelete).toBe(false);
  });
});

describe('CloudVisualEditPanel delete guard UI', () => {
  function makeSelected(canDelete: boolean): CloudVisualSelectedElement {
    return {
      selector: '#only',
      elementId: 'only',
      tagName: 'h1',
      label: 'Only Heading',
      text: 'Only Heading',
      hasElementChildren: false,
      isImage: false,
      isTextEditable: true,
      canDelete,
      isLinkOrButton: false,
      ancestors: [],
      styles: {
        color: '#000000',
        backgroundColor: '',
        fontSize: '24px',
        fontWeight: '700',
        textAlign: 'left',
        lineHeight: '1.2',
        padding: '0px',
        margin: '0px',
        borderRadius: '0px',
        opacity: '1',
      },
      rect: { x: 0, y: 0, width: 200, height: 40 },
    };
  }

  function mountPanel(selected: CloudVisualSelectedElement, locale = 'en', onApplyPatch = vi.fn()) {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <I18nProvider initialLocale={locale}>
          <CloudVisualEditPanel
            selected={selected}
            syncVersion={1}
            writable={true}
            dirty={false}
            canUndo={false}
            canRedo={false}
            saving={false}
            conflict={false}
            busy={false}
            onApplyPatch={onApplyPatch}
            onSelectAncestor={vi.fn()}
            onUploadImage={vi.fn(async () => null)}
            onUndo={vi.fn()}
            onRedo={vi.fn()}
            onSave={vi.fn()}
            onDiscard={vi.fn()}
          />
        </I18nProvider>,
      );
    });
    return { container, onApplyPatch, unmount: () => act(() => root.unmount()) };
  }

  it.each([
    ['en', 'Cannot delete the last visible element on the page'],
    ['zh-CN', '不能删除页面中最后一个可见元素'],
    ['zh-TW', '無法刪除頁面中最後一個可見元素'],
  ])('disables delete and renders localized guard message in %s when canDelete is false', (locale, expected) => {
    const { container, onApplyPatch, unmount } = mountPanel(makeSelected(false), locale);
    try {
      const btn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-visual-delete-element"]')!;
      expect(btn.disabled).toBe(true);
      expect(btn.title).toBe(expected);

      const guard = container.querySelector('[data-testid="cloud-visual-delete-guard"]');
      expect(guard?.textContent).toBe(expected);

      act(() => {
        btn.click();
      });
      expect(onApplyPatch).not.toHaveBeenCalled();
    } finally {
      unmount();
    }
  });

  it('enables delete and dispatches { delete: true } when canDelete is true', () => {
    const { container, onApplyPatch, unmount } = mountPanel(makeSelected(true), 'en');
    try {
      const btn = container.querySelector<HTMLButtonElement>('[data-testid="cloud-visual-delete-element"]')!;
      expect(btn.disabled).toBe(false);
      expect(container.querySelector('[data-testid="cloud-visual-delete-guard"]')).toBeNull();

      act(() => {
        btn.click();
      });
      expect(onApplyPatch).toHaveBeenCalledWith({ delete: true });
    } finally {
      unmount();
    }
  });
});
