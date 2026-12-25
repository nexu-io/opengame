// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { assetRequest } from '../motion/assetClient';
import { setPrivateSwrIdentity } from '../motion/swrCache';
import { createSuperAgentChat } from './superAgentClient';
import type { LoginSubmission } from './guestAgentSend';
import { confirmedOwner } from '../utils/loginResume';

vi.mock('../utils/hostedPopup', async original => ({
  ...await original<typeof import('../utils/hostedPopup')>(), hostedPopupApi: 'https://accounts.example.test',
}));

const headers = {
  'x-studio-draft-state': 'owned',
  'x-studio-draft-user-id': 'first',
  'x-studio-draft-workspace-id': 'workspace',
};
const turn = { requestId: 'one-click', text: 'A mountain' };
const send = vi.fn<typeof fetch>();
let submission: LoginSubmission;

beforeEach(() => {
  vi.stubGlobal('fetch', send);
  setPrivateSwrIdentity({ userId: 'first', workspaceId: 'workspace' });
  const owner = confirmedOwner({
    state: 'signed-in', userId: 'first',
    activeWorkspace: { id: 'workspace', name: 'Team', slug: 'team', role: 'owner' },
  });
  expect(owner).toBeTruthy();
  submission = { binding: { owner: owner! }, resumed: true };
});

afterEach(() => {
  setPrivateSwrIdentity(null);
  vi.unstubAllGlobals();
  send.mockReset();
});

it.each(['image', 'audio'])('asserts both owners on %s requests and stops on conflict', async modality => {
  send.mockResolvedValueOnce(Response.json({ code: 'DRAFT_WORKSPACE_MISMATCH' }, { status: 409 }));
  const request = () => assetRequest({ action: 'generate', modality, requestId: turn.requestId }, submission.binding.owner);
  await expect(request()).rejects.toMatchObject({ status: 409 });
  expect(send.mock.calls[0][1]?.headers).toMatchObject(headers);
  setPrivateSwrIdentity({ userId: 'first', workspaceId: 'other' });
  await expect(request()).rejects.toMatchObject({ code: 'DRAFT_OWNER_MISMATCH' });
  expect(send).toHaveBeenCalledOnce();
});

it('carries the same binding through the compatibility turn and never retries a rejected owner', async () => {
  send.mockResolvedValueOnce(Response.json({ conversation: { id: 'chat' } }));
  const current = { user: 'other', workspace: 'workspace' };
  send.mockResolvedValueOnce(Response.json({ code: 'DRAFT_OWNER_MISMATCH', current }, { status: 409 }));
  await expect(createSuperAgentChat({ turn }, submission)).rejects.toMatchObject({ status: 409, current });
  expect(submission.conflict).toBe(true);
  expect(send).toHaveBeenCalledTimes(2);
  for (const [, options] of send.mock.calls) expect(options?.headers).toMatchObject(headers);
});

it('checks the binding again before issuing a compatibility turn', async () => {
  send.mockImplementationOnce(async () => {
    setPrivateSwrIdentity({ userId: 'other', workspaceId: 'workspace' });
    return Response.json({ conversation: { id: 'chat' } });
  });
  await expect(createSuperAgentChat({ turn }, submission)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});
