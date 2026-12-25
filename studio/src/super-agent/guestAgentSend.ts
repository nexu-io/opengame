import { claimTicket, issueTicket, takeReceipt, type SendOwner } from '../utils/loginResume';

// Keep the verified binding on both chat creation and the legacy first-turn call.
export type LoginSubmission = {
  binding: { owner: SendOwner };
  resumed: true;
  conflict?: boolean;
};

const redirectKey = 'om:sa-login-return.v1';

export function issueAgentReturn() {
  return issueTicket(redirectKey);
}

export async function claimAgentReturn(ticket: string) {
  if (!takeReceipt(ticket)) return false;
  return navigator.locks.request(redirectKey, () => claimTicket(redirectKey, ticket));
}
