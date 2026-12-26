import { useMemo, useRef } from 'react';
import type { WorkflowAppBootstrapInfo } from '../../../shared/workflow-apps';
import type { CloudAccountSummary } from '../motion/AccountSettings';
import type { DraftScriptItem } from './dramaAdHelpers';
import type { WorkflowAppSessionOwner } from './workflowAppsClient';

interface SessionOwnerOptions {
  bootstrap: WorkflowAppBootstrapInfo | null;
  account: CloudAccountSummary | null;
  drafts: readonly DraftScriptItem[];
  adaptationNote: string;
  stageOpen: boolean;
  queueOpen: boolean;
  schemaFormDirty: boolean;
}

export function useWorkflowAppSessionOwners({
  bootstrap, account, drafts, adaptationNote, stageOpen, queueOpen, schemaFormDirty,
}: SessionOwnerOptions) {
  const dramaDraftOwnerRef = useRef<WorkflowAppSessionOwner | null>(null);
  const schemaFormOwnerRef = useRef<WorkflowAppSessionOwner | null>(null);
  const stageSessionOwnerRef = useRef<WorkflowAppSessionOwner | null>(null);
  const queueSessionOwnerRef = useRef<WorkflowAppSessionOwner | null>(null);

  const liveSessionOwner = useMemo<WorkflowAppSessionOwner | undefined>(() => {
    if (bootstrap?.userId && bootstrap?.workspaceId) {
      return { userId: bootstrap.userId, workspaceId: bootstrap.workspaceId };
    }
    if (account?.state === 'signed-in' && account.userId && account.activeWorkspace?.id) {
      return { userId: account.userId, workspaceId: account.activeWorkspace.id };
    }
    return undefined;
  }, [bootstrap?.userId, bootstrap?.workspaceId, account]);

  // Bind expected session owner to the identity that authored active drafts or opened the current
  // stage/queue drawer so cross-tab account/workspace refreshes never silently rebind old drafts
  // to the new account.
  const hasAuthoredDramaDraft = useMemo(
    () =>
      drafts.some((draft) => draft.title.trim().length > 0 || draft.script.trim().length > 0) ||
      adaptationNote.trim().length > 0,
    [drafts, adaptationNote],
  );
  if (!hasAuthoredDramaDraft) {
    dramaDraftOwnerRef.current = liveSessionOwner ?? null;
  } else if (!dramaDraftOwnerRef.current && liveSessionOwner) {
    dramaDraftOwnerRef.current = liveSessionOwner;
  }

  if (!schemaFormDirty) {
    schemaFormOwnerRef.current = liveSessionOwner ?? null;
  } else if (!schemaFormOwnerRef.current && liveSessionOwner) {
    schemaFormOwnerRef.current = liveSessionOwner;
  }

  if (!stageOpen) {
    stageSessionOwnerRef.current = null;
  } else if (!stageSessionOwnerRef.current && liveSessionOwner) {
    stageSessionOwnerRef.current = liveSessionOwner;
  }

  if (!queueOpen) {
    queueSessionOwnerRef.current = null;
  } else if (!queueSessionOwnerRef.current && liveSessionOwner) {
    queueSessionOwnerRef.current = liveSessionOwner;
  }

  return {
    schemaFormOwnerRef,
    dramaDraftSessionOwner: dramaDraftOwnerRef.current ?? liveSessionOwner,
    schemaFormSessionOwner: schemaFormOwnerRef.current ?? liveSessionOwner,
    runActionSessionOwner: stageSessionOwnerRef.current ?? queueSessionOwnerRef.current ?? liveSessionOwner,
    queueActionSessionOwner: queueSessionOwnerRef.current ?? liveSessionOwner,
  };
}
