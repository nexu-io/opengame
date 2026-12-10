/**
 * Shows a Pilot turn's progress in the conversation (OPEND-6092).
 *
 * Pilot streams two kinds of updates: drafts (the reply text and tool list so far, each replacing the previous
 * one) and settled events (finished messages and tool results, each with a cursor). This module turns them
 * into the run events the conversation already understands, so the reply streams into a message and each
 * tool gets the usual tool card. Rendering stays in the conversation's shared event handler.
 */
import type { SettledEvent, StreamUpdate, ToolProgress } from '@powerformer-internal/pilot-sdk';
import type { AgentRunEvent } from '../../../shared/agent-runtimes.ts';
import type { SuperAgentFileOperation } from '../../../shared/super-agent.ts';

export type PilotEventSink = (event: AgentRunEvent) => Promise<void> | void;

/** Upper bound for a tool card's title and summary taken from Pilot text. */
const TOOL_TEXT_MAX = 240;

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > TOOL_TEXT_MAX ? `${trimmed.slice(0, TOOL_TEXT_MAX - 1)}…` : trimmed;
}

/**
 * A tool card's output from Pilot's result text. A JSON object or array is passed as data, the way local runtimes
 * pass a tool's JSON result, so cards derived from the result (artifacts, action and tuning cards) read its
 * fields. Other text is passed as is; an empty result has no output.
 */
function toolOutput(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // Not JSON after all; show the text.
    }
  }
  return text;
}

/** Pilot's v1 timeline exposes error text, not the tool's internal result details. */
function mediaPolicyBlock(event: SettledOf<'tool'>, output: unknown): string | undefined {
  if (event.name !== 'generate_media' || event.outcome === 'ok') return undefined;
  const code = output && typeof output === 'object' && 'code' in output
    ? output.code
    : /^(?:\[media_error:permission_denied\]\s*)?(paid_media_forbidden|paid_media_approval_unavailable)\b/i.exec(event.text.trim())?.[1];
  const normalized = typeof code === 'string' ? code.toLowerCase() : undefined;
  if (normalized === 'paid_media_forbidden') {
    return 'Paid media generation is disabled for this message. No paid media request was sent.';
  }
  if (normalized === 'paid_media_approval_unavailable') {
    return 'Paid media approval is temporarily unavailable. No paid media request was sent. If you accept charges, enable automatic media generation and choose Auto-approve tool runs (Always allow), or try again later.';
  }
  return undefined;
}

const MEDIA_FILE = /^assets\/(?:[^/\0]+\/)*[^/\0]+$/;
const IMAGE_FILE = /\.(?:png|jpe?g|webp|gif|avif)$/i;

/**
 * The file Pilot's `generate_media` wrote into the game, shown as a created file of the turn so the conversation
 * lists it with the turn's other changes; pictures get a preview from the game's files.
 */
function generatedMediaFile(tool: string, ok: boolean, output: unknown, gameId: string | undefined): SuperAgentFileOperation | undefined {
  if (tool !== 'generate_media' || !ok || !output || typeof output !== 'object') return undefined;
  const { path, bytes } = output as { path?: unknown; bytes?: unknown };
  if (typeof path !== 'string' || !MEDIA_FILE.test(path) || path.split('/').some(part => part === '..' || part === '.')) return undefined;
  return {
    action: 'create', path, binary: true,
    ...(typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? { sizeBytes: bytes } : {}),
    ...(gameId && IMAGE_FILE.test(path)
      ? { previewUrl: '/motion-api/games/' + encodeURIComponent(gameId) + '/play/' + path.split('/').map(encodeURIComponent).join('/') }
      : {}),
  };
}

type SettledOf<T extends SettledEvent['type']> = Extract<SettledEvent, { type: T }>;

export type PilotEventTranslator = {
  apply(update: StreamUpdate): Promise<void>;
  /** How many of the turn's replies have settled; the reply being written is numbered with it. */
  replies(): number;
};

/** Where a turn that was already partly shown continues: its settled replies and the text of the reply in progress. */
export type PilotTranslatorResume = { replies: number; draft: string };
/** The game the turn works on, whose files generated pictures are previewed from. */
export type PilotTranslatorContext = { gameId?: string };

/** The conversation message that shows a turn's reply number `index`. */
export function pilotMessageId(turnKey: string, index: number): string {
  return `pilot:${turnKey}:${index}`;
}

