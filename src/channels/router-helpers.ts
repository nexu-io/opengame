import { LEGACY_API_PREFIX } from '../../shared/api-paths.ts';
import { assetMediaUrl } from '../../shared/asset-library.ts';
import type { ChannelSessionRecord, ChannelSimulateResult } from '../../shared/channels.ts';
import { DEFAULT_PERSONAL_AGENT_NAME } from '../../shared/personal-agent.ts';
import type { SafeDownloadOptions } from './attachment-downloader.ts';
import {
  buildOpenDesignCtaLinks,
  buildOpenDesignMinimalPortals,
  buildOpenDesignStudioPortals,
  humanizeChannelLinkLabel,
  isGreetingOrCapabilityPrompt,
  OPENDESIGN_BRAND,
} from './brand.ts';
import {
  CHANNEL_HIDDEN_INSTRUCTIONS,
  CHANNEL_STATIC_COPY,
  channelMessages,
  formatChannelTemplate,
} from './i18n.ts';
import { isChinesePrompt } from './interaction.ts';
import type { PersonalAgentChannelPort } from './personal-agent-port.ts';
import type {
  ChannelAdapter,
  ChannelArtifactSummary,
  ChannelCollaborationPort,
  ChannelCoordinatorPort,
  ChannelDeployPort,
  ChannelDeployTargetKind,
  ChannelLogger,
  ChannelOwner,
  ChannelStorePort,
  ChannelSuperAgentRunner,
  ChannelSuperAgentTurnResult,
  DecryptedChannel,
  InboundChannelEvent,
  OutboundChannelMessage,
  OutboundLinkItem,
  OutboundMediaItem,
} from './types.ts';

const MAX_MEDIA_BYTES = 15 * 1024 * 1024;
const MAX_MEDIA_COUNT = 3;

export type ChannelActorAction = 'read' | 'write' | 'invite' | 'deploy_read' | 'deploy_write';

export type ChannelRouterDeps = {
  store: ChannelStorePort;
  coordinator: ChannelCoordinatorPort;
  runner: ChannelSuperAgentRunner;
  deploy?: ChannelDeployPort;
  collaboration?: ChannelCollaborationPort;
  personalAgent?: PersonalAgentChannelPort;
  authorizeActor?: (
    owner: ChannelOwner,
    event: InboundChannelEvent,
    action: ChannelActorAction,
  ) => Promise<{ allowed: boolean; role?: string; reason?: string }>;
  dnsLookup?: SafeDownloadOptions['dnsLookup'];
  publicOrigin: string;
  previewOrigin?: string;
  logger?: ChannelLogger;
  fetchImpl?: typeof fetch;
};

export type ParsedCommand = {
  command: string;
  args: string;
};

export function parseSlashCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const match = /^\/([a-zA-Z][a-zA-Z0-9_-]{0,31})(?:@[a-zA-Z0-9_]+)?(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  return {
    command: match[1]!.toLowerCase(),
    args: (match[2] ?? '').trim(),
  };
}

export type UnpairedDmClaimCandidate =
  | { kind: 'explicit'; parsed: ParsedCommand }
  | { kind: 'bare_code'; code: string };

/**
 * Parses non-slash pairing/invite claims sent by an unpaired user in DM
 * (avoids Slack's `/` slash-command client interception).
 * Strictly intended for unpaired DM senders so normal paired chats are unaffected.
 */
export function parseUnpairedDmClaimCommand(text: string): UnpairedDmClaimCandidate | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith('/')) return null;
  const explicitMatch = /^(claim|join)\s+([A-Za-z0-9_-]{4,32})$/i.exec(trimmed);
  if (explicitMatch) {
    return {
      kind: 'explicit',
      parsed: {
        command: explicitMatch[1]!.toLowerCase(),
        args: explicitMatch[2]!.trim().toUpperCase(),
      },
    };
  }
  if (/^[A-Za-z0-9]{8}$/.test(trimmed)) {
    return { kind: 'bare_code', code: trimmed.toUpperCase() };
  }
  return null;
}

export function ownerOf(channel: DecryptedChannel): ChannelOwner {
  return { workspaceId: channel.workspaceId, ownerId: channel.ownerId };
}

