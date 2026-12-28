import { randomUUID } from 'node:crypto';
import {
  CHANNEL_PLATFORM_CATALOG,
  normalizeChannelConfig,
  type ChannelCreateInput,
  type ChannelCredentialsInput,
  type ChannelOwnerClaimCode,
  type ChannelPairingRecord,
  type ChannelSimulateInput,
  type ChannelSimulateResult,
  type ChannelSummary,
  type ChannelTestResult,
  type ChannelUpdateInput,
  type FeishuRegistrationBeginInput,
  type FeishuRegistrationBeginResult,
  type FeishuRegistrationPollResult,
} from '../../shared/channels.ts';
import { CloudError } from '../contracts/errors.ts';
import { getChannelAdapter } from './adapters/index.ts';
import {
  deriveChannelBotMatchKeys,
  deriveChannelBotUniqueKey,
  isPgBotUniqueViolation,
} from './bot-identity-key.ts';
import { generatePairingCode, maskChannelCredentials } from './crypto.ts';
import { enrichChannelTestFailure } from './error-presenter.ts';
import {
  beginFeishuAppRegistration,
  createMemoryFeishuRegistrationStore,
  pollFeishuAppRegistration,
  type FeishuRegistrationStorePort,
} from './feishu-registration.ts';
import type { ChannelGatewayManager } from './gateway-manager.ts';
import type { ChannelRouter } from './router.ts';
import {
  CHANNEL_CREDENTIAL_FIELDS,
  CHANNEL_PLATFORM_BY_ID,
  CHANNEL_SLASH_COMMANDS,
  hasBoundChannelOwner,
  isBoundChannelOwner,
  isChannelPlatform,
  isChannelTransport,
  type ChannelCoordinatorPort,
  type ChannelOwner,
  type ChannelStorePort,
  type ConflictingBotBinding,
  type DecryptedChannel,
} from './types.ts';

function normalizeAndValidateChannelConfig(
  platform: DecryptedChannel['platform'],
  rawConfig: Parameters<typeof normalizeChannelConfig>[1],
) {
  const config = normalizeChannelConfig(platform, rawConfig);
  return config;
}

function sanitizeCredentials(input: unknown): ChannelCredentialsInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const raw = input as Record<string, unknown>;
  const out: ChannelCredentialsInput = {};
  for (const field of CHANNEL_CREDENTIAL_FIELDS) {
    const val = raw[field];
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed.length > 0 && trimmed.length <= 4096) {
        out[field] = trimmed;
      }
    }
  }
  return out;
}

function summarizeChannel(
  channel: DecryptedChannel,
  ownerClaimCode?: ChannelOwnerClaimCode | null,
  workspaceNameOverride?: string | null,
): ChannelSummary {
  const workspaceName = channel.workspaceName?.trim() || workspaceNameOverride?.trim() || null;
  return {
    id: channel.id,
    workspaceId: channel.workspaceId,
    ...(workspaceName ? { workspaceName } : {}),
    ownerId: channel.ownerId,
    platform: channel.platform,
    name: channel.name,
    enabled: channel.enabled,
    transport: channel.transport,
    config: channel.config,
    credentials: maskChannelCredentials(channel.credentials),
    hasWebhookSecret: false,
    webhookUrl: '',
    botIdentity: channel.botIdentity,
    status: channel.status,
    lastError: channel.lastError,
    lastConnectedAt: channel.lastConnectedAt,
    lastEventAt: channel.lastEventAt,
    ...(ownerClaimCode ? { ownerClaimCode } : {}),
    createdAt: channel.createdAt,
    updatedAt: channel.updatedAt,
  };
}

const OWNER_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

export type ChannelServiceDeps = {
  store: ChannelStorePort;
  coordinator: ChannelCoordinatorPort;
  router: ChannelRouter;
  gateway?: ChannelGatewayManager;
  feishuRegistrationStore?: FeishuRegistrationStorePort;
  publicOrigin: string;
  fetchImpl?: typeof fetch;
  cloudMode?: boolean;
  /** Optional fail-closed guard invoked on credential read/write endpoints when KEK is absent. */
  assertEncryptionReady?: () => void;
  /** Optional workspace name lookup for channel cards and duplicate-bot conflict hints. */
  resolveWorkspaceName?: (workspaceId: string) => Promise<string | null>;
  /** Optional membership check ensuring conflict hints only disclose workspace names the caller belongs to. */
  hasWorkspaceMembership?: (workspaceId: string, userId: string) => Promise<boolean>;
};

