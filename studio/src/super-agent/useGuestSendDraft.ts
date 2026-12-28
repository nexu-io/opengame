import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { CARRY_GUEST_SEND_DRAFT_KEY } from '../../../shared/draft-carry';
import type { GameCard } from '../../../shared/game-contract';
import type { SuperAgentResourceAttachment } from '../../../shared/super-agent';
import { sanitizeV2EntityId, sanitizeV2Uuid } from '../../../tracking/v2/contract.ts';
import type { V2Page, V2PageScene, V2Studio } from '../../../tracking/v2/enums.ts';
import { readStorage, writeStorage } from '../gameHostBoundary/storage';
import { currentReturnToPath, matchesAuthReturnPath } from '../motion/authRecoveryStore';
import { trackV2ElementViewed } from '../motion/trackingV2';
import type { ModeComposerOptions } from './ModeComposerControls';
import type { MotionGallerySelection, SuperAgentCreationModeId } from './ModeResourceShowcase';

// A cloud guest's draft, kept across refreshes while the login modal is open and across the sign-in
// round trip started from the send button (OPEND-6277 / OPEND-6439 / OPEND-6463 / OPEND-9112).
const GUEST_SEND_DRAFT_KEY = CARRY_GUEST_SEND_DRAFT_KEY;
const GUEST_SEND_DRAFT_TTL_MS = 30 * 60_000;
// Process-wide set of guest send idempotency keys that have already auto-submitted once.
const consumedGuestAutoSendIds = new Set<string>();

export type GuestSendDraft = {
  text: string;
  example: boolean;
  gameTemplate: GameCard | null;
  templateAttachment?: SuperAgentResourceAttachment;
  instantHandoffRestore?: boolean;
  hiddenInstructions?: string;
  supportsChoiceCard?: boolean;
  projectStarterId?: string;
  motionGallery?: MotionGallerySelection;
  modeId?: SuperAgentCreationModeId | null;
  modeOptions?: ModeComposerOptions;
  appliedMoneyDefaultPortrait?: boolean;
  returnTo?: string;
  savedAt?: number;
  autoSend?: boolean;
  idempotencyKey?: string;
};

export interface GuestSendDraftBuildInput {
  text: string;
  example?: boolean;
  exampleText?: string;
  gameTemplate: GameCard | null;
  templateAttachment?: SuperAgentResourceAttachment;
  instantHandoffRestore?: boolean;
  hiddenInstructions?: string;
  supportsChoiceCard?: boolean;
  projectStarterId?: string;
  motionGallery?: MotionGallerySelection | null;
  modeId: SuperAgentCreationModeId | null;
  modeOptions: ModeComposerOptions;
  appliedMoneyDefaultPortrait: boolean;
  cloneUrl: string;
  autoSend?: boolean;
  idempotencyKey?: string;
}

export function buildGuestSendDraftSnapshot(input: GuestSendDraftBuildInput) {
  const draft: GuestSendDraft = {
    text: input.text,
    example: input.example ?? (Boolean(input.text.trim()) && input.exampleText === input.text),
    gameTemplate: input.gameTemplate,
    ...(input.templateAttachment ? { templateAttachment: input.templateAttachment } : {}),
    ...(input.instantHandoffRestore ? { instantHandoffRestore: true } : {}),
    ...(input.hiddenInstructions ? { hiddenInstructions: input.hiddenInstructions } : {}),
    ...(input.supportsChoiceCard ? { supportsChoiceCard: true } : {}),
    projectStarterId: input.projectStarterId,
    motionGallery: input.motionGallery ?? undefined,
    modeId: input.modeId,
    ...(input.modeId || input.gameTemplate || input.instantHandoffRestore ? { modeOptions: input.modeOptions } : {}),
    ...(input.appliedMoneyDefaultPortrait ? { appliedMoneyDefaultPortrait: true } : {}),
    returnTo: currentReturnToPath(),
    savedAt: Date.now(),
    ...(input.autoSend ? { autoSend: true } : {}),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
  };
  const hasSavedDraft = Boolean(
    draft.text.trim() || draft.gameTemplate || draft.templateAttachment || draft.projectStarterId || input.cloneUrl,
  );
  return { draft, hasSavedDraft, serializedDraft: JSON.stringify(draft) };
}

export function saveGuestSendDraft(hasSavedDraft: boolean, serializedDraft: string): void {
  if (!hasSavedDraft) return;
  try {
    writeStorage('session', GUEST_SEND_DRAFT_KEY, serializedDraft);
  } catch {
    // fail-open: storage unavailable; continue sign-in without keeping the draft.
  }
}

export function clearMatchingGuestSendDraft(serializedDraft: string): void {
  try {
    if (readStorage('session', GUEST_SEND_DRAFT_KEY) === serializedDraft) {
      writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
    }
  } catch {
    // fail-open: best-effort sessionStorage cleanup when unavailable.
  }
}

export function consumeGuestSendDraft(): GuestSendDraft | null {
  try {
    const raw = readStorage('session', GUEST_SEND_DRAFT_KEY);
    if (raw === null) return null;
    const saved = JSON.parse(raw) as GuestSendDraft | null;
    if (!saved || (saved.returnTo && !matchesAuthReturnPath(saved.returnTo))) return null;
    writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
    return typeof saved.text === 'string' ? saved : null;
  } catch (error) {
    console.warn('[useGuestSendDraft] Could not restore the session draft', error instanceof Error ? error.name : 'UnknownError');
    return null;
  }
}

