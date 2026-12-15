/**
 * Pure HTML visual-editing patch engine and immutable undo/redo history stack for Design Studio.
 * Operates strictly on clean source HTML (never bridge-injected srcdoc) so saving produces
 * clean, self-contained HTML without any editor runtime artifacts.
 */

export type VisualAncestor = {
  selector: string;
  elementId?: string;
  tagName: string;
  label: string;
};

export type VisualSelectedElement = {
  selector: string;
  elementId?: string;
  tagName: string;
  label: string;
  text: string;
  hasElementChildren: boolean;
  isImage: boolean;
  imageSrc?: string;
  imageAlt?: string;
  isLinkOrButton: boolean;
  href?: string;
  ancestors?: VisualAncestor[];
  styles: {
    color: string;
    backgroundColor: string;
    fontSize: string;
    padding: string;
    margin: string;
    borderRadius: string;
    opacity: string;
  };
  rect: { x: number; y: number; width: number; height: number };
};

export type VisualElementPatch = {
  text?: string;
  imageSrc?: string;
  imageAlt?: string;
  href?: string;
  color?: string;
  backgroundColor?: string;
  fontSize?: string;
  padding?: string;
  margin?: string;
  borderRadius?: string;
  opacity?: string;
  delete?: boolean;
};

export type VisualEditHistory = {
  baseHtml: string;
  past: string[];
  present: string;
  future: string[];
};

const MAX_HISTORY_STEPS = 50;

export function createVisualHistory(initialHtml: string): VisualEditHistory {
  return { baseHtml: initialHtml, past: [], present: initialHtml, future: [] };
}

export function pushVisualSnapshot(
  history: VisualEditHistory,
  nextHtml: string,
  options?: { coalesce?: boolean },
): VisualEditHistory {
  if (nextHtml === history.present) return history;
  if (options?.coalesce && history.past.length > 0) {
    return { ...history, present: nextHtml, future: [] };
  }
  const past = [...history.past, history.present];
  if (past.length > MAX_HISTORY_STEPS) past.splice(0, past.length - MAX_HISTORY_STEPS);
  return { ...history, past, present: nextHtml, future: [] };
}

export function canUndoVisualHistory(history: VisualEditHistory): boolean {
  return history.past.length > 0;
}

export function canRedoVisualHistory(history: VisualEditHistory): boolean {
  return history.future.length > 0;
}

export function isVisualHistoryDirty(history: VisualEditHistory): boolean {
  return history.present !== history.baseHtml;
}

export function undoVisualHistory(history: VisualEditHistory): VisualEditHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1]!;
  return {
    ...history,
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  };
}

export function redoVisualHistory(history: VisualEditHistory): VisualEditHistory {
  if (history.future.length === 0) return history;
  const next = history.future[0]!;
  return {
    ...history,
    past: [...history.past, history.present],
    present: next,
    future: history.future.slice(1),
  };
}

/** Reject dangerous URI schemes (`javascript:`, `vbscript:`, `data:text/html`) on edited links. */
export function sanitizeVisualHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const compact = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:') || compact.startsWith('data:text/html')) {
    return null;
  }
  return trimmed;
}

/** Reject dangerous URI schemes on edited `<img src>` values while allowing relative paths, https/http, and image data URLs. */
export function sanitizeVisualImageSrc(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const compact = trimmed.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:')) return null;
  if (compact.startsWith('data:') && !compact.startsWith('data:image/')) return null;
  return trimmed;
}

