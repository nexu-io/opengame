import type { SuperAgentHandoffPayload } from '../../../shared/capability-hub';

export type HomePlaceholderMode = NonNullable<SuperAgentHandoffPayload['mode']>;

/**
 * Shared Super Agent ("Create") and Explore rotating placeholder prompts.
 * Localized across all supported locales in studio/src/i18n/super-agent-ui/*.json.
 * Kept free of media asset imports so lightweight shells (like HomeLanding) can share it directly.
 */
export const HOME_PLACEHOLDER_PROMPTS: readonly string[] = [
  'What can you build? Suggest a 2-minute starter idea',
  'Which casual games are earning the most right now?',
  'What can Motion Studio make? Show 3 standout examples',
  'Give me 3 quick viral ideas and let me pick one',
  'Make a quick arrow-key star-catching mini-game demo',
  'Build a snappy 10-second tap-to-pop mini-game demo',
  'Make a 5-second seamless planet-orbit title loop demo',
  'Build a minimalist bio card webpage with theme toggle',
  'Create an interactive 3-slide product highlight demo',
];

/** Mode hints paired 1:1 with HOME_PLACEHOLDER_PROMPTS for Explore handoffs. */
export const HOME_PLACEHOLDER_MODES: readonly (HomePlaceholderMode | undefined)[] = [
  undefined,
  'game',
  'motion',
  undefined,
  'game',
  'game',
  'motion',
  'website',
  'deck',
];
