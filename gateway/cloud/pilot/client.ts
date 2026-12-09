/**
 * Pilot SDK client shared by the cloud conversation modules (OPEND-5964 model list, OPEND-5965 sessions).
 *
 * Configuration:
 * - `PILOT_URLS`: one or more Pilot HTTP addresses, comma-separated. Without it the client is not created
 *   and cloud models are reported as unavailable.
 * - `PILOT_TICKET_FILE` or `PILOT_TICKET`: the ticket sent to Pilot. This is a development stand-in; the
 *   fallback for deployments that do not configure AMR Pilot authorization.
 */
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { PilotClient, ClientOptions, SendInputOptions } from '@powerformer-internal/pilot-sdk';
import type { PaidGenerationPolicy } from '../../../shared/super-agent.ts';

const require = createRequire(import.meta.url);

export type MediaPaidGenerationPolicy = 'allow' | 'forbid';

export type TurnMediaPolicy = {
  readonly paidGeneration: MediaPaidGenerationPolicy;
};

export type PilotSendInputOptions = SendInputOptions & {
  mediaPolicy?: TurnMediaPolicy;
};

/** Strictly validates a turn mediaPolicy payload so extra keys are never sent over the wire. */
export function normalizeTurnMediaPolicy(policy: unknown): TurnMediaPolicy | undefined {
  if (!policy || typeof policy !== 'object') return undefined;
  const paid = (policy as { paidGeneration?: unknown }).paidGeneration;
  if (paid === 'allow' || paid === 'forbid') {
    return { paidGeneration: paid };
  }
  return undefined;
}

/**
 * Maps Super Agent's workspace/turn PaidGenerationPolicy onto Pilot's per-turn mediaPolicy wire contract.
 * Fails closed (`forbid`) whenever paid generation is explicitly forbidden or requires ungranted approval.
 */
export function resolvePilotTurnMediaPolicy(
  policy: PaidGenerationPolicy | undefined,
  options?: { generationAutoApproved?: boolean; failFastOnApproval?: boolean },
): TurnMediaPolicy {
  if (policy === 'forbid') return { paidGeneration: 'forbid' };
  if (policy === 'ask') {
    if (options?.generationAutoApproved && !options?.failFastOnApproval) {
      return { paidGeneration: 'allow' };
    }
    return { paidGeneration: 'forbid' };
  }
  return { paidGeneration: 'allow' };
}

type CommandCapableClient = {
  command?: (
    path: string,
    fields: Record<string, unknown>,
    receiptKey: 'sessionId' | 'commandId',
    requestId?: string,
  ) => ReturnType<PilotClient['sendInput']>;
};

/**
 * Ensures `options.mediaPolicy` reaches `POST /v1/sessions/:id/inputs` even when the pinned
 * `@powerformer-internal/pilot-sdk` release predates native `mediaPolicy` serialization.
 * Delegates directly to native `sendInput` once the installed SDK handles `mediaPolicy`.
 */
export function withMediaPolicyCompat<T extends Pick<PilotClient, 'sendInput'>>(client: T): T {
  const nativeSendInput = client.sendInput.bind(client) as (
    id: string,
    text: string,
    requestId?: string,
    options?: PilotSendInputOptions,
  ) => ReturnType<PilotClient['sendInput']>;
  const supportsNativeMediaPolicy = Function.prototype.toString.call(client.sendInput).includes('mediaPolicy');

  (client as T & {
    sendInput: (
      id: string,
      text: string,
      requestId?: string,
      options?: PilotSendInputOptions,
    ) => ReturnType<PilotClient['sendInput']>;
  }).sendInput = (id, text, requestId, options) => {
    const mediaPolicy = normalizeTurnMediaPolicy(options?.mediaPolicy);
    if (!mediaPolicy) {
      return nativeSendInput(id, text, requestId, options);
    }
    const sanitizedOptions: PilotSendInputOptions = { ...options, mediaPolicy };
    if (supportsNativeMediaPolicy) {
      return nativeSendInput(id, text, requestId, sanitizedOptions);
    }
    const commandFn = (client as unknown as CommandCapableClient).command;
    if (typeof commandFn === 'function') {
      return commandFn.call(
        client,
        `/v1/sessions/${encodeURIComponent(id)}/inputs`,
        {
          text,
          model: sanitizedOptions.model,
          ...(sanitizedOptions.attachments !== undefined ? { attachments: sanitizedOptions.attachments } : {}),
          ...(sanitizedOptions.mcpToken !== undefined ? { mcpToken: sanitizedOptions.mcpToken } : {}),
          ...(sanitizedOptions.mcpRefreshToken !== undefined ? { mcpRefreshToken: sanitizedOptions.mcpRefreshToken } : {}),
          ...(sanitizedOptions.mcpTokenExpiresIn !== undefined ? { mcpTokenExpiresIn: sanitizedOptions.mcpTokenExpiresIn } : {}),
          mediaPolicy,
        },
        'commandId',
        requestId,
      );
    }
    return nativeSendInput(id, text, requestId, sanitizedOptions);
  };
  return client;
}

export function pilotAddresses(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.PILOT_URLS ?? '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
}

function ticketSource(env: NodeJS.ProcessEnv): ClientOptions['getTicket'] {
  return async () => {
    const file = env.PILOT_TICKET_FILE?.trim();
    const value = file ? (await readFile(file, 'utf8')).trim() : env.PILOT_TICKET?.trim();
    if (!value) throw new Error('Pilot ticket is not configured (set PILOT_TICKET_FILE or PILOT_TICKET)');
    return value;
  };
}

/** Creates a client from the environment, or returns null when no Pilot address is configured. */
export function createPilotClient(
  env: NodeJS.ProcessEnv = process.env,
  options: Partial<Omit<ClientOptions, 'addresses'>> = {},
  addresses = pilotAddresses(env),
): PilotClient | null {
  if (!addresses.length) return null;
  const { PilotClient } = require(fileURLToPath(import.meta.resolve('@powerformer-internal/pilot-sdk'))) as typeof import('@powerformer-internal/pilot-sdk');
  return withMediaPolicyCompat(new PilotClient({ getTicket: ticketSource(env), ...options, addresses }));
}

let shared: PilotClient | null | undefined;

/** The process-wide client; created on first use. */
export function pilotClient(): PilotClient | null {
  if (shared === undefined) shared = createPilotClient();
  return shared;
}
