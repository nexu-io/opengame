import { useRef, useState, type RefObject } from 'react';
import type { GameCard } from '../../../shared/game-contract';
import { readStorage, writeStorage } from '../gameHostBoundary/storage';
import { useI18n } from '../i18n/I18n';
import { trackV2ElementClicked } from '../motion/trackingV2';
import type { useV2RouteContext } from '../router/V2RouteContext';
import type { MotionGallerySelection, SuperAgentCreationModeId } from './ModeResourceShowcase';
import type { ModeComposerOptions } from './ModeComposerControls';
import type { resolvePickerStudioId } from './chatStudioId';
import { getCachedCloudDisklessMode } from '../utils/cloudRuntime';
import { getPrivateSwrIdentity } from '../motion/swrCache';
import type { useAccountSummary } from '../motion/AccountSettings';
import { hostedPopupApi } from '../utils/hostedPopup';
import { openBalanceGate } from '../motion/monetization/monetizationGateBus';
import { claimAgentReturn, issueAgentReturn } from './guestAgentSend';
import { cancelledLoginReturn, confirmedOwner, logoutRevision, ownsDraft, ownsSend, redirectOwner, type DraftOwner, type SendOwner } from '../utils/loginResume';
import { startAccountLogin } from '../motion/accountLogin';
import { currentReturnToPath, matchesAuthReturnPath } from '../motion/authRecoveryStore';
import { hasEntitlementModalListeners, openEntitlementModal } from '../motion/entitlementModalBus';
import { newTrackingId, send as sendMotionReport } from '../motion/reporting';

// A cloud guest's draft, kept across the sign-in page round trip started from the send button (OPEND-6277 / OPEND-6439 / OPEND-6463).
const GUEST_SEND_DRAFT_KEY = 'om:sa-guest-send-draft';
type GuestSendDraft = {
  sendTicket?: string;
  owner?: DraftOwner;
  revision?: string | null;
  reviewOwner?: boolean;
  text: string;
  example: boolean;
  gameTemplate: GameCard | null;
  projectStarterId?: string;
  motionGallery?: MotionGallerySelection;
  modeId?: SuperAgentCreationModeId | null;
  modeOptions?: ModeComposerOptions;
  appliedMoneyDefaultPortrait?: boolean;
  returnTo?: string;
  savedAt?: number;
};

export const agentTtl = 10 * 60_000;
function storeAgentDraft(draft: GuestSendDraft) {
  try {
    const value = JSON.stringify(draft);
    writeStorage('session', GUEST_SEND_DRAFT_KEY, value);
    return readStorage('session', GUEST_SEND_DRAFT_KEY) === value;
  } catch {
    console.warn('[auth] Could not save the Agent draft for sign-in.');
    return false;
  }
}

export function retireAgentBackup(text: string) {
  try {
    const saved = JSON.parse(readStorage('session', GUEST_SEND_DRAFT_KEY) ?? 'null');
    if (saved?.owner && saved.text === text && ownsDraft(saved.owner)) writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
  } catch {
    console.warn('[auth] Could not remove the saved Agent draft.');
  }
}

type Notify = (message: string) => void;

export function readAgentDraft(
  cloudGuest: boolean,
  liveAccount: ReturnType<typeof useAccountSummary>['account'],
  notifyUnsent: Notify,
  t: ReturnType<typeof useI18n>['t'],
) {
  let saved: GuestSendDraft | null = null;
  let returnOwner: SendOwner | null = null;
  try {
    const raw = readStorage('session', GUEST_SEND_DRAFT_KEY);
    if (raw === null) return;
    saved = JSON.parse(raw) as GuestSendDraft;
    if (!saved || (saved.returnTo && !matchesAuthReturnPath(saved.returnTo))) return;
    if (typeof saved.text !== 'string') return;
    if (saved.sendTicket && !saved.owner && !saved.reviewOwner && cloudGuest && cancelledLoginReturn() &&
        !getPrivateSwrIdentity() && saved.revision === logoutRevision() &&
        saved.savedAt && Date.now() - saved.savedAt < agentTtl) {
      // Cancelling back into the originating guest tab restores only the editor.
      writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
      saved.sendTicket = undefined;
    } else if (saved.sendTicket || saved.owner || saved.reviewOwner) {
      // An interrupted exchange cannot transfer a previous user's text to a later login.
      if (saved.reviewOwner && !saved.owner) {
        writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
        notifyUnsent(t('Your account or workspace changed. Review your draft before sending.'));
        return;
      }
      if (saved.sendTicket) returnOwner = redirectOwner(saved.sendTicket, saved.revision);
      const owner = saved.owner ?? returnOwner;
      if (owner && !cloudGuest && getCachedCloudDisklessMode() && !liveAccount) return;
      if (!owner || cloudGuest || !ownsDraft(owner) || !saved.savedAt || Date.now() - saved.savedAt >= agentTtl ||
          (liveAccount && (liveAccount.userId !== owner.user || liveAccount.activeWorkspace?.id !== owner.workspace))) {
        writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
        return;
      }
      // Replace the send permission with an owner-only backup before editing or awaiting a lock.
      if (saved.sendTicket && !storeAgentDraft({ ...saved, sendTicket: undefined, owner })) {
        writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
        returnOwner = null;
        notifyUnsent(t('Could not save your draft. Keep this page open and try again.'));
      }
    } else {
      writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
    }
  } catch {
    console.warn('[auth] Could not restore the Agent draft.');
    return;
  }
  return { saved, returnOwner };
}

