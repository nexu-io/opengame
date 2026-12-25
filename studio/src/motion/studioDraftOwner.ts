import { redirectReceipt } from '../utils/loginResume';
import { safeSessionStorage } from '../utils/safeStorage';

export const guestOwnerKey = 'om:studio-guest-owner.v1';

// A receipt identifies the whole tab's guest session. It grants no permission to send.
// Keep the first proven owner even if another login replaces the callback receipt.
export function guestDraftOwner(storage: Storage, generationTicket?: string): string | null {
  const saved = JSON.parse(storage.getItem(guestOwnerKey) ?? 'null');
  if (saved?.scope) return saved.scope;
  const ticket = generationTicket ?? saved?.ticket;
  const receipt = ticket && redirectReceipt(ticket);
  if (!receipt) return null;
  const scope = receipt.user + ':' + receipt.workspace;
  storage.setItem(guestOwnerKey, JSON.stringify({ scope }));
  return scope;
}

// Video has no automatic generation intent. Request just the same tab-local
// ownership receipt when a hosted sign-in must leave the document.
export function prepareVideoDraftRedirect() {
  try {
    const storage = safeSessionStorage();
    if (!storage || guestDraftOwner(storage)) return;
    const ticket = crypto.randomUUID();
    storage.setItem(guestOwnerKey, JSON.stringify({ ticket }));
    return ticket;
  } catch {
    // fail-open: Keep the editor open if ownership cannot be recorded.
    return false;
  }
}
