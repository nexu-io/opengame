// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { readStorage, writeStorage } from '../gameHostBoundary/storage';
import { HAD_AUTH_SESSION_KEY, readAuthPendingDraft } from './authRecoveryStore';
import { CARRY_GUEST_SEND_DRAFT_KEY, CARRY_PENDING_DRAFT_KEY, CARRY_HOME_DRAFT_KEY as home, CARRY_CONVERSATION_DRAFT_PREFIX, CARRY_PRIVATE_SCOPE_KEY, STUDIO_DRAFT_OWNER_KEY, STUDIO_LOGOUT_REVISION } from '../../../shared/draft-carry';
import { safeLocalStorage, safeSessionStorage } from '../utils/safeStorage';
import { I18nProvider } from '../i18n/I18n';
import { HomeComposer } from './ProjectConversation';
import { setPrivateSwrIdentity } from './swrCache';
import { bindStudioStorage } from './studioDraftSession';
import { legacyComposerMigration } from './legacyComposerDrafts';

vi.mock('./WorkspaceFrame', () => ({ useWorkspaceChrome: () => ({ workspace: {} }) }));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const storage = safeLocalStorage()!;
const session = safeSessionStorage()!;
const scope = 'alice:workspace';
const conversation = CARRY_CONVERSATION_DRAFT_PREFIX + 'project';
const scoped = (key: string) => key + ':alice%3Aworkspace';

function seed() {
  storage.setItem(CARRY_PRIVATE_SCOPE_KEY, scope);
  storage.setItem(home, 'unsent home');
  storage.setItem(conversation, 'unsent message');
  session.setItem(STUDIO_DRAFT_OWNER_KEY, JSON.stringify([scope, scope, null]));
}

afterEach(() => {
  storage.clear();
  session.clear();
  vi.restoreAllMocks();
});

it('restores both composers on verification of the persisted owner after a cold reload', async () => {
  seed();
  const host = document.createElement('div');
  const root = createRoot(host);
  try {
    await act(async () => root.render(<I18nProvider initialLocale="en"><HomeComposer onClear={vi.fn()} /></I18nProvider>));
    expect(host.querySelector('textarea')!.value).toBe('');
    act(() => { setPrivateSwrIdentity({ userId: 'alice', workspaceId: 'workspace' }); });
    expect(host.querySelector('textarea')!.value).toBe('unsent home');
    expect(storage.getItem(scoped(home))).toBe('unsent home');
    expect(storage.getItem(scoped(conversation))).toBe('unsent message');
    expect(storage.getItem(home)).toBeNull();
    expect(storage.getItem(conversation)).toBeNull();
  } finally {
    act(() => root.unmount());
    setPrivateSwrIdentity(null);
  }
});

it('rejects even a single legacy entry without proof of the tab owner', () => {
  seed();
  session.clear();
  expect(legacyComposerMigration(storage, scope)).toBeNull();
  storage.removeItem(home);
  expect(legacyComposerMigration(storage, scope)).toBeNull();
  expect(storage.getItem(scoped(conversation))).toBeNull();
  expect(storage.getItem(conversation)).toBe('unsent message');
});

it.each(['account', 'revision', 'tab', 'missing scope'])('rejects conflicting evidence on %s change', reason => {
  seed();
  const migrate = legacyComposerMigration(storage, scope)!;
  if (reason === 'account') storage.setItem(CARRY_PRIVATE_SCOPE_KEY, 'bob:workspace');
  if (reason === 'revision') storage.setItem(STUDIO_LOGOUT_REVISION, 'later');
  if (reason === 'tab') session.setItem(STUDIO_DRAFT_OWNER_KEY, 'another owner');
  if (reason === 'missing scope') storage.removeItem(CARRY_PRIVATE_SCOPE_KEY);
  expect(migrate()).toBe(false);
  expect(storage.getItem(scoped(home))).toBeNull();
  expect(storage.getItem(scoped(conversation))).toBeNull();
});

it('preserves newer scoped drafts and edits made while verification was pending', () => {
  seed();
  const migrate = legacyComposerMigration(storage, scope)!;
  storage.setItem(scoped(home), 'newer');
  storage.setItem(conversation, 'changed');
  expect(migrate()).toBe(false);
  expect(storage.getItem(scoped(home))).toBe('newer');
  expect(storage.getItem(conversation)).toBe('changed');
});

it('retains the original on a failed write', () => {
  seed();
  const migrate = legacyComposerMigration(storage, scope)!;
  vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  expect(migrate()).toBe(false);
  expect(storage.getItem(home)).toBe('unsent home');
});