/** Format a computed CSS color into a compact `#rrggbb` hex string (or `transparent`) so narrow inspector fields never clip `rgb(...)`. */
export function formatVisualColorInput(value: string | undefined): string {
  if (!value) return '';
  const v = value.trim();
  if (!v) return '';
  if (v.toLowerCase() === 'transparent' || /^rgba\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0(?:\.0+)?\s*\)$/i.test(v)) {
    return 'transparent';
  }
  const hex = cssColorToHex(v, '');
  return hex || v;
}
export function cssColorToHex(value: string | undefined, fallback = '#000000'): string {
  if (!value) return fallback;
  const v = value.trim();
  const hex6 = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex6) return `#${hex6[1]!.toLowerCase()}`;
  const hex3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(v);
  if (hex3) return `#${hex3[1]}${hex3[1]}${hex3[2]}${hex3[2]}${hex3[3]}${hex3[3]}`.toLowerCase();
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*[\d.]+)?\s*\)$/i.exec(v);
  if (rgb) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0');
    return `#${toHex(rgb[1]!)}${toHex(rgb[2]!)}${toHex(rgb[3]!)}`;
  }
  return fallback;
}

function resolveTarget(doc: Document, selector: string, elementId?: string): Element | null {
  if (elementId) {
    const byId = doc.getElementById(elementId);
    if (byId) return byId;
  }
  if (selector) {
    try {
      const exact = doc.querySelector(selector);
      if (exact) return exact;
    } catch { /* ignore invalid selector */ }
  }
  return null;
}

function serializeDocument(doc: Document, originalHtml: string): string {
  // Strip any stray bridge/hover artifacts before serializing clean HTML.
  doc.querySelectorAll('[data-om-hover], [data-om-visual-outline], script[data-om-design-bridge], script[data-om-preview-bridge]').forEach(el => el.remove());
  const doctypeMatch = /^\s*(<!doctype\b[^>]*>)/i.exec(originalHtml);
  const doctype = doctypeMatch ? `${doctypeMatch[1]}\n` : '<!DOCTYPE html>\n';
  return `${doctype}${doc.documentElement.outerHTML}`;
}

/**
 * Apply a single visual edit patch to clean source HTML and return the updated HTML.
 * Preserves DOCTYPE, `<head>`, styles, scripts, and unrelated DOM untouched.
 */
export function applyVisualPatchToHtml(
  sourceHtml: string,
  selector: string,
  patch: VisualElementPatch,
  elementId?: string,
): { html: string; applied: boolean } {
  const doc = new DOMParser().parseFromString(sourceHtml, 'text/html');
  const target = resolveTarget(doc, selector, elementId);
  if (!target || target === doc.documentElement || target === doc.body) {
    return { html: sourceHtml, applied: false };
  }

  if (patch.delete) {
    target.remove();
    return { html: serializeDocument(doc, sourceHtml), applied: true };
  }

  if (patch.text !== undefined) {
    if (target.children.length > 0) {
      let replacedTextNode = false;
      for (const node of Array.from(target.childNodes)) {
        if (node.nodeType === Node.TEXT_NODE && (node.nodeValue ?? '').trim().length > 0) {
          node.nodeValue = patch.text;
          replacedTextNode = true;
          break;
        }
      }
      if (!replacedTextNode) target.textContent = patch.text;
    } else {
      target.textContent = patch.text;
    }
  }

  const tagName = target.tagName.toLowerCase();
  if (tagName === 'img') {
    if (patch.imageSrc !== undefined) {
      const safeSrc = sanitizeVisualImageSrc(patch.imageSrc);
      if (safeSrc === null) return { html: sourceHtml, applied: false };
      target.setAttribute('src', safeSrc);
    }
    if (patch.imageAlt !== undefined) {
      target.setAttribute('alt', patch.imageAlt);
    }
  }

  if (patch.href !== undefined) {
    const safeHref = sanitizeVisualHref(patch.href);
    if (safeHref === null) return { html: sourceHtml, applied: false };
    const link = tagName === 'a' ? target : target.closest('a');
    if (link) {
      if (safeHref) link.setAttribute('href', safeHref);
      else link.removeAttribute('href');
    } else if (safeHref) {
      target.setAttribute('data-href', safeHref);
    } else {
      target.removeAttribute('data-href');
    }
  }

  const htmlEl = target as HTMLElement;
  if (patch.color !== undefined) htmlEl.style.color = patch.color;
  if (patch.backgroundColor !== undefined) htmlEl.style.backgroundColor = patch.backgroundColor;
  if (patch.fontSize !== undefined) htmlEl.style.fontSize = patch.fontSize;
  if (patch.padding !== undefined) htmlEl.style.padding = patch.padding;
  if (patch.margin !== undefined) htmlEl.style.margin = patch.margin;
  if (patch.borderRadius !== undefined) htmlEl.style.borderRadius = patch.borderRadius;
  if (patch.opacity !== undefined) htmlEl.style.opacity = patch.opacity;

  return { html: serializeDocument(doc, sourceHtml), applied: true };
}

