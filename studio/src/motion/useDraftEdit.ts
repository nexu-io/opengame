import { createContext, useContext, useLayoutEffect, useMemo, useSyncExternalStore, type ChangeEvent, type CompositionEvent } from 'react';
import { getPrivateCacheEpoch, subscribePrivateCacheInvalidation } from './swrCache';
import { trackV2DraftEdited, type V2ClientEventContext } from './trackingV2';

type TextInput = HTMLTextAreaElement | HTMLInputElement;
type InputKind = Parameters<typeof trackV2DraftEdited>[0]['input_kind'];

/**
 * One reservation per live composer. Never infer edits from state or DOM hydration.
 * A UUID can become the first business request ID, never a subsequent retry's ID.
 * No prompt, file, account, or draft metadata is persisted by this hook.
 */
export function useDraftEdit(scope: string, { studio, workType }: V2ClientEventContext, enabled = true) {
  const epoch = useSyncExternalStore(subscribePrivateCacheInvalidation, getPrivateCacheEpoch, getPrivateCacheEpoch);
  const draft = useMemo(() => ({ scope, epoch, pending: undefined as string | undefined, active: false }), [scope, epoch]);
  useLayoutEffect(() => {
    draft.active = enabled;
    return () => { draft.active = false; };
  }, [draft, enabled]);

  return useMemo(() => {
    function edit(input_kind: InputKind) {
      if (!draft.active || draft.pending || draft.epoch !== getPrivateCacheEpoch()) return;
      try {
        const draft_id = crypto.randomUUID();
        draft.pending = draft_id;
        trackV2DraftEdited({ draft_id, input_kind }, { studio, workType });
      } catch {
        // Analytics must never interrupt input, uploads, or the normal request ID fallback.
      }
    }
    return {
      edit,
      onInput(event: ChangeEvent<TextInput>) {
        if (!(event.nativeEvent as InputEvent).isComposing && event.currentTarget.value.trim()) edit('text');
      },
      onCompositionEnd(event: CompositionEvent<TextInput>) {
        if (event.data?.trim() && event.currentTarget.value.trim()) edit('text');
      },
      takeRequestId() {
        const id = draft.pending;
        draft.pending = undefined;
        return draft.active && draft.epoch === getPrivateCacheEpoch() ? id : undefined;
      },
    };
  }, [draft, studio, workType]);
}

// A gallery, its reference picker and its composer all edit the same asset draft.
export const AssetDraftEdits = createContext<ReturnType<typeof useDraftEdit> | null>(null);
export function useAssetDraftEdit(scope: string, ctx: V2ClientEventContext, enabled: boolean) {
  const shared = useContext(AssetDraftEdits);
  const local = useDraftEdit(scope, ctx, enabled);
  return shared ?? local;
}
