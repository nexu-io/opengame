/**
 * Plain-text digest of a conversation, built locally without calling a model. Used when an Agent thread
 * restarts (compaction, new tools, a new cloud session) so the next turn can pick up the earlier context.
 */
import type { SuperAgentChat } from '../shared/super-agent.ts';

/** Short digest of a conversation: earlier summary, the last 16 user/assistant messages and recent artifacts. */
export function conversationDigest(chat: SuperAgentChat): string {
  const lines: string[] = [];
  if (chat.compactedSummary?.trim()) {
    lines.push(`Previous summary:\n${chat.compactedSummary.trim().slice(0, 1200)}`);
  }
  const recent = chat.messages.filter(m => m.role === 'user' || m.role === 'assistant').slice(-16);
  for (const msg of recent) {
    const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
    const cleaned = msg.text.replace(/\s+/g, ' ').trim().slice(0, 260);
    if (cleaned) lines.push(`- ${roleLabel}: ${cleaned}`);
  }
  if (chat.artifacts.length > 0) {
    const artifactSummary = chat.artifacts
      .slice(-12)
      .map(a => (a.projectId ? `${a.title} (${a.kind}, id=${a.projectId})` : `${a.title} (${a.kind})`))
      .join(', ');
    lines.push(`Artifacts: ${artifactSummary}`);
  }
  return lines.join('\n').slice(0, 4000);
}
