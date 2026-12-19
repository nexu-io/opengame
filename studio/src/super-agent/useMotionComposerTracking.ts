import { useCallback, useEffect, useMemo, useRef } from 'react';
import { sanitizeSnakeEnum, sanitizeV2EntityId } from '../../../tracking/v2/contract';
import { newTrackingId } from '../motion/reporting';
import { getV2VisitId, isTrackingV2Active, trackV2ElementClicked, trackV2ElementViewed } from '../motion/trackingV2';
import type { ResolvedV2RouteContext } from '../router/V2RouteContext';

export type MotionPick = {
  source: 'scene' | 'inspiration' | 'random' | 'placeholder' | 'template';
  id: string;
  position?: number;
};
type Source = MotionPick['source'] | 'manual' | 'unknown';
export type MotionSendMethod = 'button' | 'enter' | 'card' | 'auto';
type Origin = {
  source: Source;
  entry_id: string;
  visit: string;
  template_id?: string;
  edited: boolean;
};

export function useMotionComposerTracking(
  host: HTMLElement, route: ResolvedV2RouteContext, enabled: boolean, scope: string, homeVisit: number,
) {
  const origin = useRef<Origin | null>(null);
  const pendingInput = useRef<{ replace: boolean } | null>(null);
  const { page, scene, studio, suppressed } = route;
  const context = useMemo(() => enabled && !suppressed
    ? { page, scene, area: 'motion_composer' } : null, [enabled, suppressed, page, scene]);
  useEffect(() => {
    origin.current = null;
    pendingInput.current = null;
  }, [context, scope, homeVisit]);

  const select = useCallback((pick: MotionPick | { source: 'manual' }) => {
    if (!context) return;
    pendingInput.current = null;
    const entry_id = newTrackingId();
    const template_id = pick.source === 'template' ? sanitizeV2EntityId(pick.id) : undefined;
    if (pick.source === 'template' && template_id) {
      trackV2ElementViewed({ ...context, element: 'template', template_id, position: pick.position }, { studio });
    }
    const status = trackV2ElementClicked({
      ...context, element: pick.source, entry_id, template_id,
      ...('position' in pick ? { position: pick.position } : {}),
      ...('id' in pick && pick.source !== 'template' ? { option_value: sanitizeSnakeEnum(pick.id) } : {}),
    }, { studio });
    origin.current = status === 'queued'
      ? { source: pick.source, entry_id, template_id, visit: getV2VisitId(), edited: false } : null;
  }, [context, studio]);

  // Lexical also emits snapshots for programmatic fills, selection changes and draft restores.
  // Only associate a change with manual editing during a native text input or paste.
  useEffect(() => {
    if (!context) return;
    let timer: number | undefined;
    const capture = (event: Event) => {
      const editor = event.target;
      if (!(editor instanceof HTMLElement) || !editor.matches('.om-sa-composer-editor')) return;
      if (event.type === 'focusin') {
        trackV2ElementViewed({ ...context, element: 'input_focus' }, { studio });
        return;
      }
      if (event.type === 'paste' && !(event as ClipboardEvent).clipboardData?.types.includes('text/plain')) return;
      const selection = editor.ownerDocument.getSelection();
      const replace = !!selection && !selection.isCollapsed && editor.contains(selection.anchorNode)
        && editor.contains(selection.focusNode)
        && selection.toString().replaceAll('\n', '') === editor.textContent?.replaceAll('\n', '');
      const change = { replace: replace || !!pendingInput.current?.replace };
      pendingInput.current = change;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (pendingInput.current === change) pendingInput.current = null;
      }, 0);
    };
    const events = ['focusin', 'beforeinput', 'input', 'paste'];
    for (const event of events) host.addEventListener(event, capture, true);
    return () => {
      window.clearTimeout(timer);
      for (const event of events) host.removeEventListener(event, capture, true);
    };
  }, [context, host, studio]);

  const change = useCallback((nonempty: boolean) => {
    if (!context) return;
    const pending = pendingInput.current;
    pendingInput.current = null;
    if (!nonempty) {
      origin.current = null;
      return;
    }
    if (!pending) return;
    const prior = origin.current;
    if (!prior || prior.visit !== getV2VisitId() || pending.replace) {
      select({ source: 'manual' });
    } else if (prior.source !== 'manual' && !prior.edited) {
      prior.edited = true;
      trackV2ElementClicked({ ...context, element: 'edit_prompt', option_value: prior.source,
        entry_id: prior.entry_id, template_id: prior.template_id }, { studio });
    }
  }, [context, select, studio]);

  const send = useCallback((method: MotionSendMethod) => {
    if (!context || !isTrackingV2Active()) return null;
    const visit = getV2VisitId();
    const entry: Origin = origin.current?.visit === visit ? origin.current
      : { entry_id: newTrackingId(), source: 'unknown', visit, edited: false };
    const props = { ...context, entry_id: entry.entry_id, option_value: entry.source, template_id: entry.template_id };
    trackV2ElementClicked({ ...props, element: 'send_' + method }, { studio });
    // Capture the origin before the editor is cleared and navigation changes the active slot.
    return {
      accepted(chatId: string) {
        trackV2ElementClicked({ ...props, element: 'send_accepted', chat_id: chatId }, { studio });
        if (origin.current === entry) origin.current = null;
      },
      restore() {
        if (entry.source !== 'unknown' && !origin.current && entry.visit === getV2VisitId()) origin.current = entry;
      },
    };
  }, [context, studio]);
  return { select, change, send };
}
