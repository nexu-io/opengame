/**
 * Pilot SDK client shared by the cloud conversation modules (OPEND-5964 model list, OPEND-5965 sessions).
 *
 * Configuration:
 * - `PILOT_URLS`: one or more Pilot HTTP addresses, comma-separated. Without it the client is not created
 *   and cloud models are reported as unavailable.
 * - `PILOT_TICKET_FILE` or `PILOT_TICKET`: the ticket sent to Pilot. This is a development stand-in; the
 *   fallback for deployments that do not configure AMR Pilot authorization.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { PilotClient, ClientOptions, SendInputOptions } from '@powerformer-internal/pilot-sdk';
import { isPaidGenerationPolicy, type PilotMediaPolicy } from '../../../shared/super-agent.ts';

export type PilotSendInputOptions = SendInputOptions & {
  mediaPolicy?: PilotMediaPolicy;
  /** Gateway-only guard, run by the SDK ticket supplier before each HTTP attempt, never serialized. */
  beforeSendAttempt?: () => Promise<boolean>;
};

function normalizeMediaPolicy(policy: PilotMediaPolicy | undefined): PilotMediaPolicy {
  return {
    version: 1,
    mode: typeof policy === 'object' && policy !== null && policy.version === 1 && isPaidGenerationPolicy(policy.mode)
      ? policy.mode
      : 'forbid',
  };
}

/**
 * Compatibility for the locked SDK 0.7.0, whose sendInput whitelist drops mediaPolicy.
 * Reuse its command builder (including authentication, receipts, retries and failover)
 * rather than duplicating its HTTP transport. Remove this shim when adopting a SDK
 * release that serializes mediaPolicy itself. Never fall back to an unprotected send:
 * missing or invalid mediaPolicy fails closed to `{ version: 1, mode: 'forbid' }`.
 */
function withMediaPolicy(client: PilotClient, beforeSend: AsyncLocalStorage<() => Promise<void>>): PilotClient {
  const wire = client as unknown as {
    command(path: string, fields: object, receiptKey: 'commandId', requestId?: string): ReturnType<PilotClient['sendInput']>;
  };
  client.sendInput = (id: string, text: string, requestId?: string, options?: PilotSendInputOptions) => {
    const { beforeSendAttempt, mediaPolicy, ...fields } = options ?? {};
    const command = wire.command(`/v1/sessions/${encodeURIComponent(id)}/inputs`, {
      ...fields,
      mediaPolicy: normalizeMediaPolicy(mediaPolicy),
      text,
    }, 'commandId', requestId);
    if (!beforeSendAttempt) return command;
    return {
      ...command,
      execute(signal?: AbortSignal) {
        const controller = new AbortController();
        // The SDK calls its ticket supplier immediately before each HTTP attempt, including
        // transport retries and authentication refreshes. Fence this command, not concurrent requests.
        return beforeSend.run(async () => {
          try {
            if (!await beforeSendAttempt()) controller.abort();
          } catch (error) {
            controller.abort();
            throw error;
          }
          controller.signal.throwIfAborted();
        }, () => command.execute(signal ? AbortSignal.any([signal, controller.signal]) : controller.signal));
      },
    };
  };
  return client;
}

const require = createRequire(import.meta.url);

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
  const beforeSend = new AsyncLocalStorage<() => Promise<void>>();
  const getTicket = options.getTicket ?? ticketSource(env);
  return withMediaPolicy(new PilotClient({
    ...options, addresses,
    getTicket: async context => {
      const ticket = await getTicket(context);
      await beforeSend.getStore()?.();
      return ticket;
    },
  }), beforeSend);
}

let shared: PilotClient | null | undefined;

/** The process-wide client; created on first use. */
export function pilotClient(): PilotClient | null {
  if (shared === undefined) shared = createPilotClient();
  return shared;
}