/**
 * Creates a translator for one turn. `turnKey` makes message IDs unique per turn; messages within the turn are
 * numbered in order, so the same update applied twice updates the same message. `resume` continues the
 * numbering of a turn whose earlier events are already in the conversation.
 */
export function createPilotEventTranslator(
  sink: PilotEventSink,
  turnKey: string,
  resume?: PilotTranslatorResume,
  context: PilotTranslatorContext = {},
): PilotEventTranslator {
  let messageIndex = resume?.replies ?? 0;
  let messageId = pilotMessageId(turnKey, messageIndex);
  let draftText = resume?.draft ?? '';
  /**
   * Pilot sends a reset draft after reconnecting or discarding an attempt; the next draft is the reply's full
   * text again and replaces what is shown instead of extending it.
   */
  let replaceNext = false;
  const startedTools = new Set<string>();
  const finishedTools = new Set<string>();
  /** Each call's arguments from the model's reply, kept until its result arrives. */
  const callArgs = new Map<string, Record<string, unknown>>();
  const usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };

  const nextMessage = () => {
    messageIndex += 1;
    messageId = pilotMessageId(turnKey, messageIndex);
    draftText = '';
    replaceNext = false;
  };

  const startTool = async (callId: string, name: string, title?: string, args?: Record<string, unknown>) => {
    if (!callId || startedTools.has(callId)) return;
    startedTools.add(callId);
    await sink({
      type: 'tool.started',
      callId,
      tool: name,
      ...(title ? { title } : {}),
      ...(args ? { args } : {}),
    });
  };

  const applyDraft = async (text: string, tools: ToolProgress[], reset: boolean) => {
    // Nothing shown yet: the reset changes nothing and the reply streams as usual.
    if (reset && draftText) replaceNext = true;
    if (text && (replaceNext || text !== draftText)) {
      // Drafts replace the previous text. Usually the new text extends it, which streams as a delta.
      if (!replaceNext && text.startsWith(draftText)) {
        await sink({ type: 'message.delta', messageId, delta: text.slice(draftText.length) });
      } else {
        await sink({ type: 'message.complete', messageId, text });
      }
      draftText = text;
      replaceNext = false;
    }
    for (const tool of tools) {
      await startTool(tool.callId, tool.name, tool.text ? clip(tool.text) : undefined);
    }
  };

  const applyAssistant = async (event: SettledOf<'assistant'>) => {
    const text = event.text || draftText;
    if (text.trim()) await sink({ type: 'message.complete', messageId, text });
    nextMessage();
    for (const call of event.calls) {
      callArgs.set(call.id, call.arguments);
      await startTool(call.id, call.name, undefined, call.arguments);
    }
    usage.inputTokens += event.usage.input;
    usage.outputTokens += event.usage.output;
    usage.totalTokens += event.usage.total;
    await sink({ type: 'usage.update', usage: { ...usage } });
  };

  const applyTool = async (event: SettledOf<'tool'>) => {
    if (finishedTools.has(event.callId)) return;
    await startTool(event.callId, event.name);
    finishedTools.add(event.callId);
    const args = callArgs.get(event.callId);
    callArgs.delete(event.callId);
    // Pilot's result text is the tool's full output; the conversation shows it as the card's Output and reads
    // it the same way as a local runtime's result.
    const output = toolOutput(event.text);
    const blocked = mediaPolicyBlock(event, output);
    const fileOp = generatedMediaFile(event.name, event.outcome === 'ok', output, context.gameId);
    await sink({
      type: 'tool.finished',
      callId: event.callId,
      tool: event.name,
      ...(args ? { args } : {}),
      ...(fileOp ? { fileOp } : {}),
      ok: event.outcome === 'ok',
      ...(output !== undefined ? { output } : {}),
      ...(blocked
        ? { policyBlocked: true, summary: blocked }
        : event.text.trim() ? { summary: clip(event.text) } : {}),
    });
  };

  return {
    replies: () => messageIndex,
    async apply(update) {
      if (update.kind === 'draft') return applyDraft(update.text, update.tools, update.reset);
      const event = update.event;
      if (event.type === 'assistant') return applyAssistant(event);
      if (event.type === 'tool') return applyTool(event);
      if (event.type === 'turn.start') return void (await sink({ type: 'status.update', phase: 'thinking' }));
      // User echoes, discarded attempts, context and compaction records, turn ends and unknown types do not
      // change what the conversation shows.
    },
  };
}