/**
 * Re-inspect a previously selected element inside updated source HTML (used after Undo/Redo so
 * the right-side property panel stays synced to the restored DOM state without forcing a re-click).
 */
export function inspectElementInHtml(
  sourceHtml: string,
  previous: VisualSelectedElement | null,
): VisualSelectedElement | null {
  if (!previous) return null;
  const doc = new DOMParser().parseFromString(sourceHtml, 'text/html');
  const target = resolveTarget(doc, previous.selector, previous.elementId);
  if (!target || target === doc.documentElement || target === doc.body) return null;
  const tagName = target.tagName.toLowerCase();
  const isImage = tagName === 'img';
  const link = tagName === 'a' ? target : target.closest('a');
  const isLinkOrButton = tagName === 'a' || tagName === 'button' || Boolean(link);
  let text = '';
  if (target.children.length > 0) {
    const firstText = Array.from(target.childNodes).find(n => n.nodeType === Node.TEXT_NODE && (n.nodeValue ?? '').trim().length > 0);
    text = (firstText?.nodeValue ?? target.textContent ?? '').trim();
  } else {
    text = (target.textContent ?? '').trim();
  }
  const htmlEl = target as HTMLElement;
  return {
    ...previous,
    tagName,
    label: text.slice(0, 48) || previous.label,
    text,
    hasElementChildren: target.children.length > 0,
    isImage,
    ...(isImage ? { imageSrc: target.getAttribute('src') ?? '', imageAlt: target.getAttribute('alt') ?? '' } : {}),
    isLinkOrButton,
    ...(isLinkOrButton ? { href: link ? (link.getAttribute('href') ?? '') : (target.getAttribute('data-href') ?? '') } : {}),
    styles: {
      color: htmlEl.style.color || previous.styles.color,
      backgroundColor: htmlEl.style.backgroundColor || previous.styles.backgroundColor,
      fontSize: htmlEl.style.fontSize || previous.styles.fontSize,
      padding: htmlEl.style.padding || previous.styles.padding,
      margin: htmlEl.style.margin || previous.styles.margin,
      borderRadius: htmlEl.style.borderRadius || previous.styles.borderRadius,
      opacity: htmlEl.style.opacity || previous.styles.opacity,
    },
  };
}

export type StagedVisualAsset = {
  path: string;
  base64: string;
  dataUrl: string;
};

/**
 * Rewrite staged local uploaded image data URLs referenced in the edited HTML into clean
 * project-relative asset paths (`assets/...`) and return only the assets still referenced so
 * discarded or replaced uploads are never written to storage.
 */
export function materializeStagedVisualAssets(
  html: string,
  staged: Iterable<StagedVisualAsset>,
): { html: string; assetFiles: Array<{ path: string; content: string; encoding: 'base64' }> } {
  let nextHtml = html;
  const assetFiles: Array<{ path: string; content: string; encoding: 'base64' }> = [];
  for (const item of staged) {
    if (!item.dataUrl || !nextHtml.includes(item.dataUrl)) continue;
    nextHtml = nextHtml.split(item.dataUrl).join(item.path);
    assetFiles.push({ path: item.path, content: item.base64, encoding: 'base64' });
  }
  return { html: nextHtml, assetFiles };
}