it('never assigns a lone legacy draft against an existing owner marker', () => {
  seed();
  storage.removeItem(conversation);
  session.setItem(STUDIO_DRAFT_OWNER_KEY, JSON.stringify(['bob:workspace', 'bob:workspace', null]));
  expect(legacyComposerMigration(storage, scope)).toBeNull();
  expect(storage.getItem(home)).toBe('unsent home');
  expect(storage.getItem(scoped(home))).toBeNull();
});

it('does not turn an unknown owner into legacy evidence after binding and reloading', () => {
  seed();
  session.clear();
  bindStudioStorage(session, storage, scope);
  expect(legacyComposerMigration(storage, scope)).toBeNull();
  expect(storage.getItem(scoped(home))).toBeNull();
});

it('replays migration without overwriting later edits or resurrecting deleted drafts', () => {
  seed();
  const migrate = legacyComposerMigration(storage, scope)!;
  expect(migrate()).toBe(true);
  storage.setItem(scoped(home), 'edited');
  storage.removeItem(scoped(conversation));
  expect(migrate()).toBe(false);
  expect(legacyComposerMigration(storage, scope)).toBeNull();
  expect(storage.getItem(scoped(home))).toBe('edited');
  expect(storage.getItem(scoped(conversation))).toBeNull();
});

it.each(['owner', 'revision', 'previous session', 'unknown account'])('drops guest-send and legacy Home data on cold %s mismatch', reason => {
  const signedIn = reason === 'owner' || reason === 'unknown account';
  if (signedIn) setPrivateSwrIdentity({ userId: 'bob', workspaceId: 'workspace' });
  try {
    session.clear();
    session.setItem(CARRY_GUEST_SEND_DRAFT_KEY, JSON.stringify({ text: 'private send', returnTo: '/explore' }));
    session.setItem(CARRY_PENDING_DRAFT_KEY, JSON.stringify({
      action: 'create_game', instruction: 'private prompt', returnTo: '/explore',
      autoResume: true, idempotencyKey: 'old', savedAt: Date.now(),
    }));
    if (reason === 'owner') session.setItem(STUDIO_DRAFT_OWNER_KEY, JSON.stringify([scope, scope, null]));
    if (reason === 'revision') {
      session.setItem(STUDIO_DRAFT_OWNER_KEY, JSON.stringify([null, null, null, 'scoped']));
      storage.setItem(STUDIO_LOGOUT_REVISION, 'new');
    }
    if (reason === 'previous session') session.setItem(HAD_AUTH_SESSION_KEY, '1');
    expect(readStorage('session', CARRY_GUEST_SEND_DRAFT_KEY)).toBeNull();
    expect(readAuthPendingDraft()).toBeNull();
    expect(session.getItem(CARRY_GUEST_SEND_DRAFT_KEY)).toBeNull();
    expect(session.getItem(CARRY_PENDING_DRAFT_KEY)).toBeNull();
  } finally {
    setPrivateSwrIdentity(null);
  }
});

it('binds a new guest-send before redirect and carries it through only the first sign-in', () => {
  const draft = JSON.stringify({ text: 'guest send', returnTo: '/explore' });
  writeStorage('session', CARRY_GUEST_SEND_DRAFT_KEY, draft);
  expect(session.getItem(STUDIO_DRAFT_OWNER_KEY)).toBe(JSON.stringify([null, null, null, 'scoped']));
  try {
    setPrivateSwrIdentity({ userId: 'alice', workspaceId: 'workspace' });
    expect(readStorage('session', CARRY_GUEST_SEND_DRAFT_KEY)).toBe(draft);
    setPrivateSwrIdentity({ userId: 'bob', workspaceId: 'workspace' });
    expect(readStorage('session', CARRY_GUEST_SEND_DRAFT_KEY)).toBeNull();
  } finally {
    setPrivateSwrIdentity(null);
  }
});

it('does not claim a private pending action on an unbound guest tab', () => {
  session.setItem(CARRY_PENDING_DRAFT_KEY, JSON.stringify({
    action: 'create_game', instruction: 'private prompt', returnTo: '/explore', projectId: 'old-project',
    autoResume: true, idempotencyKey: 'old', savedAt: Date.now(),
  }));
  expect(readAuthPendingDraft()).toBeNull();
  expect(session.getItem(CARRY_PENDING_DRAFT_KEY)).toBeNull();
});
