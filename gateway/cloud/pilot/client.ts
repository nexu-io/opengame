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
import type { PilotClient, ClientOptions } from '@powerformer-internal/pilot-sdk';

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

/**
 * Longest wait between two checks of an input's final state. The SDK backs off up to 2 s, so a finished turn could
 * be noticed up to 2 s late; 500 ms keeps that delay short at four checks a second per waiting turn (OPEND-6244).
 */
export const PILOT_MAX_POLL_MS = 500;

/** Creates a client from the environment, or returns null when no Pilot address is configured. */
export function createPilotClient(
  env: NodeJS.ProcessEnv = process.env,
  options: Partial<Omit<ClientOptions, 'addresses'>> = {},
  addresses = pilotAddresses(env),
): PilotClient | null {
  if (!addresses.length) return null;
  const { PilotClient } = require(fileURLToPath(import.meta.resolve('@powerformer-internal/pilot-sdk'))) as typeof import('@powerformer-internal/pilot-sdk');
  return new PilotClient({ getTicket: ticketSource(env), maxPollMs: PILOT_MAX_POLL_MS, ...options, addresses });
}

let shared: PilotClient | null | undefined;

/** The process-wide client; created on first use. */
export function pilotClient(): PilotClient | null {
  if (shared === undefined) shared = createPilotClient();
  return shared;
}