function resolveRestoredGuestAutoSendId(saved: GuestSendDraft, cloudGuest: boolean): string | null {
  if (cloudGuest || saved.autoSend !== true) return null;
  const authCancelled = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('auth_cancelled') === '1';
  const isFresh = typeof saved.savedAt === 'number' && Date.now() - saved.savedAt <= GUEST_SEND_DRAFT_TTL_MS;
  if (!isFresh || authCancelled) return null;
  return saved.idempotencyKey ?? `sa-auto:${saved.savedAt}:${saved.returnTo ?? ''}:${saved.text}`;
}

export function useGuestSendDraftLifecycle(params: {
  active: boolean;
  cloudGuest: boolean;
  awaitingCloudIdentity: boolean;
  hasMessages: boolean;
  canSubmit: boolean;
  submittingRef: MutableRefObject<boolean>;
  activeModeId: SuperAgentCreationModeId | null | undefined;
  gameTemplateId: string | undefined;
  routeCtx: { page: V2Page; scene?: V2PageScene; studio: V2Studio; suppressed: boolean };
  getPageHideSnapshot: () => { hasSavedDraft: boolean; serializedDraft: string };
  onAutoSubmit: () => void | Promise<unknown>;
}) {
  const {
    active,
    cloudGuest,
    awaitingCloudIdentity,
    hasMessages,
    canSubmit,
    submittingRef,
    activeModeId,
    gameTemplateId,
    routeCtx,
    getPageHideSnapshot,
    onAutoSubmit,
  } = params;
  const [pendingAutoSendKey, setPendingAutoSendKey] = useState<string | null>(null);
  const getPageHideSnapshotRef = useRef(getPageHideSnapshot);
  getPageHideSnapshotRef.current = getPageHideSnapshot;
  const onAutoSubmitRef = useRef(onAutoSubmit);
  onAutoSubmitRef.current = onAutoSubmit;

  const armPendingAutoSend = useCallback((key: string) => {
    if (!key || consumedGuestAutoSendIds.has(key)) return;
    setPendingAutoSendKey(current => (current === key ? current : key));
  }, []);

  const clearPendingAutoSend = useCallback((key: string) => {
    setPendingAutoSendKey(current => (current === key ? null : current));
  }, []);

  // Persist unsent guest drafts on pagehide/reload (autoSend: false) so refreshing before Send or
  // clicking Header Sign In never loses typed input (OPEND-9112).
  useEffect(() => {
    if (!active || !cloudGuest || typeof window === 'undefined') return;
    const onPageHide = () => {
      try {
        const existingRaw = readStorage('session', GUEST_SEND_DRAFT_KEY);
        if (existingRaw) {
          const existing = JSON.parse(existingRaw) as Partial<GuestSendDraft> | null;
          if (existing?.autoSend === true) return;
        }
        const { hasSavedDraft, serializedDraft } = getPageHideSnapshotRef.current();
        if (hasSavedDraft) writeStorage('session', GUEST_SEND_DRAFT_KEY, serializedDraft);
      } catch {
        // fail-open: storage unavailable during pagehide.
      }
    };
    window.addEventListener('pagehide', onPageHide);
    return () => window.removeEventListener('pagehide', onPageHide);
  }, [active, cloudGuest]);

  // One-shot idempotent auto-send after a guest signs in from an explicit Send click.
  useEffect(() => {
    if (!pendingAutoSendKey) return;
    if (hasMessages || consumedGuestAutoSendIds.has(pendingAutoSendKey)) {
      setPendingAutoSendKey(null);
      return;
    }
    if (!active || cloudGuest || awaitingCloudIdentity || !canSubmit || submittingRef.current) return;
    const claimedKey = pendingAutoSendKey;
    consumedGuestAutoSendIds.add(claimedKey);
    setPendingAutoSendKey(null);
    if (!routeCtx.suppressed) {
      const autoWorkId = gameTemplateId ? sanitizeV2EntityId(gameTemplateId) : undefined;
      const autoEntryId = sanitizeV2Uuid(claimedKey);
      trackV2ElementViewed({
        page: routeCtx.page,
        ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'onboarding',
        element: 'handoff',
        hook_id: 'onboarding_signin',
        ...(autoEntryId ? { entry_id: autoEntryId } : {}),
        ...(autoWorkId ? { work_id: autoWorkId } : {}),
      }, { viewKey: `guest_autosend:${claimedKey}`, studio: activeModeId === 'game' ? 'game' : routeCtx.studio });
    }
    void onAutoSubmitRef.current();
  }, [
    pendingAutoSendKey,
    active,
    cloudGuest,
    awaitingCloudIdentity,
    hasMessages,
    canSubmit,
    submittingRef,
    activeModeId,
    gameTemplateId,
    routeCtx.page,
    routeCtx.scene,
    routeCtx.studio,
    routeCtx.suppressed,
  ]);

  function onGuestDraftRestored(saved: GuestSendDraft) {
    const autoSendId = resolveRestoredGuestAutoSendId(saved, cloudGuest);
    if (autoSendId) armPendingAutoSend(autoSendId);
    if (routeCtx.suppressed) return;
    const picked = saved.gameTemplate && !saved.gameTemplate.multiplayer ? saved.gameTemplate : null;
    const restoredWorkId = picked ? sanitizeV2EntityId(picked.id) : undefined;
    const restoredEntryId = sanitizeV2Uuid(saved.idempotencyKey);
    trackV2ElementViewed({
      page: routeCtx.page,
      ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
      area: 'onboarding',
      element: 'handoff',
      hook_id: 'onboarding_signin',
      ...(restoredEntryId ? { entry_id: restoredEntryId } : {}),
      ...(restoredWorkId ? { work_id: restoredWorkId } : {}),
    }, { viewKey: `guest_draft_resumed:${restoredEntryId ?? restoredWorkId ?? saved.modeId ?? 'default'}`, studio: picked ? 'game' : routeCtx.studio });
  }

  return { armPendingAutoSend, clearPendingAutoSend, onGuestDraftRestored };
}