export function sanitizeSessionContextMeta(meta?: Record<string, unknown>): Record<string, unknown> | null {
  if (!meta) return null;
  const clean: Record<string, unknown> = {};
  let hasContextToken = false;
  for (const [k, v] of Object.entries(meta)) {
    if (k === 'contextToken' && typeof v === 'string' && v.length > 0) {
      hasContextToken = true;
      continue;
    }
    if (/token|secret|password|key|contextAccountScope|contextPeerId/i.test(k)) continue;
    clean[k] = v;
  }
  if (hasContextToken) {
    clean.hasContextToken = true;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

export function absoluteUrl(raw: string | undefined, publicOrigin: string, previewOrigin?: string): string | undefined {
  if (!raw) return undefined;
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^[/\\]{2}/.test(raw)) return undefined;
  const base = raw.startsWith('/design-preview/') || raw.startsWith('/share/')
    ? (previewOrigin || publicOrigin)
    : publicOrigin;
  try {
    return new URL(raw, base).toString();
  } catch {
    // fail-open: invalid relative URL degrades to undefined
    return undefined;
  }
}

export function resolveProjectTargetFromArtifacts(
  artifacts: readonly ChannelArtifactSummary[],
  requestedKind?: ChannelDeployTargetKind,
  requestedProjectId?: string,
): { targetKind: ChannelDeployTargetKind; projectId: string } | null {
  if (requestedProjectId) {
    return {
      targetKind: requestedKind ?? 'game',
      projectId: requestedProjectId,
    };
  }
  const kindMap: Record<string, ChannelDeployTargetKind> = {
    'game-project': 'game',
    'design-project': 'design',
    'motion-project': 'motion',
  };
  const reversed = [...artifacts].reverse();
  for (const art of reversed) {
    const mapped = kindMap[art.kind];
    if (!mapped || !art.projectId) continue;
    if (!requestedKind || requestedKind === mapped) {
      return { targetKind: mapped, projectId: art.projectId };
    }
  }
  return null;
}

export function buildHiddenInstructions(channel: DecryptedChannel): string {
  const formatHint = channel.platform === 'feishu'
    ? CHANNEL_HIDDEN_INSTRUCTIONS.feishuHint
    : channel.platform === 'discord'
      ? CHANNEL_HIDDEN_INSTRUCTIONS.discordHint
      : CHANNEL_HIDDEN_INSTRUCTIONS.slackHint;
  return [
    formatChannelTemplate(CHANNEL_HIDDEN_INSTRUCTIONS.introTemplate, {
      slogan: OPENDESIGN_BRAND.slogan,
      ossPositioningEn: OPENDESIGN_BRAND.ossPositioningEn,
      platform: channel.platform,
    }),
    CHANNEL_HIDDEN_INSTRUCTIONS.suiteSummary,
    formatHint,
    CHANNEL_HIDDEN_INSTRUCTIONS.tail,
  ].join(' ');
}

const INTERNAL_WORKSPACE_FILE_CONTENT_RE = /\/(?:motion-api|cloud-api|api)\/super-agent\/file-content(?:[?#]|$)/i;
const CLOUD_ASSETS_FILE_PATH_RE = /^\/cloud-api\/assets\/([a-zA-Z0-9_-]+)\/versions\/([a-zA-Z0-9_-]+)\/(?:file|media)$/i;
const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|webp|gif|bmp|tiff?|heic)(?:[?#]|$)/i;

function isInternalWorkspaceFileContentUrl(url: string | undefined): boolean {
  return Boolean(url && INTERNAL_WORKSPACE_FILE_CONTENT_RE.test(url));
}

function canonicalizeLibraryAssetUrl(rawUrl: string | undefined, publicOrigin: string): string | undefined {
  if (!rawUrl) return undefined;
  let expectedOrigin: string | null = null;
  try {
    expectedOrigin = new URL(publicOrigin).origin;
  } catch {
    expectedOrigin = null;
  }
  const isRelative = /^\/(?![/\\])/.test(rawUrl);
  const baseOrigin = expectedOrigin ?? 'http://localhost';
  try {
    const parsed = new URL(rawUrl, baseOrigin);
    if (isRelative) {
      if (parsed.origin !== baseOrigin) return rawUrl;
    } else if (!expectedOrigin || parsed.origin !== expectedOrigin) {
      return rawUrl;
    }
    const match = CLOUD_ASSETS_FILE_PATH_RE.exec(parsed.pathname);
    if (!match) return rawUrl;
    const nextPath = `${LEGACY_API_PREFIX}/assets/${match[1]}/versions/${match[2]}/file`;
    return isRelative
      ? `${nextPath}${parsed.search}${parsed.hash}`
      : `${parsed.origin}${nextPath}${parsed.search}${parsed.hash}`;
  } catch {
    // fail-open: preserve unparseable URL candidates for downstream validation
    return rawUrl;
  }
}

function isImageFileArtifact(artifact: ChannelArtifactSummary): boolean {
  if (/^image\/(?!svg\+xml)/i.test(artifact.mimeType ?? '')) return true;
  for (const candidate of [artifact.filePath, artifact.downloadUrl, artifact.previewUrl, artifact.url]) {
    if (candidate && IMAGE_EXTENSION_RE.test(candidate)) return true;
  }
  return false;
}

function disambiguateRepeatedLinkLabels(links: readonly OutboundLinkItem[]): OutboundLinkItem[] {
  const totals = new Map<string, number>();
  for (const link of links) {
    totals.set(link.label, (totals.get(link.label) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  return links.map((link) => {
    const total = totals.get(link.label) ?? 0;
    if (total <= 1) return link;
    const next = (seen.get(link.label) ?? 0) + 1;
    seen.set(link.label, next);
    return { ...link, label: `${link.label} ${next}` };
  });
}

export function formatArtifactsLinks(
  result: ChannelSuperAgentTurnResult,
  publicOrigin: string,
  previewOrigin?: string,
  isZh = false,
): OutboundLinkItem[] {
  const copy = channelMessages(isZh);
  const links: OutboundLinkItem[] = [];
  const seen = new Set<string>();
  const add = (label: string, url: string | undefined) => {
    if (!url || seen.has(url) || !/^https?:\/\//i.test(url)) return;
    seen.add(url);
    links.push({ label: humanizeChannelLinkLabel(label, url, isZh), url });
  };

  for (const art of result.artifacts) {
    if (art.kind === 'game-project' && art.projectId) {
      add(
        art.title ? `Play ${art.title}` : CHANNEL_STATIC_COPY.fallbackGameStudioLabel,
        `${publicOrigin.replace(/\/+$/, '')}/studios/game?game=${encodeURIComponent(art.projectId)}`,
      );
    } else if (art.kind === 'design-project' && art.projectId) {
      const preview = absoluteUrl(art.url, publicOrigin, previewOrigin);
      add(
        art.title ? `Preview ${art.title}` : 'Preview Website / Design',
        preview ?? `${publicOrigin.replace(/\/+$/, '')}/design/projects/${encodeURIComponent(art.projectId)}`,
      );
    } else if (art.kind === 'motion-project' && art.projectId) {
      const sessionQuery = art.sessionId ? `?session=${encodeURIComponent(art.sessionId)}` : '';
      add(
        art.title ? `Edit ${art.title}` : CHANNEL_STATIC_COPY.fallbackMotionEditorLabel,
        `${publicOrigin.replace(/\/+$/, '')}/editor/${encodeURIComponent(art.projectId)}${sessionQuery}`,
      );
    } else if (art.kind === 'motion-export') {
      const rawUrl = canonicalizeLibraryAssetUrl(art.downloadUrl ?? art.url, publicOrigin);
      if (!isInternalWorkspaceFileContentUrl(rawUrl)) {
        add('Download Video', absoluteUrl(rawUrl, publicOrigin, previewOrigin));
      }
    } else if (art.kind === 'asset-image' || art.kind === 'asset-video' || art.kind === 'asset-audio') {
      const assetPath = art.assetId && art.versionId
        ? `${assetMediaUrl(art.assetId, art.versionId)}?download=1`
        : undefined;
      const candidateRaw = assetPath
        ?? (!isInternalWorkspaceFileContentUrl(art.downloadUrl) ? canonicalizeLibraryAssetUrl(art.downloadUrl, publicOrigin) : undefined)
        ?? (!isInternalWorkspaceFileContentUrl(art.previewUrl) ? canonicalizeLibraryAssetUrl(art.previewUrl, publicOrigin) : undefined)
        ?? (!isInternalWorkspaceFileContentUrl(art.url) ? canonicalizeLibraryAssetUrl(art.url, publicOrigin) : undefined);
      const fallbackLabel = art.kind === 'asset-video' ? 'Download Video' : art.kind === 'asset-audio' ? 'Download Audio' : 'Download Image';
      add(
        fallbackLabel,
        absoluteUrl(candidateRaw, publicOrigin, previewOrigin),
      );
    } else if (art.downloadUrl || art.url) {
      const rawUrl = canonicalizeLibraryAssetUrl(art.downloadUrl ?? art.url, publicOrigin);
      if (!isInternalWorkspaceFileContentUrl(rawUrl)) {
        add(
          art.title ? `Open ${art.title}` : 'Open Deliverable',
          absoluteUrl(rawUrl, publicOrigin, previewOrigin),
        );
      }
    }
  }

  const numberedLinks = disambiguateRepeatedLinkLabels(links);
  numberedLinks.push({
    label: humanizeChannelLinkLabel(copy.linkViewOpenDesignTasks, `${publicOrigin.replace(/\/+$/, '')}/agent/${encodeURIComponent(result.chatId)}`, isZh),
    url: `${publicOrigin.replace(/\/+$/, '')}/agent/${encodeURIComponent(result.chatId)}`,
  });
  return buildOpenDesignCtaLinks(publicOrigin, isZh, numberedLinks, {
    includeCloud: result.artifacts.length === 0,
    maxButtons: result.artifacts.length === 0 ? 3 : 4,
  });
}

export async function resolveMediaForReply(
  deps: ChannelRouterDeps,
  owner: ChannelOwner,
  chatId: string,
  artifacts: readonly ChannelArtifactSummary[],
): Promise<OutboundMediaItem[]> {
  if (!deps.runner.readArtifactBytes || !chatId) return [];
  const media: OutboundMediaItem[] = [];
  const seen = new Set<string>();
  const deduped = artifacts.filter((a) => {
    const key = a.assetId && a.versionId ? `${a.assetId}:${a.versionId}` : a.id;
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return (
      a.kind === 'asset-image'
      || a.kind === 'asset-video'
      || a.kind === 'asset-audio'
      || a.kind === 'motion-export'
      || ((a.kind === 'presentation-deck' || a.kind === 'file') && Boolean(a.assetId && a.versionId))
      || (a.kind === 'file' && isImageFileArtifact(a))
    );
  });
  for (const art of deduped.slice(-MAX_MEDIA_COUNT)) {
    try {
      const loaded = await deps.runner.readArtifactBytes(owner, chatId, art);
      if (!loaded || loaded.bytes.byteLength === 0 || loaded.bytes.byteLength > MAX_MEDIA_BYTES) continue;
      const kind: OutboundMediaItem['kind'] = art.kind === 'asset-video' || art.kind === 'motion-export'
        ? 'video'
        : art.kind === 'asset-audio'
          ? 'audio'
          : art.kind === 'asset-image' || /^image\/(?!svg\+xml)/i.test(loaded.mimeType)
            ? 'image'
            : 'file';
      media.push({
        kind,
        filename: loaded.filename,
        mimeType: loaded.mimeType,
        bytes: loaded.bytes,
      });
    } catch {
      // fail-open: skip unreadable artifacts without failing the text reply
    }
  }
  return media;
}

export async function emitChannelReplies(
  deps: ChannelRouterDeps,
  fetchImpl: typeof fetch,
  channel: DecryptedChannel,
  event: InboundChannelEvent,
  messages: OutboundChannelMessage[],
  dryRun: boolean,
  adapter: ChannelAdapter,
  superAgentChatId?: string,
): Promise<ChannelSimulateResult['replies']> {
  const { store, logger } = deps;
  const out: ChannelSimulateResult['replies'] = [];
  for (const msg of messages) {
    out.push({
      ...(msg.title ? { title: msg.title } : {}),
      text: msg.text,
      ...(msg.links && msg.links.length > 0 ? { links: msg.links } : {}),
      ...(msg.media && msg.media.length > 0 ? { mediaCount: msg.media.length } : {}),
      ...(msg.actions && msg.actions.length > 0 ? { actions: msg.actions } : {}),
    });
    if (!dryRun) {
      try {
        const sendRes = await adapter.sendMessage(channel, msg, fetchImpl);
        await store.recordMessage({
          channelId: channel.id,
          direction: 'outbound',
          externalChatId: event.chatId,
          externalSenderId: event.senderId,
          superAgentChatId: superAgentChatId ?? null,
          summary: msg.text.slice(0, 400),
          status: sendRes?.deliveryStage === 'provider_accepted' ? 'accepted' : 'sent',
        });
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : 'Failed to deliver reply';
        logger?.warn('Channel outbound delivery failed', { channelId: channel.id, platform: channel.platform, error: errMsg });
        await store.recordMessage({
          channelId: channel.id,
          direction: 'outbound',
          externalChatId: event.chatId,
          externalSenderId: event.senderId,
          superAgentChatId: superAgentChatId ?? null,
          summary: msg.text.slice(0, 400),
          status: 'failed',
          error: errMsg,
        });
      }
    }
  }
  return out;
}

export async function formatDirectTurnResult(
  deps: ChannelRouterDeps,
  owner: ChannelOwner,
  event: InboundChannelEvent,
  result: ChannelSuperAgentTurnResult,
  dryRun: boolean,
): Promise<OutboundChannelMessage> {
  const { publicOrigin, previewOrigin } = deps;
  const baseMeta = event.contextMeta;
  const isZh = isChinesePrompt(event.text) || isChinesePrompt(result.assistantText);
  const copy = channelMessages(isZh);
  const taskLinkUrl = `${publicOrigin.replace(/\/+$/, '')}/agent/${encodeURIComponent(result.chatId)}`;

  if (result.state === 'waiting' && result.approvals.length > 0) {
    const approval = result.approvals[0]!;
    const creditLine = approval.estimatedCredits !== undefined
      ? formatChannelTemplate(copy.turnApprovalCredit, { credits: approval.estimatedCredits })
      : '';
    const bodyTemplate = approval.target ? copy.turnApprovalBodyWithTarget : copy.turnApprovalBodyNoTarget;
    return {
      chatId: event.chatId,
      threadId: event.threadId,
      replyToMessageId: event.messageId,
      title: copy.turnApprovalTitle,
      subtitle: approval.target ? approval.target : undefined,
      statusLabel: copy.statusConfirm,
      cardTone: 'approval',
      text: formatChannelTemplate(bodyTemplate, {
        title: approval.title,
        target: approval.target ?? '',
        creditLine,
      }),
      footer: copy.turnApprovalFooter,
      actions: [
        { id: approval.id, label: copy.btnConfirm, kind: 'approve', sessionId: result.chatId },
        { id: approval.id, label: copy.btnCancel, kind: 'reject', sessionId: result.chatId },
      ],
      links: [{ label: copy.linkViewTask, url: taskLinkUrl }],
      contextMeta: baseMeta,
    };
  }

  if (result.state === 'failed') {
    return {
      chatId: event.chatId,
      threadId: event.threadId,
      replyToMessageId: event.messageId,
      title: copy.turnFailedTitle,
      statusLabel: copy.statusAttention,
      cardTone: 'error',
      text: result.error || copy.turnFailedDefaultText,
      footer: copy.turnFailedFooter,
      links: [{ label: copy.linkViewTask, url: taskLinkUrl }],
      contextMeta: baseMeta,
    };
  }

  if (result.state === 'cancelled') {
    return {
      chatId: event.chatId,
      threadId: event.threadId,
      replyToMessageId: event.messageId,
      title: copy.turnCancelledTitle,
      statusLabel: copy.statusStopped,
      cardTone: 'info',
      text: copy.turnCancelledText,
      links: [{ label: copy.linkViewTask, url: taskLinkUrl }],
      contextMeta: baseMeta,
    };
  }

  const links = formatArtifactsLinks(result, publicOrigin, previewOrigin, isZh);
  const media = dryRun ? [] : await resolveMediaForReply(deps, owner, result.chatId, result.artifacts);
  const text = result.assistantText.trim() || copy.turnDoneDefaultText;
  const hasArtifacts = result.artifacts.length > 0;
  const hasDeployableProject = result.artifacts.some(
    (a) => (a.kind === 'game-project' || a.kind === 'design-project' || a.kind === 'motion-project') && Boolean(a.projectId),
  );
  const countTemplate = result.artifacts.length === 1 ? copy.outputsReadyOne : copy.outputsReadyMany;
  return {
    chatId: event.chatId,
    threadId: event.threadId,
    replyToMessageId: event.messageId,
    title: hasArtifacts ? copy.turnReadyTitle : OPENDESIGN_BRAND.name,
    statusLabel: hasArtifacts ? copy.statusReady : copy.statusOpenSource,
    cardTone: hasArtifacts ? 'done' : 'info',
    subtitle: hasArtifacts
      ? formatChannelTemplate(countTemplate, { count: result.artifacts.length })
      : `${OPENDESIGN_BRAND.slogan} · ${copy.brandTagline}`,
    ...(hasDeployableProject ? { footer: copy.deployHintFooter } : {}),
    text,
    links,
    brandPortals: buildOpenDesignStudioPortals(publicOrigin, isZh),
    ...(media.length > 0 ? { media } : {}),
    ...(hasDeployableProject ? { actions: [{ id: result.chatId, sessionId: result.chatId, label: copy.btnPublishLive, kind: 'deploy' }] } : {}),
    contextMeta: baseMeta,
  };
}

export async function buildPersonalAgentOutboundMessage(params: {
  deps: ChannelRouterDeps;
  owner: ChannelOwner;
  channel: DecryptedChannel;
  event: InboundChannelEvent;
  cmd?: string;
  dryRun: boolean;
  paRes: {
    title?: string;
    text: string;
    links: Array<{ label: string; url: string }>;
    artifacts?: ReadonlyArray<ChannelArtifactSummary>;
    actions: Array<{ id: string; chatId: string; targetId?: string; label: string; kind: string }>;
    activeWorkerChatId?: string | null;
    workerResult?: ChannelSuperAgentTurnResult;
  };
  assistantName?: string;
}): Promise<OutboundChannelMessage> {
  const {
    deps,
    owner,
    channel,
    event,
    cmd,
    dryRun,
    paRes,
    assistantName = DEFAULT_PERSONAL_AGENT_NAME,
  } = params;
  const { publicOrigin, previewOrigin } = deps;
  const originBase = publicOrigin.replace(/\/+$/, '');
  const previewBase = (previewOrigin || publicOrigin).replace(/\/+$/, '');
  const resolvedText = originBase
    ? paRes.text.replace(
        /(^|[\s("'`[])(\/(?:(?:motion-api|cloud-api|api)\/[^\s)"'`\]]+|(?:design-preview|share)\/[^\s)"'`\]]+))/g,
        (_, prefix: string, rel: string) => {
          const normalizedRel = canonicalizeLibraryAssetUrl(rel, publicOrigin) ?? rel;
          const base = normalizedRel.startsWith('/design-preview/') || normalizedRel.startsWith('/share/') ? previewBase : originBase;
          return `${prefix}${base}${normalizedRel}`;
        },
      )
    : paRes.text;
  const isZh = isChinesePrompt(event.text) || isChinesePrompt(resolvedText);
  const copy = channelMessages(isZh);
  const taskContext = paRes.workerResult?.state === 'waiting' || paRes.workerResult?.state === 'failed';
  const mergedArtifacts: ChannelArtifactSummary[] = [
    ...(paRes.workerResult?.artifacts ?? []),
    ...(paRes.artifacts ?? []),
  ];
  const artifactKindByUrl = new Map<string, string>();
  for (const art of mergedArtifacts) {
    for (const candidate of [art.downloadUrl, art.previewUrl, art.url]) {
      const normalized = canonicalizeLibraryAssetUrl(candidate, publicOrigin);
      const abs = absoluteUrl(normalized, publicOrigin, previewOrigin);
      if (abs) artifactKindByUrl.set(abs, art.kind);
    }
    if (art.assetId && art.versionId) {
      const libAbs = absoluteUrl(
        `${assetMediaUrl(art.assetId, art.versionId)}?download=1`,
        publicOrigin,
        previewOrigin,
      );
      if (libAbs) artifactKindByUrl.set(libAbs, art.kind);
    }
  }
  const seenBaseUrls = new Set<string>();
  const rawBaseLinks: OutboundLinkItem[] = [];
  for (const l of paRes.links) {
    const normalizedLink = canonicalizeLibraryAssetUrl(l.url, publicOrigin) ?? l.url;
    const url = absoluteUrl(normalizedLink, publicOrigin, previewOrigin) ?? normalizedLink;
    if (!/^https?:\/\//i.test(url) || isInternalWorkspaceFileContentUrl(url) || seenBaseUrls.has(url)) continue;
    seenBaseUrls.add(url);
    const artKind = artifactKindByUrl.get(url);
    const modalityLabel = artKind === 'asset-image'
      ? 'Download Image'
      : artKind === 'asset-video' || artKind === 'motion-export'
        ? 'Download Video'
        : artKind === 'asset-audio'
          ? 'Download Audio'
          : l.label;
    rawBaseLinks.push({
      label: humanizeChannelLinkLabel(modalityLabel, url, isZh, { taskContext }),
      url,
    });
    if (rawBaseLinks.length >= 4) break;
  }
  const baseLinks = disambiguateRepeatedLinkLabels(rawBaseLinks);
  const actions = paRes.actions
    .filter((a): a is typeof a & { kind: 'approve' | 'reject' | 'deploy' } =>
      a.kind === 'approve' || a.kind === 'reject' || a.kind === 'deploy')
    .map((a) => ({
      id: a.targetId || a.chatId,
      ...(a.chatId ? { sessionId: a.chatId } : {}),
      label: a.label,
      kind: a.kind,
    }))
    .slice(0, 3);
  const targetChatId = paRes.workerResult?.chatId ?? paRes.activeWorkerChatId ?? '';
  const media = !dryRun && mergedArtifacts.length > 0 && targetChatId
    ? await resolveMediaForReply(deps, owner, targetChatId, mergedArtifacts)
    : [];
  const isIntroOrHelp = isGreetingOrCapabilityPrompt(event.text) || cmd === 'help';
  const isIntroOrDeliverable = isIntroOrHelp || mergedArtifacts.length > 0 || baseLinks.length > 0;
  const isRichCardPlatform = channel.platform === 'feishu'
    || channel.platform === 'discord'
    || channel.platform === 'slack';
  const shouldBrandCard = isRichCardPlatform || isIntroOrDeliverable || Boolean(paRes.title);
  const odiUrl = /^https?:\/\/[^/\s]+/i.test(originBase) ? `${originBase}/odi` : undefined;
  const ensureOdiLink = (items: OutboundLinkItem[], maxCount = 4): OutboundLinkItem[] => {
    if (!odiUrl || items.some((l) => /\/odi(?:[/?#]|$)/i.test(l.url))) return items;
    const odiLink: OutboundLinkItem = { label: copy.linkOpenOdi, url: odiUrl };
    if (items.length < maxCount) return [...items, odiLink];
    return [...items.slice(0, maxCount - 1), odiLink];
  };
  const primaryWithOdi = odiUrl && !baseLinks.some((l) => /\/odi(?:[/?#]|$)/i.test(l.url))
    ? [...baseLinks, { label: copy.linkOpenOdi, url: odiUrl }]
    : baseLinks;
  const links = taskContext
    ? ensureOdiLink(baseLinks.slice(0, 2), 3)
    : (isRichCardPlatform && (isIntroOrHelp || baseLinks.length === 0)) || isIntroOrHelp
      ? ensureOdiLink(
          buildOpenDesignCtaLinks(publicOrigin, isZh, primaryWithOdi, { includeCloud: true, maxButtons: 4 }),
          4,
        )
      : ensureOdiLink(baseLinks, 4);
  const rawTitle = paRes.title?.trim();
  const brandedTitle = rawTitle
    ? (rawTitle.toLowerCase().includes('opendesign') ? rawTitle : `${OPENDESIGN_BRAND.name} · ${rawTitle}`)
    : (shouldBrandCard ? `${OPENDESIGN_BRAND.name} · ${assistantName}` : undefined);
  const subtitle = isIntroOrHelp
    ? `${OPENDESIGN_BRAND.slogan} · ${copy.brandTagline}`
    : undefined;
  const portals = taskContext
    ? undefined
    : isIntroOrHelp || mergedArtifacts.length > 0
      ? buildOpenDesignStudioPortals(publicOrigin, isZh)
      : isRichCardPlatform
        ? buildOpenDesignMinimalPortals(isZh)
        : undefined;
  const statusLabel = paRes.workerResult?.state === 'failed'
    ? copy.statusAttention
    : paRes.workerResult?.state === 'waiting'
      ? copy.statusConfirm
      : mergedArtifacts.length > 0
        ? copy.statusReady
        : copy.statusOpenSource;
  return {
    chatId: event.chatId,
    threadId: event.threadId,
    replyToMessageId: event.messageId,
    ...(brandedTitle ? { title: brandedTitle } : {}),
    ...(subtitle ? { subtitle } : {}),
    ...(shouldBrandCard ? {
      cardTone: taskContext
        ? (paRes.workerResult?.state === 'failed' ? 'error' : 'approval')
        : mergedArtifacts.length > 0
          ? 'done'
          : 'info',
      statusLabel,
    } : {}),
    text: resolvedText,
    links,
    ...(portals ? { brandPortals: portals } : {}),
    ...(media.length > 0 ? { media } : {}),
    ...(actions.length > 0 ? { actions } : {}),
    contextMeta: event.contextMeta,
  };
}

const GROUP_LATEST_SESSION_SUFFIX = ':__latest__';

export function getGroupLatestAliasKey(chatId: string): string {
  return `${chatId}${GROUP_LATEST_SESSION_SUFFIX}`;
}

export function resolveFallbackThreadKey(event: InboundChannelEvent): string | undefined {
  const raw = typeof event.contextMeta?.fallbackThreadKey === 'string'
    ? event.contextMeta.fallbackThreadKey.trim()
    : '';
  return raw && raw.startsWith(`${event.chatId}:`) ? raw : undefined;
}

export async function resolveExistingChannelSession(
  store: ChannelStorePort,
  channelId: string,
  event: InboundChannelEvent,
  cmd: string | undefined,
): Promise<{
  session: ChannelSessionRecord | null;
  fallbackThreadKey?: string;
  resolvedViaChatAlias: boolean;
}> {
  const fallbackThreadKey = resolveFallbackThreadKey(event);
  const direct = await store.getSession(channelId, event.threadKey);
  if (direct) return { session: direct, fallbackThreadKey, resolvedViaChatAlias: false };

  if (fallbackThreadKey && fallbackThreadKey !== event.threadKey) {
    const fromFallback = await store.getSession(channelId, fallbackThreadKey);
    if (fromFallback) return { session: fromFallback, fallbackThreadKey, resolvedViaChatAlias: false };
  }

  // Regular-group top-level commands (no thread_id/root_id) are keyed per message_id for root
  // isolation, so let explicit slash commands resolve the chat's latest active session pointer.
  if (cmd && event.chatType === 'group' && !fallbackThreadKey && event.threadKey !== event.chatId) {
    const alias = await store.getSession(channelId, getGroupLatestAliasKey(event.chatId));
    if (alias) return { session: alias, fallbackThreadKey, resolvedViaChatAlias: true };
  }

  return { session: null, fallbackThreadKey, resolvedViaChatAlias: false };
}

export async function upsertSessionWithGroupAlias(
  store: ChannelStorePort,
  input: Parameters<ChannelStorePort['upsertSession']>[0],
  event: InboundChannelEvent,
  fallbackThreadKey?: string,
): Promise<void> {
  await store.upsertSession(input);
  if (event.chatType !== 'group' || event.threadKey === event.chatId) return;
  const aliasMeta: Record<string, unknown> = {
    ...input.contextMeta,
    latestThreadKey: event.threadKey,
    ...(fallbackThreadKey && fallbackThreadKey !== event.threadKey
      ? { latestFallbackThreadKey: fallbackThreadKey }
      : {}),
  };
  await store.upsertSession({
    ...input,
    externalThreadKey: getGroupLatestAliasKey(event.chatId),
    contextMeta: aliasMeta,
  });
}

export async function resetChannelSessionKeys(
  store: ChannelStorePort,
  channelId: string,
  event: InboundChannelEvent,
  fallbackThreadKey: string | undefined,
  existingSession: ChannelSessionRecord | null,
  resolvedViaChatAlias: boolean,
): Promise<void> {
  const keys = new Set<string>([event.threadKey]);
  const addScopedKey = (candidate: unknown) => {
    if (typeof candidate === 'string' && candidate.startsWith(`${event.chatId}:`)) {
      keys.add(candidate);
    }
  };
  if (fallbackThreadKey) keys.add(fallbackThreadKey);

  if (event.chatType === 'group' && event.threadKey !== event.chatId) {
    const aliasKey = getGroupLatestAliasKey(event.chatId);
    if (resolvedViaChatAlias) {
      keys.add(aliasKey);
      addScopedKey(existingSession?.contextMeta?.latestThreadKey);
      addScopedKey(existingSession?.contextMeta?.latestFallbackThreadKey);
    } else {
      const aliasSession = await store.getSession(channelId, aliasKey);
      const aliasThread = aliasSession?.contextMeta?.latestThreadKey;
      const aliasFallback = aliasSession?.contextMeta?.latestFallbackThreadKey;
      const matchesResetTarget = Boolean(
        aliasSession && (
          aliasThread === event.threadKey
          || (fallbackThreadKey && (aliasThread === fallbackThreadKey || aliasFallback === fallbackThreadKey))
          || (existingSession && aliasSession.superAgentChatId === existingSession.superAgentChatId)
        ),
      );
      if (matchesResetTarget) keys.add(aliasKey);
    }
  }

  for (const key of keys) {
    await store.deleteSession(channelId, key);
  }
}