interface GuestLoginOptions {
  getDraft: () => GuestSendDraft;
  pickerStudioId: ReturnType<typeof resolvePickerStudioId>;
  routeCtx: ReturnType<typeof useV2RouteContext>;
  guestDraftIdentity: string;
  resourceIdentity: string;
  uploadState: RefObject<{ resourceIdentity: string }>;
  incompleteUploads: () => boolean;
  hasAttachments: boolean;
  mountedRef: RefObject<boolean>;
  activeRef: RefObject<boolean>;
  sendVersion: RefObject<number>;
  effectiveScopeKey: string;
  isHomeComposer: boolean;
  cloudGuest: boolean;
  notifyUnsent: Notify;
  cloneUrl: string;
}

export function useGuestAgentLogin({
  getDraft, pickerStudioId, routeCtx, guestDraftIdentity, resourceIdentity, uploadState,
  incompleteUploads, hasAttachments, mountedRef, activeRef, sendVersion, effectiveScopeKey,
  isHomeComposer, cloudGuest, notifyUnsent, cloneUrl,
}: GuestLoginOptions) {
  const { t } = useI18n();
  const [startingSignIn, setStartingSignIn] = useState(false);
  const [pendingSend, setPendingSend] = useState<{
    owner: SendOwner; identity: string; returnTo: string; requestId: string; resources: string; savedAt: number;
  } | null>(null);
  const guestSignInIntentRef = useRef<string | null>(null);
  const guestDraftIdentityRef = useRef(guestDraftIdentity);
  guestDraftIdentityRef.current = guestDraftIdentity;
  async function startSignInToSend(pickerEntryId?: string) {
    const snapshot = getDraft();
    const { text, gameTemplate } = snapshot;
    const hookId = pickerEntryId ? 'model_picker_upgrade' : 'studio_generate';
    const entryId = pickerEntryId ?? newTrackingId();
    const studioId = pickerEntryId ? pickerStudioId : snapshot.modeId === 'game' ? 'game' : undefined;
    const mediaDraft = snapshot.modeId === 'image' || snapshot.modeId === 'audio'
      || snapshot.modeId === 'motion' || snapshot.modeId === 'media'
      || (snapshot.modeId === 'design' && snapshot.modeOptions?.designFormat === 'image');
    if (!pickerEntryId) {
      sendMotionReport('ui_click', {
        page_name: 'creative_studio',
        area: studioId ? 'game_composer' : 'asset_create',
        element: 'sign_in',
        hook_id: hookId,
        entry_id: entryId,
        ...(studioId ? { studio_id: studioId } : {}),
      });
      trackV2ElementClicked({
        page: routeCtx.page, ...(routeCtx.scene ? { scene: routeCtx.scene } : {}),
        area: 'composer', element: 'sign_in', hook_id: 'onboarding_signin', entry_id: entryId,
      }, { studio: studioId ?? 'super_agent', workType: studioId === 'game' ? 'game' : 'none' });
    }
    const draft = { ...snapshot, returnTo: currentReturnToPath(), savedAt: Date.now() };
    const hasSavedDraft = Boolean(draft.text.trim() || draft.gameTemplate || draft.projectStarterId || cloneUrl);
    const serializedDraft = JSON.stringify(draft);
    const storageFailed = () => {
      notifyUnsent(t('Could not save your draft. Keep this page open and try again.'));
      return false as const;
    };
    const saveRedirectDraft = () => {
      try {
        if (hasSavedDraft) writeStorage('session', GUEST_SEND_DRAFT_KEY, serializedDraft);
      } catch {
        console.warn('[auth] Continuing sign-in without a saved Agent draft.');
      }
    };
    if (pickerEntryId || mediaDraft || hasEntitlementModalListeners()) {
      guestSignInIntentRef.current = entryId;
      const isCurrentDraft = () => mountedRef.current && activeRef.current
        && guestSignInIntentRef.current === entryId && guestDraftIdentityRef.current === guestDraftIdentity;
      const agentSend = hostedPopupApi && !pickerEntryId && isHomeComposer && !gameTemplate && text.trim();
      const initialOwner = getPrivateSwrIdentity();
      openEntitlementModal({
        mode: 'guest',
        hookId,
        entryId,
        ...(pickerEntryId ? { signInClickTracked: true, preferPopup: true } : mediaDraft ? { preferPopup: true } : {}),
        returnTo: currentReturnToPath(),
        ...(studioId ? { attribution: { studioId } } : {}),
        onAgentLogin: agentSend ? account => {
          if (!isCurrentDraft() || !matchesAuthReturnPath(draft.returnTo)) return false;
          guestSignInIntentRef.current = null;
          if (incompleteUploads() || uploadState.current.resourceIdentity !== resourceIdentity ||
              (typeof account === 'string' && hasAttachments)) {
            notifyUnsent(t('Check your attachments before sending. Your message was not sent.'));
            return false;
          }
          if (typeof account === 'string') {
            try {
              const sendTicket = issueAgentReturn();
              const reviewOwner = account === 'interrupted' || Boolean(initialOwner);
              if (!storeAgentDraft({ ...draft, reviewOwner, sendTicket, revision: logoutRevision() })) return storageFailed();
              return sendTicket;
            } catch { return storageFailed(); }
          }
          const owner = confirmedOwner(account);
          if (!owner || !ownsSend(owner) || (initialOwner && initialOwner !== getPrivateSwrIdentity())) {
            notifyUnsent(t('Your account or workspace changed. Review your draft before sending.'));
            return;
          }
          if (!storeAgentDraft({ ...draft, owner })) return storageFailed();
          if (account.hasBalance === false) {
            openBalanceGate({ reason: 'insufficient_balance', pageName: 'explore' });
            return;
          }
          setPendingSend({ owner, identity: guestDraftIdentity, returnTo: draft.returnTo, requestId: crypto.randomUUID(),
            resources: resourceIdentity, savedAt: draft.savedAt });
        } : undefined,
        onBeforeAuthRedirect: () => {
          if (isCurrentDraft()) saveRedirectDraft();
        },
        onAuthCancel: () => {
          if (guestSignInIntentRef.current === entryId) guestSignInIntentRef.current = null;
          try {
            if (readStorage('session', GUEST_SEND_DRAFT_KEY) === serializedDraft) writeStorage('session', GUEST_SEND_DRAFT_KEY, null);
          } catch {
            console.warn('[auth] Could not clear the cancelled Agent draft.');
          }
        },
      });
      return;
    }
    saveRedirectDraft();
    setStartingSignIn(true);
    try {
      await startAccountLogin({ hookId, entryId, ...(studioId ? { studioId } : {}) });
    } catch {
      const message = t('Could not update account');
      notifyUnsent(message);
    } finally {
      setStartingSignIn(false);
    }
  }

  function resumeAgentReturn(saved: GuestSendDraft, returnOwner: SendOwner | null, picked: boolean) {
    if (saved.reviewOwner) {
      notifyUnsent(t('Your account or workspace changed. Review your draft before sending.'));
    } else if (hostedPopupApi && returnOwner && !cloudGuest && isHomeComposer && saved.sendTicket && saved.returnTo && saved.savedAt &&
        Date.now() - saved.savedAt < agentTtl && !picked && !saved.modeId) {
      const { sendTicket, returnTo, savedAt, text: original } = saved;
      const expected = returnOwner;
      const version = sendVersion.current;
      const scope = effectiveScopeKey;
      const identity = JSON.stringify([scope, original, undefined, undefined, saved.projectStarterId, '']);
      void claimAgentReturn(sendTicket).then(async claimed => {
        if (!claimed || version !== sendVersion.current || !ownsSend(expected) || !mountedRef.current || !activeRef.current || !matchesAuthReturnPath(returnTo)) return;
        const { readHostedAccountSummary } = await import('../motion/AccountSettings');
        const account = await readHostedAccountSummary(true, true);
        const owner = confirmedOwner(account);
        if (!mountedRef.current || !activeRef.current || !matchesAuthReturnPath(returnTo)) return;
        if (version !== sendVersion.current) return;
        if (!owner || !ownsSend(expected) || owner.user !== expected.user || owner.workspace !== expected.workspace) {
          notifyUnsent(t('Your account or workspace changed. Review your draft before sending.'));
        } else if (account.hasBalance === false) {
          openBalanceGate({ reason: 'insufficient_balance', pageName: 'explore' });
        } else {
          setPendingSend({ owner: expected, identity, returnTo, requestId: sendTicket, resources: resourceIdentity, savedAt });
        }
      }).catch(() => notifyUnsent(t('Could not update account')));
    }
  }

  return { startingSignIn, startSignInToSend, pendingSend, setPendingSend, resumeAgentReturn };
}
