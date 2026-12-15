// Runs inside the sandboxed Design preview iframe (both srcdoc and cloud isolated preview origin).
// Handles visual manual editing hover/select outlines and live 60fps DOM preview patches without iframe reloads.
export const DESIGN_VISUAL_EDIT_BRIDGE = `
  let visualEditEnabled = false;
  let visualSelectedEl = null;

  const visualHoverBox = document.createElement('div');
  visualHoverBox.setAttribute('data-om-visual-outline', 'hover');
  visualHoverBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483645;outline:1.5px dashed #38bdf8;background:rgba(56,189,248,0.08);border-radius:3px;display:none;transition:all 50ms ease;';

  const visualSelectBox = document.createElement('div');
  visualSelectBox.setAttribute('data-om-visual-outline', 'select');
  visualSelectBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483646;outline:2px solid #63fe13;background:rgba(99,254,19,0.08);border-radius:3px;display:none;';

  function mountVisualBoxes() {
    if (!document.body) return;
    if (!visualHoverBox.isConnected) document.body.appendChild(visualHoverBox);
    if (!visualSelectBox.isConnected) document.body.appendChild(visualSelectBox);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountVisualBoxes);
  else mountVisualBoxes();

  function visualCssPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) {
      const byId = '#' + CSS.escape(el.id);
      try { if (document.querySelectorAll(byId).length === 1) return byId; } catch {}
    }
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      let seg = cur.tagName.toLowerCase();
      if (cur.id) {
        const byId = '#' + CSS.escape(cur.id);
        try {
          if (document.querySelectorAll(byId).length === 1) {
            parts.unshift(byId);
            break;
          }
        } catch {}
      }
      if (cur.parentElement) {
        let index = 1;
        for (let sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) {
          if (sib.tagName === cur.tagName) index++;
        }
        seg += ':nth-of-type(' + index + ')';
      }
      parts.unshift(seg);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function visualBoxFor(boxEl, target) {
    if (!target || !target.isConnected) { boxEl.style.display = 'none'; return; }
    mountVisualBoxes();
    const r = target.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) { boxEl.style.display = 'none'; return; }
    boxEl.style.display = 'block';
    boxEl.style.left = r.left + 'px';
    boxEl.style.top = r.top + 'px';
    boxEl.style.width = r.width + 'px';
    boxEl.style.height = r.height + 'px';
  }

  function describeVisualElement(el) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const tagName = el.tagName.toLowerCase();
    const closestLink = tagName === 'a' ? el : (el.closest ? el.closest('a') : null);
    const text = (el.innerText !== undefined ? el.innerText : (el.textContent || '')).replace(/\\s+/g, ' ').trim();
    const label = el.getAttribute('aria-label') || (text ? text.slice(0, 48) : tagName);
    const isImage = tagName === 'img';
    const isLinkOrButton = tagName === 'a' || tagName === 'button' || Boolean(closestLink);
    const ancestors = [];
    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement && ancestors.length < 4) {
      const pTag = parent.tagName.toLowerCase();
      const pLabel = parent.id ? (pTag + '#' + parent.id) : pTag;
      ancestors.unshift({
        selector: visualCssPath(parent),
        elementId: parent.id || undefined,
        tagName: pTag,
        label: pLabel,
      });
      parent = parent.parentElement;
    }
    return {
      selector: visualCssPath(el),
      elementId: el.id || undefined,
      tagName,
      label,
      text: text.slice(0, 2000),
      hasElementChildren: el.children && el.children.length > 0,
      isImage,
      imageSrc: isImage ? (el.getAttribute('src') || el.src || '') : undefined,
      imageAlt: isImage ? (el.getAttribute('alt') || '') : undefined,
      isLinkOrButton,
      href: closestLink ? (closestLink.getAttribute('href') || '') : (el.getAttribute('data-href') || ''),
      ancestors,
      styles: {
        color: cs.color || '',
        backgroundColor: cs.backgroundColor || '',
        fontSize: cs.fontSize || '',
        padding: el.style.padding || cs.padding || '',
        margin: el.style.margin || cs.margin || '',
        borderRadius: el.style.borderRadius || cs.borderRadius || '',
        opacity: cs.opacity || '1',
      },
      rect: { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    };
  }

  function isVisualOverlay(el) {
    return !el || el === visualHoverBox || el === visualSelectBox
      || (el.getAttribute && (el.getAttribute('data-om-visual-outline') || el.getAttribute('data-om-hover')))
      || el === document.documentElement || el === document.body;
  }

  function findVisualTarget(selector, elementId) {
    if (elementId) {
      try {
        const byId = document.getElementById(elementId);
        if (byId) return byId;
      } catch {}
    }
    if (typeof selector === 'string' && selector) {
      try { return document.querySelector(selector); } catch {}
    }
    return null;
  }

  document.addEventListener('mousemove', (e) => {
    if (!visualEditEnabled) { visualHoverBox.style.display = 'none'; return; }
    const el = e.target;
    if (isVisualOverlay(el) || el === visualSelectedEl) { visualHoverBox.style.display = 'none'; return; }
    visualBoxFor(visualHoverBox, el);
  }, true);

  document.addEventListener('mouseleave', () => {
    visualHoverBox.style.display = 'none';
  }, true);

  document.addEventListener('click', (e) => {
    if (!visualEditEnabled) return;
    const el = e.target;
    if (isVisualOverlay(el)) return;
    e.preventDefault();
    e.stopPropagation();
    visualSelectedEl = el;
    visualHoverBox.style.display = 'none';
    visualBoxFor(visualSelectBox, el);
    window.parent.postMessage({
      type: 'om:design-visual-select',
      token: TOKEN,
      element: describeVisualElement(el),
    }, '*');
  }, true);

  const syncSelectedVisualOutline = () => {
    if (visualEditEnabled && visualSelectedEl && visualSelectedEl.isConnected) {
      visualBoxFor(visualSelectBox, visualSelectedEl);
    } else {
      visualSelectBox.style.display = 'none';
    }
  };
  window.addEventListener('scroll', syncSelectedVisualOutline, { capture: true, passive: true });
  window.addEventListener('resize', syncSelectedVisualOutline);

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || typeof m !== 'object' || m.token !== TOKEN) return;
    if (m.type === 'om:design-visual-mode') {
      visualEditEnabled = Boolean(m.enabled);
      if (!visualEditEnabled) {
        visualSelectedEl = null;
        visualHoverBox.style.display = 'none';
        visualSelectBox.style.display = 'none';
      }
      return;
    }
    if (m.type === 'om:design-visual-clear') {
      visualSelectedEl = null;
      visualSelectBox.style.display = 'none';
      return;
    }
    if (m.type === 'om:design-visual-restore-scroll') {
      const sx = Number.isFinite(m.x) ? m.x : 0;
      const sy = Number.isFinite(m.y) ? m.y : 0;
      window.scrollTo(sx, sy);
      requestAnimationFrame(() => {
        window.scrollTo(sx, sy);
        syncSelectedVisualOutline();
      });
      return;
    }
    if (m.type === 'om:design-visual-select-selector' && visualEditEnabled) {
      const selectNow = () => {
        const target = findVisualTarget(m.selector, m.elementId);
        if (target && !isVisualOverlay(target)) {
          visualSelectedEl = target;
          visualHoverBox.style.display = 'none';
          visualBoxFor(visualSelectBox, target);
          window.parent.postMessage({
            type: 'om:design-visual-select',
            token: TOKEN,
            element: describeVisualElement(target),
          }, '*');
        } else {
          visualSelectedEl = null;
          visualSelectBox.style.display = 'none';
        }
      };
      selectNow();
      requestAnimationFrame(() => {
        if (visualSelectedEl && visualSelectedEl.isConnected) visualBoxFor(visualSelectBox, visualSelectedEl);
      });
      return;
    }
    if (m.type === 'om:design-visual-apply' && m.patch && typeof m.patch === 'object') {
      const target = findVisualTarget(m.selector, m.elementId) || visualSelectedEl;
      if (!target) return;
      const p = m.patch;
      if (p.delete) {
        target.remove();
        if (visualSelectedEl === target) visualSelectedEl = null;
        visualSelectBox.style.display = 'none';
        return;
      }
      if (typeof p.text === 'string') {
        if (target.children && target.children.length > 0) {
          let updatedNode = false;
          for (const node of Array.from(target.childNodes)) {
            if (node.nodeType === 3 && (node.nodeValue || '').trim()) {
              node.nodeValue = p.text;
              updatedNode = true;
              break;
            }
          }
          if (!updatedNode) target.textContent = p.text;
        } else {
          target.textContent = p.text;
        }
      }
      if (target.tagName && target.tagName.toLowerCase() === 'img') {
        if (typeof p.imageSrc === 'string') target.setAttribute('src', p.imageSrc);
        if (typeof p.imageAlt === 'string') target.setAttribute('alt', p.imageAlt);
      }
      if (typeof p.href === 'string') {
        const link = target.tagName.toLowerCase() === 'a' ? target : (target.closest ? target.closest('a') : null);
        if (link) {
          if (p.href) link.setAttribute('href', p.href);
          else link.removeAttribute('href');
        } else if (p.href) {
          target.setAttribute('data-href', p.href);
        } else {
          target.removeAttribute('data-href');
        }
      }
      if (typeof p.color === 'string') target.style.color = p.color;
      if (typeof p.backgroundColor === 'string') target.style.backgroundColor = p.backgroundColor;
      if (typeof p.fontSize === 'string') target.style.fontSize = p.fontSize;
      if (typeof p.padding === 'string') target.style.padding = p.padding;
      if (typeof p.margin === 'string') target.style.margin = p.margin;
      if (typeof p.borderRadius === 'string') target.style.borderRadius = p.borderRadius;
      if (typeof p.opacity === 'string') target.style.opacity = p.opacity;
      visualSelectedEl = target;
      visualBoxFor(visualSelectBox, target);
    }
  });
`;