export function createChannelService(deps: ChannelServiceDeps) {
  const { store, coordinator, router, assertEncryptionReady } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const cloudMode = deps.cloudMode ?? false;
  const feishuRegistrationStore = deps.feishuRegistrationStore ?? createMemoryFeishuRegistrationStore();
  const assertPlatformAllowed = (platform: DecryptedChannel['platform']) => {
    if (cloudMode && !(['feishu', 'discord', 'slack'] as const).includes(platform as 'feishu' | 'discord' | 'slack')) {
      throw new CloudError('FORBIDDEN', 'PLATFORM_DISABLED_IN_CLOUD', { status: 403 });
    }
  };

  const OWNER_CLAIM_PAIRING_SCAN_LIMIT = 100;
  const CREATE_BOT_PROBE_TIMEOUT_MS = 3_000;

  async function probeInitialBotIdentity(
    draft: DecryptedChannel,
  ): Promise<DecryptedChannel['botIdentity']> {
    // Resolve Discord botId eagerly on create so the 1-click server invite link renders immediately on the saved card.
    if (draft.platform !== 'discord' || !draft.credentials.botToken) {
      return null;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const probe = await Promise.race([
        getChannelAdapter('discord').testConnection(draft, fetchImpl),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), CREATE_BOT_PROBE_TIMEOUT_MS);
          if (typeof (timer as unknown as { unref?: () => void }).unref === 'function') {
            (timer as unknown as { unref: () => void }).unref();
          }
        }),
      ]);
      return probe && probe.ok && probe.botIdentity ? probe.botIdentity : null;
    } catch {
      // fail-open: gateway READY will populate botIdentity on connect if initial probe fails.
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function expireUnboundOwnerClaimCodes(channelId: string): Promise<void> {
    if (typeof store.listPairings !== 'function' || typeof store.updatePairingStatus !== 'function') {
      return;
    }
    try {
      const pairings = await store.listPairings(channelId, OWNER_CLAIM_PAIRING_SCAN_LIMIT);
      const stale = pairings.filter(
        (p) =>
          p.kind === 'pairing_request'
          && p.role === 'owner'
          && !p.externalSenderId
          && p.status === 'pending',
      );
      await Promise.all(
        stale.map((p) =>
          store.updatePairingStatus(channelId, p.id, 'expired').catch(() => {
            // fail-open: router also blocks owner claim codes once an owner is bound.
          }),
        ),
      );
    } catch {
      // fail-open: router also enforces single-owner claim guard.
    }
  }

  async function findActiveOwnerClaimCode(channel: DecryptedChannel): Promise<ChannelOwnerClaimCode | null> {
    if (
      channel.config.accessPolicy !== 'pairing'
      || hasBoundChannelOwner(channel.config)
      || typeof store.listPairings !== 'function'
    ) {
      return null;
    }
    try {
      const pairings = await store.listPairings(channel.id, OWNER_CLAIM_PAIRING_SCAN_LIMIT);
      const now = Date.now();
      const active = pairings.find(
        (p) =>
          p.kind === 'pairing_request'
          && p.role === 'owner'
          && !p.externalSenderId
          && p.status === 'pending'
          && Date.parse(p.expiresAt) > now,
      );
      return active ? { code: active.code, expiresAt: active.expiresAt } : null;
    } catch {
      // fail-open: owner claim code badge lookup must not break channel listing.
      return null;
    }
  }

  async function ensureOwnerClaimCode(channel: DecryptedChannel): Promise<ChannelOwnerClaimCode | null> {
    if (
      channel.config.accessPolicy !== 'pairing'
      || hasBoundChannelOwner(channel.config)
      || typeof store.createPairing !== 'function'
    ) {
      return null;
    }
    try {
      const pairing = await store.createPairing({
        channelId: channel.id,
        kind: 'pairing_request',
        code: generatePairingCode(8),
        externalSenderId: null,
        externalSenderName: 'Owner',
        role: 'owner',
        expiresAt: new Date(Date.now() + OWNER_CLAIM_TTL_MS).toISOString(),
      });
      return { code: pairing.code, expiresAt: pairing.expiresAt };
    } catch {
      // fail-open: channel creation still succeeds if optional owner claim code generation fails.
      return null;
    }
  }

  const resolveWorkspaceLabel = async (workspaceId: string, existing?: string | null): Promise<string | null> => {
    const trimmed = existing?.trim();
    if (trimmed) return trimmed;
    if (!deps.resolveWorkspaceName) return null;
    try {
      const resolved = await deps.resolveWorkspaceName(workspaceId);
      return resolved?.trim() || null;
    } catch {
      // fail-open: workspace name enrichment is purely informational.
      return null;
    }
  };

  async function findConflictingBotBinding(
    owner: ChannelOwner,
    platform: DecryptedChannel['platform'],
    credentials: ChannelCredentialsInput,
    botIdentity?: DecryptedChannel['botIdentity'],
    excludeChannelId?: string,
  ): Promise<ConflictingBotBinding | null> {
    const candidateKeys = deriveChannelBotMatchKeys(platform, credentials, botIdentity);
    if (candidateKeys.length === 0) return null;
    if (typeof store.findConflictingBot === 'function') {
      return store.findConflictingBot(platform, candidateKeys, { excludeChannelId });
    }
    const needle = new Set(candidateKeys);
    const seen = new Set<string>();
    const [enabledRows, ownerRows] = await Promise.all([
      typeof store.listEnabledPersistent === 'function'
        ? store.listEnabledPersistent().catch(() => {
            // fail-open: partial mock stores or transient reads fall back to DB unique index enforcement.
            return [] as DecryptedChannel[];
          })
        : Promise.resolve([] as DecryptedChannel[]),
      typeof store.listByOwner === 'function'
        ? store.listByOwner(owner).catch(() => {
            // fail-open: partial mock stores or transient reads fall back to DB unique index enforcement.
            return [] as DecryptedChannel[];
          })
        : Promise.resolve([] as DecryptedChannel[]),
    ]);
    for (const row of [...enabledRows, ...ownerRows]) {
      if (seen.has(row.id) || row.id === excludeChannelId || row.platform !== platform) continue;
      seen.add(row.id);
      const rowKeys = deriveChannelBotMatchKeys(row.platform, row.credentials, row.botIdentity);
      if (rowKeys.some((key) => needle.has(key))) {
        return { channel: row, workspaceName: row.workspaceName ?? null };
      }
    }
    return null;
  }

  async function buildBotAlreadyBoundError(
    owner: ChannelOwner,
    conflict: ConflictingBotBinding | null,
  ): Promise<CloudError> {
    const sameWorkspace = Boolean(conflict && conflict.channel.workspaceId === owner.workspaceId);
    let visibleWorkspaceName: string | null = null;
    if (conflict) {
      const isCallerAuthorizedForConflictWorkspace = sameWorkspace
        || conflict.channel.ownerId === owner.ownerId
        || (deps.hasWorkspaceMembership
          ? await deps.hasWorkspaceMembership(conflict.channel.workspaceId, owner.ownerId).catch(() => {
              // fail-open: deny cross-tenant workspace name disclosure when membership check fails.
              return false;
            })
          : false);
      if (isCallerAuthorizedForConflictWorkspace) {
        visibleWorkspaceName = await resolveWorkspaceLabel(
          conflict.channel.workspaceId,
          conflict.workspaceName ?? conflict.channel.workspaceName,
        );
      }
    }
    const message = sameWorkspace && visibleWorkspaceName
      ? `This bot is already connected in workspace "${visibleWorkspaceName}". Remove the existing channel before reconnecting.`
      : visibleWorkspaceName
        ? `This bot is already connected to workspace "${visibleWorkspaceName}". Disconnect it there before connecting here.`
        : 'This bot is already connected to another workspace. Disconnect it there before connecting here.';
    return new CloudError('CHANNEL_BOT_ALREADY_BOUND', message, {
      status: 409,
      details: {
        errorCode: 'CHANNEL_BOT_ALREADY_BOUND',
        ...(visibleWorkspaceName ? { workspaceName: visibleWorkspaceName } : {}),
        sameWorkspace,
      },
    });
  }

  async function assertBotAvailableForOwner(
    owner: ChannelOwner,
    platform: DecryptedChannel['platform'],
    credentials: ChannelCredentialsInput,
    botIdentity?: DecryptedChannel['botIdentity'],
    excludeChannelId?: string,
  ): Promise<string | null> {
    const conflict = await findConflictingBotBinding(owner, platform, credentials, botIdentity, excludeChannelId);
    if (conflict) {
      throw await buildBotAlreadyBoundError(owner, conflict);
    }
    return deriveChannelBotUniqueKey(platform, credentials, botIdentity);
  }

  async function handleUniqueBotRaceError(
    error: unknown,
    owner: ChannelOwner,
    platform: DecryptedChannel['platform'],
    credentials: ChannelCredentialsInput,
    botIdentity?: DecryptedChannel['botIdentity'],
    excludeChannelId?: string,
  ): Promise<never> {
    if (isPgBotUniqueViolation(error)) {
      const conflict = await findConflictingBotBinding(owner, platform, credentials, botIdentity, excludeChannelId)
        .catch(() => {
          // fail-open: still surface 409 CHANNEL_BOT_ALREADY_BOUND without workspace metadata on lookup error.
          return null;
        });
      throw await buildBotAlreadyBoundError(owner, conflict);
    }
    throw error;
  }

  const feishuRegDeps = {
    registrationStore: feishuRegistrationStore,
    channelStore: store,
    coordinator,
    fetchImpl,
    summarizeChannel: (channel: DecryptedChannel, ownerClaimCode?: ChannelOwnerClaimCode | null) =>
      summarizeChannel(channel, ownerClaimCode),
    resolveWorkspaceLabel,
    assertBotAvailable: assertBotAvailableForOwner,
    handleUniqueBotRaceError,
    findActiveOwnerClaimCode,
    ensureOwnerClaimCode,
  };

  async function requireOwned(owner: ChannelOwner, id: string): Promise<DecryptedChannel> {
    assertEncryptionReady?.();
    const channel = await store.getByOwner(owner, id);
    if (!channel) {
      throw new CloudError('NOT_FOUND', 'Channel not found.', { status: 404 });
    }
    return channel;
  }

  return {
    async list(owner: ChannelOwner) {
      assertEncryptionReady?.();
      const rows = await store.listByOwner(owner);
      const fallbackWorkspaceName = rows.some((row) => !row.workspaceName)
        ? await resolveWorkspaceLabel(owner.workspaceId)
        : null;
      const channels = await Promise.all(
        rows.map(async (row) => summarizeChannel(row, await findActiveOwnerClaimCode(row), fallbackWorkspaceName)),
      );
      return {
        channels,
        platforms: CHANNEL_PLATFORM_CATALOG,
        slashCommands: CHANNEL_SLASH_COMMANDS,
      };
    },

    async get(owner: ChannelOwner, id: string): Promise<{ channel: ChannelSummary }> {
      const channel = await requireOwned(owner, id);
      const wsName = await resolveWorkspaceLabel(channel.workspaceId, channel.workspaceName);
      return { channel: summarizeChannel(channel, await findActiveOwnerClaimCode(channel), wsName) };
    },

    async beginFeishuRegistration(
      owner: ChannelOwner,
      input: FeishuRegistrationBeginInput = {},
    ): Promise<FeishuRegistrationBeginResult> {
      assertEncryptionReady?.();
      assertPlatformAllowed('feishu');
      return beginFeishuAppRegistration(feishuRegDeps, owner, input);
    },

    async pollFeishuRegistration(
      owner: ChannelOwner,
      registrationId: string,
    ): Promise<FeishuRegistrationPollResult> {
      assertEncryptionReady?.();
      assertPlatformAllowed('feishu');
      return pollFeishuAppRegistration(feishuRegDeps, owner, registrationId);
    },

    async create(owner: ChannelOwner, input: ChannelCreateInput): Promise<{
      channel: ChannelSummary;
      ownerClaimCode?: string;
      ownerClaimExpiresAt?: string;
    }> {
      assertEncryptionReady?.();
      if (!isChannelPlatform(input.platform)) {
        throw new CloudError('INVALID_ARGUMENT', 'Unsupported channel platform.', { status: 400 });
      }
      assertPlatformAllowed(input.platform);
      const spec = CHANNEL_PLATFORM_BY_ID[input.platform];
      const transport = input.transport && isChannelTransport(input.transport) && spec.supportedTransports.includes(input.transport)
        ? input.transport
        : spec.defaultTransport;
      const name = (typeof input.name === 'string' && input.name.trim() ? input.name.trim() : spec.name).slice(0, 80);
      const config = normalizeAndValidateChannelConfig(input.platform, input.config);
      const credentials = sanitizeCredentials(input.credentials);
      const enabled = typeof input.enabled === 'boolean' ? input.enabled : true;

      const channelId = randomUUID();
      const nowIso = new Date().toISOString();
      const initialBotIdentity = await probeInitialBotIdentity({
        id: channelId,
        workspaceId: owner.workspaceId,
        ownerId: owner.ownerId,
        platform: input.platform,
        name,
        enabled,
        transport,
        config,
        credentialsKeyVersion: 1,
        credentialsEncrypted: '',
        webhookSecretHash: null,
        botIdentity: null,
        status: 'disconnected',
        lastError: null,
        lastConnectedAt: null,
        lastEventAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        credentials,
      });

      const botUniqueKey = await assertBotAvailableForOwner(owner, input.platform, credentials, initialBotIdentity);

      let created: DecryptedChannel;
      try {
        created = await store.create({
          id: channelId,
          workspaceId: owner.workspaceId,
          ownerId: owner.ownerId,
          platform: input.platform,
          name,
          enabled,
          transport,
          config,
          credentials,
          webhookSecretHash: null,
          botIdentity: initialBotIdentity,
          botUniqueKey,
        });
      } catch (error) {
        await handleUniqueBotRaceError(error, owner, input.platform, credentials, initialBotIdentity);
        throw error;
      }

      const ownerClaim = await ensureOwnerClaimCode(created);
      const wsName = await resolveWorkspaceLabel(created.workspaceId, created.workspaceName);
      await coordinator.publishSync({ channelId: created.id, action: enabled ? 'reload' : 'stop' });
      return {
        channel: summarizeChannel(created, ownerClaim, wsName),
        ...(ownerClaim ? { ownerClaimCode: ownerClaim.code, ownerClaimExpiresAt: ownerClaim.expiresAt } : {}),
      };
    },

    async update(owner: ChannelOwner, id: string, input: ChannelUpdateInput): Promise<{ channel: ChannelSummary }> {
      const current = await requireOwned(owner, id);
      const spec = CHANNEL_PLATFORM_BY_ID[current.platform];
      assertPlatformAllowed(current.platform);
      const nextTransport = input.transport && isChannelTransport(input.transport) && spec.supportedTransports.includes(input.transport)
        ? input.transport
        : current.transport;
      const nextConfig = input.config
        ? normalizeAndValidateChannelConfig(current.platform, { ...current.config, ...input.config })
        : current.config;
      const incomingCreds = sanitizeCredentials(input.credentials);
      const mergedCreds = Object.keys(incomingCreds).length > 0
        ? { ...current.credentials, ...incomingCreds }
        : undefined;


      const nextName = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 80) : undefined;
      const nextEnabled = typeof input.enabled === 'boolean' ? input.enabled : current.enabled;
      const effectiveCreds = mergedCreds ?? current.credentials;
      const nextBotIdentity = mergedCreds
        ? await probeInitialBotIdentity({
            ...current,
            transport: nextTransport,
            config: nextConfig,
            credentials: effectiveCreds,
            botIdentity: null,
          })
        : current.botIdentity;
      const shouldCheckUniqueness = Boolean(mergedCreds) || (nextEnabled && !current.enabled);
      const nextBotUniqueKey = shouldCheckUniqueness
        ? await assertBotAvailableForOwner(owner, current.platform, effectiveCreds, nextBotIdentity, id)
        : undefined;
      const previousBotUniqueKey = current.botUniqueKey
        ?? deriveChannelBotUniqueKey(current.platform, current.credentials, current.botIdentity);
      const resolvedBotIdentity = !mergedCreds
        ? current.botIdentity
        : nextBotIdentity !== null
          ? nextBotIdentity
          : nextBotUniqueKey && previousBotUniqueKey && nextBotUniqueKey === previousBotUniqueKey
            ? current.botIdentity
            : null;
      const shouldResetRuntimeError = Boolean(mergedCreds)
        || nextTransport !== current.transport
        || nextEnabled !== current.enabled;
      let updated: DecryptedChannel | null;
      try {
        updated = await store.update(owner, id, {
          ...(nextName !== undefined ? { name: nextName } : {}),
          ...(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : {}),
          transport: nextTransport,
          config: nextConfig,
          ...(mergedCreds ? { credentials: mergedCreds, botIdentity: resolvedBotIdentity } : {}),
          ...(nextBotUniqueKey !== undefined ? { botUniqueKey: nextBotUniqueKey } : {}),
          ...(shouldResetRuntimeError
            ? { lastError: null, status: nextEnabled ? 'connecting' : 'disconnected' }
            : {}),
        });
      } catch (error) {
        await handleUniqueBotRaceError(error, owner, current.platform, effectiveCreds, nextBotIdentity, id);
        throw error;
      }
      if (!updated) throw new CloudError('NOT_FOUND', 'Channel not found.', { status: 404 });

      if (updated.config.accessPolicy !== 'pairing' || hasBoundChannelOwner(updated.config)) {
        await expireUnboundOwnerClaimCodes(updated.id);
      }

      let ownerClaim = await findActiveOwnerClaimCode(updated);
      if (
        !ownerClaim
        && current.config.accessPolicy !== 'pairing'
        && updated.config.accessPolicy === 'pairing'
        && !hasBoundChannelOwner(updated.config)
      ) {
        ownerClaim = await ensureOwnerClaimCode(updated);
      }

      const wsName = await resolveWorkspaceLabel(updated.workspaceId, updated.workspaceName);
      await coordinator.publishSync({ channelId: updated.id, action: updated.enabled ? 'reload' : 'stop' });
      return {
        channel: summarizeChannel(updated, ownerClaim, wsName),
      };
    },

    async remove(owner: ChannelOwner, id: string): Promise<{ deleted: true }> {
      const deleted = await store.delete(owner, id);
      if (!deleted) throw new CloudError('NOT_FOUND', 'Channel not found.', { status: 404 });
      await coordinator.publishSync({ channelId: id, action: 'stop' });
      return { deleted: true };
    },

    async testDraft(owner: ChannelOwner, input: ChannelCreateInput): Promise<ChannelTestResult> {
      if (!isChannelPlatform(input.platform)) {
        throw new CloudError('INVALID_ARGUMENT', 'Unsupported channel platform.', { status: 400 });
      }
      assertPlatformAllowed(input.platform);
      const spec = CHANNEL_PLATFORM_BY_ID[input.platform];
      const transport = input.transport && isChannelTransport(input.transport) && spec.supportedTransports.includes(input.transport)
        ? input.transport
        : spec.defaultTransport;
      const draft: DecryptedChannel = {
        id: '00000000-0000-0000-0000-000000000000',
        workspaceId: owner.workspaceId,
        ownerId: owner.ownerId,
        platform: input.platform,
        name: input.name?.trim() || spec.name,
        enabled: true,
        transport,
        config: normalizeAndValidateChannelConfig(input.platform, input.config),
        credentialsKeyVersion: 1,
        credentialsEncrypted: '',
        webhookSecretHash: null,
        botIdentity: null,
        status: 'disconnected',
        lastError: null,
        lastConnectedAt: null,
        lastEventAt: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        credentials: sanitizeCredentials(input.credentials),
      };
      const result = await getChannelAdapter(draft.platform).testConnection(draft, fetchImpl);
      return enrichChannelTestFailure(draft.platform, result);
    },

    async testSaved(owner: ChannelOwner, id: string): Promise<ChannelTestResult> {
      const channel = await requireOwned(owner, id);
      const rawResult = await getChannelAdapter(channel.platform).testConnection(channel, fetchImpl);
      const result = enrichChannelTestFailure(channel.platform, rawResult);
      if (result.ok) {
        await store.updateRuntimeState(channel.id, {
          ...(result.botIdentity ? { botIdentity: result.botIdentity } : {}),
          lastError: null,
        }).catch(() => {
          // fail-open: connection probe result is still returned when runtime-state persistence fails.
        });
      } else {
        await store.updateRuntimeState(channel.id, {
          lastError: result.error ?? 'Connection test failed',
        }).catch(() => {
          // fail-open: connection probe result is still returned when runtime-state persistence fails.
        });
      }
      return result;
    },

    async reconnect(owner: ChannelOwner, id: string): Promise<{ ok: true }> {
      const channel = await requireOwned(owner, id);
      await coordinator.publishSync({ channelId: channel.id, action: channel.enabled ? 'reload' : 'stop' });
      return { ok: true };
    },

    async simulateMessage(owner: ChannelOwner, id: string, input: ChannelSimulateInput): Promise<ChannelSimulateResult> {
      const channel = await requireOwned(owner, id);
      const text = typeof input.text === 'string' ? input.text.trim() : '';
      if (!text) {
        throw new CloudError('INVALID_ARGUMENT', 'Message text is required.', { status: 400 });
      }
      const chatId = input.chatId?.trim() || 'simulator';
      return router.handleInbound(
        channel,
        {
          channelId: channel.id,
          platform: channel.platform,
          eventId: `sim_${randomUUID()}`,
          chatId,
          threadKey: `sim:${chatId}`,
          senderId: input.senderId?.trim() || `owner:${owner.ownerId}`,
          senderName: input.senderName?.trim() || 'Simulator',
          chatType: input.chatType === 'group' ? 'group' : 'dm',
          isMentioned: input.isMentioned ?? true,
          text,
        },
        { dryRun: true },
      );
    },

    async listSessions(owner: ChannelOwner, id: string) {
      await requireOwned(owner, id);
      return { sessions: await store.listSessions(id, 50) };
    },

    async listMessages(owner: ChannelOwner, id: string) {
      await requireOwned(owner, id);
      return { messages: await store.listMessages(id, 50) };
    },

    async listPairings(owner: ChannelOwner, id: string) {
      await requireOwned(owner, id);
      return { pairings: await store.listPairings(id, 50) };
    },

    async createCollaboratorInvite(owner: ChannelOwner, id: string, note?: string): Promise<{ pairing: ChannelPairingRecord; joinCommand: string }> {
      await requireOwned(owner, id);
      const code = generatePairingCode(8);
      const pairing = await store.createPairing({
        channelId: id,
        kind: 'collaborator_invite',
        code,
        externalSenderName: note?.trim() ? note.trim().slice(0, 80) : null,
        role: 'collaborator',
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      });
      return { pairing, joinCommand: `/join ${code}` };
    },

    async decidePairing(
      owner: ChannelOwner,
      id: string,
      pairingId: string,
      approved: boolean,
    ): Promise<{ pairing: ChannelPairingRecord; channel: ChannelSummary }> {
      const channel = await requireOwned(owner, id);
      const pairing = await store.findPairingById(id, pairingId);
      if (!pairing) {
        throw new CloudError('NOT_FOUND', 'Pairing request not found.', { status: 404 });
      }
      const nextStatus = approved ? 'approved' : 'rejected';
      const updatedPairing = await store.updatePairingStatus(id, pairingId, nextStatus);
      if (!updatedPairing) {
        const latestPairing = (await store.findPairingById(id, pairingId)) ?? pairing;
        const ownerClaim = await findActiveOwnerClaimCode(channel);
        const wsName = await resolveWorkspaceLabel(channel.workspaceId, channel.workspaceName);
        return {
          pairing: latestPairing,
          channel: summarizeChannel(channel, ownerClaim, wsName),
        };
      }
      let updatedChannel = channel;
      if (approved && pairing.externalSenderId) {
        const currentCollaborators = channel.config.collaboratorSenders ?? [];
        const hasExistingOwner = hasBoundChannelOwner(channel.config);
        const isExistingSenderOwner = isBoundChannelOwner(channel.config, pairing.externalSenderId);
        const promoteToOwner = pairing.role === 'owner'
          || (pairing.kind === 'pairing_request' && !hasExistingOwner);
        const nextAllowed = [...new Set([...channel.config.allowedSenders, pairing.externalSenderId])];
        const nextCollaborators = promoteToOwner || isExistingSenderOwner
          ? currentCollaborators.filter((senderId) => senderId !== pairing.externalSenderId)
          : [...new Set([...currentCollaborators, pairing.externalSenderId])];
        const saved = await store.update(owner, id, {
          config: {
            ...channel.config,
            allowedSenders: nextAllowed,
            collaboratorSenders: nextCollaborators,
          },
        });
        if (saved) updatedChannel = saved;
        if (promoteToOwner) {
          await expireUnboundOwnerClaimCodes(updatedChannel.id);
        }
      }
      const ownerClaim = await findActiveOwnerClaimCode(updatedChannel);
      const wsName = await resolveWorkspaceLabel(updatedChannel.workspaceId, updatedChannel.workspaceName);
      return {
        pairing: updatedPairing,
        channel: summarizeChannel(updatedChannel, ownerClaim, wsName),
      };
    },
  };
}

export type ChannelService = ReturnType<typeof createChannelService>;
