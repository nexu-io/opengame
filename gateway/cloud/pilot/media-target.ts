import type { SuperAgentChat } from '../../../shared/super-agent.ts';
import type { ChatProjectRecord } from '../../../src/contracts/agent-chat-projects.ts';
import { attachedMotionProjectIds } from './attachments.ts';
import type { PilotSession, PilotSessionGame, PilotTurn } from './sessions.ts';

/** Media routing requires one verified writable project. Context hints alone cannot authorize it. */
export function verifiedMediaTarget(
  turn: PilotTurn,
  projects: ChatProjectRecord[],
  game: PilotSessionGame | undefined,
  designs: readonly { projectId: string; shelfProjectId?: string }[],
): ChatProjectRecord | undefined {
  const { chat, turnUserMessageId } = turn;
  const attachments = chat.messages.find(item => item.role === 'user' && item.id === turnUserMessageId)?.attachments;
  const active = chat.artifacts.find(item => item.id === chat.activeArtifactId);
  const visibleStudio = active?.kind === 'design-project' ? 'design' : active?.kind === 'game-project' ? 'game' : undefined;
  const selected = attachments?.findLast(item => item.kind === 'game-project' || item.kind === 'design-project');
  const studio = selected?.kind === 'design-project' ? 'design' : selected ? 'game' : visibleStudio;
  const projectId = selected?.id ?? active?.projectId;
  if (!studio || !projectId || (visibleStudio && visibleStudio !== studio)) return;
  if (active?.kind === 'motion-project' || active?.kind === 'motion-export' || attachedMotionProjectIds(attachments).length) return;
  if (attachments?.some(item => (item.kind === 'game-project' || item.kind === 'design-project')
    && (item.kind !== studio + '-project' || item.id !== projectId))) return;
  const located = studio === 'design'
    ? designs.find(item => item.projectId === projectId)
    : game?.gameId === projectId ? game : undefined;
  if (!located?.shelfProjectId) return;
  return projects.find(item => item.studio === studio && item.projectId === projectId
    && item.access === 'rw' && item.shelfProjectId === located.shelfProjectId);
}

export function activePilotProject(current: PilotSession, chat: SuperAgentChat, turnUserMessageId?: string) {
  const activeId = current.game?.gameId;
  let activeRecord: ChatProjectRecord | undefined;
  const turnAttachments = chat.messages.find(item => item.role === 'user' && item.id === turnUserMessageId)?.attachments;
  const explicitProjectAttachment = turnAttachments?.findLast(
    item => item.kind === 'game-project' || item.kind === 'design-project' || item.kind === 'motion-project',
  );
  if (explicitProjectAttachment) {
    const attachedStudio = explicitProjectAttachment.kind === 'game-project'
      ? 'game'
      : explicitProjectAttachment.kind === 'design-project'
        ? 'design'
        : 'motion';
    activeRecord = current.projects.find(
      item => item.studio === attachedStudio && item.projectId === explicitProjectAttachment.id && item.access === 'rw',
    );
  }
  if (!activeRecord && chat.activeArtifactId) {
    const activeArtifact = chat.artifacts.find(item => item.id === chat.activeArtifactId);
    const activeStudio = activeArtifact?.kind === 'game-project'
      ? 'game'
      : activeArtifact?.kind === 'design-project'
        ? 'design'
        : activeArtifact?.kind === 'motion-project'
          ? 'motion'
          : undefined;
    if (activeStudio && activeArtifact?.projectId) {
      activeRecord = current.projects.find(item => item.studio === activeStudio && item.projectId === activeArtifact.projectId && item.access === 'rw');
    }
  }
  if (!activeRecord && activeId) {
    activeRecord = current.projects.find(item => item.studio === 'game' && item.projectId === activeId)
      ?? { studio: 'game' as const, projectId: activeId, ...(current.game?.shelfProjectId ? { shelfProjectId: current.game.shelfProjectId } : {}), access: 'rw' as const, addedAt: 0 };
  }
  return activeRecord;
}
