type ShortcutKey = Pick<KeyboardEvent,
  'key' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey' | 'repeat' | 'isComposing' | 'defaultPrevented'
>;

const overlaySelector = [
  'dialog[open]', '[aria-modal="true"]', '[role="dialog"]', '[role="alertdialog"]',
  '[role="menu"]', '[role="listbox"]', '.otv-od-positioner', '.otv-picker-popover', '.otv-dock-popover',
].join(', ');

export function projectShortcut(
  event: ShortcutKey,
  target: Pick<HTMLElement, 'tagName' | 'isContentEditable'> | null,
  state: { modal: unknown; filePreview: unknown },
  root: { querySelectorAll(selector: string): ArrayLike<Pick<Element, 'checkVisibility'>> },
): 'new-project' | 'link-folder' | null {
  if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
      event.defaultPrevented || event.repeat || event.isComposing || state.modal || state.filePreview) return null;
  if (target?.isContentEditable || (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return null;
  const key = event.key.toLowerCase();
  if (key !== 'n' && key !== 'o') return null;
  // Some popovers stay mounted while hidden.
  const overlays = Array.from(root.querySelectorAll(overlaySelector));
  if (overlays.some((el) => el.checkVisibility({ visibilityProperty: true }))) return null;
  return key === 'n' ? 'new-project' : 'link-folder';
}
