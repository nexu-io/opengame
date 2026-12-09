import type { KernelToolDefinition } from '../../shared/opendesign-kernel-tools.ts';
import { pilotTurnKernelTools } from './pilot-game-kernel.ts';

/**
 * Exact `opendesign_*` Kernel v2 tools exposed on every cloud Pilot turn.
 * All 7 legacy `openmotion_*` Motion tools are retired on Pilot turns and consolidated into these Kernel v2 tools.
 */
export const PILOT_TURN_TOOL_NAMES: ReadonlySet<string> = new Set(
  pilotTurnKernelTools.map(tool => tool.name),
);

/**
 * Returns the pure `opendesign_*` Kernel v2 tool definitions for a cloud Pilot turn.
 * Accepts an optional registry argument for call-site compatibility with `createPerRequestMcpServer`.
 */
export function pilotTurnTools(_registryTools?: readonly { readonly name: string }[]): KernelToolDefinition[] {
  return [...pilotTurnKernelTools];
}
