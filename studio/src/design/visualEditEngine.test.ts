// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  applyVisualPatchToHtml,
  canRedoVisualHistory,
  canUndoVisualHistory,
  createVisualHistory,
  cssColorToHex,
  formatVisualColorInput,
  inspectElementInHtml,
  isVisualHistoryDirty,
  materializeStagedVisualAssets,
  pushVisualSnapshot,
  redoVisualHistory,
  sanitizeVisualHref,
  sanitizeVisualImageSrc,
  undoVisualHistory,
} from './visualEditEngine';

const SAMPLE_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>Demo</title></head>
<body>
  <header>
    <h1 id="hero-title" style="color: rgb(15, 23, 42);">Hello World</h1>
    <a id="cta-link" href="https://open-design.ai">Start Now</a>
    <button id="cta-btn"><span>★</span>Launch</button>
    <img id="hero-img" src="assets/cover.png" alt="Cover">
    <p class="removable">Drop me</p>
  </header>
</body>
</html>`;

describe('visualEditEngine', () => {
  it('updates text, preserves DOCTYPE, and strips any runtime bridge elements', () => {
    const dirtyInput = SAMPLE_HTML.replace('</body>', '<div data-om-visual-outline="select"></div><script data-om-design-bridge></script></body>');
    const res = applyVisualPatchToHtml(dirtyInput, '#hero-title', { text: 'Updated Heading', color: '#2563eb', fontSize: '42px', borderRadius: '12px', padding: '8px 16px', margin: '4px' }, 'hero-title');
    expect(res.applied).toBe(true);
    expect(res.html.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(res.html).toContain('Updated Heading');
    expect(res.html).toContain('font-size: 42px');
    expect(res.html).toContain('border-radius: 12px');
    expect(res.html).not.toContain('data-om-visual-outline');
    expect(res.html).not.toContain('data-om-design-bridge');
  });

  it('preserves child icon span when editing mixed button text', () => {
    const res = applyVisualPatchToHtml(SAMPLE_HTML, '#cta-btn', { text: 'Go Live' }, 'cta-btn');
    expect(res.applied).toBe(true);
    expect(res.html).toContain('<span>★</span>Go Live');
  });

  it('updates image src/alt and rejects javascript: / data:text/html schemes', () => {
    const ok = applyVisualPatchToHtml(SAMPLE_HTML, '#hero-img', { imageSrc: 'https://cdn.example.com/hero.png', imageAlt: 'New Hero' }, 'hero-img');
    expect(ok.applied).toBe(true);
    expect(ok.html).toContain('src="https://cdn.example.com/hero.png"');
    expect(ok.html).toContain('alt="New Hero"');

    const bad = applyVisualPatchToHtml(SAMPLE_HTML, '#hero-img', { imageSrc: 'javascript:alert(1)' }, 'hero-img');
    expect(bad.applied).toBe(false);
    expect(bad.html).toBe(SAMPLE_HTML);
    expect(sanitizeVisualImageSrc('data:text/html,<script>1</script>')).toBeNull();
    expect(sanitizeVisualImageSrc('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
  });

  it('updates link href on <a> and data-href on <button>, blocking javascript: URLs', () => {
    const aRes = applyVisualPatchToHtml(SAMPLE_HTML, '#cta-link', { href: 'https://open-design.ai/pricing' }, 'cta-link');
    expect(aRes.applied).toBe(true);
    expect(aRes.html).toContain('href="https://open-design.ai/pricing"');

    const btnRes = applyVisualPatchToHtml(SAMPLE_HTML, '#cta-btn', { href: 'https://open-design.ai/app' }, 'cta-btn');
    expect(btnRes.applied).toBe(true);
    expect(btnRes.html).toContain('data-href="https://open-design.ai/app"');

    expect(sanitizeVisualHref('  JavaScript:alert(1)')).toBeNull();
    expect(applyVisualPatchToHtml(SAMPLE_HTML, '#cta-link', { href: 'javascript:alert(1)' }, 'cta-link').applied).toBe(false);
  });

  it('deletes the targeted element cleanly', () => {
    const res = applyVisualPatchToHtml(SAMPLE_HTML, 'p.removable', { delete: true });
    expect(res.applied).toBe(true);
    expect(res.html).not.toContain('Drop me');
  });

  it('tracks undo/redo/dirty state immutably', () => {
    let h = createVisualHistory('<h1>v0</h1>');
    expect(isVisualHistoryDirty(h)).toBe(false);
    expect(canUndoVisualHistory(h)).toBe(false);
    expect(canRedoVisualHistory(h)).toBe(false);

    h = pushVisualSnapshot(h, '<h1>v1</h1>');
    h = pushVisualSnapshot(h, '<h1>v2</h1>');
    expect(isVisualHistoryDirty(h)).toBe(true);
    expect(canUndoVisualHistory(h)).toBe(true);

    h = undoVisualHistory(h);
    expect(h.present).toBe('<h1>v1</h1>');
    expect(canRedoVisualHistory(h)).toBe(true);

    h = undoVisualHistory(h);
    expect(h.present).toBe('<h1>v0</h1>');
    expect(isVisualHistoryDirty(h)).toBe(false);

    h = redoVisualHistory(h);
    expect(h.present).toBe('<h1>v1</h1>');
    expect(isVisualHistoryDirty(h)).toBe(true);
  });

  it('converts rgb/rgba/3-digit hex colors to #rrggbb', () => {
    expect(cssColorToHex('rgb(15, 23, 42)')).toBe('#0f172a');
    expect(cssColorToHex('rgba(255, 0, 128, 0.5)')).toBe('#ff0080');
    expect(cssColorToHex('#abc')).toBe('#aabbcc');
    expect(cssColorToHex('transparent', '#ffffff')).toBe('#ffffff');
  });

  it('re-inspects the selected element from restored HTML after undo/redo', () => {
    const prev = {
      selector: '#cta-link',
      elementId: 'cta-link',
      tagName: 'a',
      label: 'a#cta-link',
      text: 'Edited',
      hasElementChildren: false,
      isImage: false,
      isLinkOrButton: true,
      href: 'https://new.example',
      styles: { color: '#111111', backgroundColor: 'transparent', fontSize: '16px', padding: '0px', margin: '0px', borderRadius: '0px', opacity: '1' },
      rect: { x: 0, y: 0, width: 100, height: 32 },
    };
    const restored = inspectElementInHtml(SAMPLE_HTML, prev);
    expect(restored?.text).toBe('Start Now');
    expect(restored?.href).toBe('https://open-design.ai');
    expect(inspectElementInHtml('<!doctype html><html><body></body></html>', prev)).toBeNull();
  });

  it('materializes only referenced staged image assets into relative assets/ paths', () => {
    const dataA = 'data:image/png;base64,AAA=';
    const dataB = 'data:image/png;base64,BBB=';
    const html = `<!doctype html><html><body><img src="${dataA}" /><img src="${dataA}" /></body></html>`;
    const result = materializeStagedVisualAssets(html, [
      { path: 'assets/visual-1-hero.png', base64: 'AAA=', dataUrl: dataA },
      { path: 'assets/visual-2-unused.png', base64: 'BBB=', dataUrl: dataB },
    ]);
    expect(result.html).toContain('src="assets/visual-1-hero.png"');
    expect(result.html).not.toContain(dataA);
    expect(result.assetFiles).toEqual([{ path: 'assets/visual-1-hero.png', content: 'AAA=', encoding: 'base64' }]);
  });

  it('coalesces consecutive snapshots on the same field and formats computed rgb colors cleanly', () => {
    let h = createVisualHistory('<h1>Initial</h1>');
    h = pushVisualSnapshot(h, '<h1></h1>');
    h = pushVisualSnapshot(h, '<h1>Replaced</h1>', { coalesce: true });
    expect(h.past).toEqual(['<h1>Initial</h1>']);
    expect(undoVisualHistory(h).present).toBe('<h1>Initial</h1>');

    expect(formatVisualColorInput('rgb(248, 250, 252)')).toBe('#f8fafc');
    expect(formatVisualColorInput('rgba(0, 0, 0, 0)')).toBe('transparent');
    expect(formatVisualColorInput('#63FE13')).toBe('#63fe13');
  });
});
