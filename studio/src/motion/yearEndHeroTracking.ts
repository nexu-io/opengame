// Reports for the Explore Year-End arcade hero and the Hot Games rail under it.
//
// main ships only the v1 transport (`ui_click` / `surface_view`). Each call is the v1 twin of one OpenDesign Tracking v2
// `element_clicked` / `element_viewed`, and uses the v2 dictionary's element name wherever v1 allows it, so both
// transports read the same. v1 keeps its own page/area/hook so the new events join the hero's existing exposure and
// claim: v1 area campaign_banner = v2 area hero, v1 hook_id explore_bf_hero = v2 hook_id campaign_cta.
// campaign_id is year_end_2026; the Black Friday hero keeps black_friday_2026 on the same hook.
// Prompts typed by the user never leave the browser; starter ideas and channels are sent as their catalogue ids.
import { YEAR_END_CAMPAIGN } from './campaignAttribution';
import { send, slugField, type Fields } from './reporting';

type Click = Fields<'ui_click'>;
type InteractionMethod = NonNullable<Click['interaction_method']>;

/** Hero attribution shared with the existing claim_offer report, so every hero action joins the same entry. */
const heroAttribution = (entryId: string) => ({
  hook_id: 'explore_bf_hero' as const,
  campaign_id: YEAR_END_CAMPAIGN as NonNullable<Click['campaign_id']>,
  ...(entryId ? { entry_id: entryId } : {}),
});

function heroClick(element: Click['element'], entryId: string, extra: Partial<Click> = {}) {
  send('ui_click', { page_name: 'explore', area: 'campaign_banner', element, ...heroAttribution(entryId), ...extra });
}

/** v2: element_clicked { page: explore, area: hero, element: section_select, position } — user switched the CRT perk channel; position is the 1-based channel shown after the switch. */
export function reportYearEndChannelSelect(channelId: string, position: number, entryId: string, method: InteractionMethod) {
  heroClick('section_select', entryId, { ...slugField('slide_id', channelId), position, interaction_method: method });
}

/**
 * v2: element_viewed { page: explore, area: hero, element: slide, position } — one CRT perk channel became the one on screen
 * (auto-rotation or a switch), once per channel per hero entry. Lets each channel's claim rate use its own exposure, e.g. the
 * Nano Banana 3 · HappyWan channel (`nano-banana-happywan`).
 */
export function reportYearEndChannelView(channelId: string, position: number, entryId: string) {
  send('surface_view', { page_name: 'explore', area: 'campaign_banner', element: 'slide', ...heroAttribution(entryId), ...slugField('slide_id', channelId), position });
}

/** v2: element_clicked { area: hero, element: play } — the Neon Chomp easter egg was opened (joystick or arrow keys); once per opening, restarts inside it are not counted. */
export function reportYearEndEasterEggStart(entryId: string, method: InteractionMethod) {
  heroClick('play', entryId, { ...slugField('slide_id', 'neon-chomp'), interaction_method: method });
}

/** v2: element_clicked { area: hero, element: dismiss } — the player left the easter egg. */
export function reportYearEndEasterEggExit(entryId: string) {
  heroClick('dismiss', entryId, slugField('slide_id', 'neon-chomp'));
}

/** v2: element_clicked { area: hero, element: remix } — "Remix this game" from the easter egg; opens Game Super Agent. */
export function reportYearEndEasterEggRemix(entryId: string) {
  heroClick('remix', entryId, slugField('slide_id', 'neon-chomp'));
}

/** v2: element_clicked { area: hero, element: create } — a typed prompt was sent to Game Super Agent. The prompt itself is not sent. */
export function reportYearEndPromptSubmit(entryId: string) {
  heroClick('create', entryId);
}

/** v2: element_viewed { area: hero, element: prompt } — an empty submit opened the starter-idea strip. */
export function reportYearEndStarterIdeasView(entryId: string) {
  send('surface_view', { page_name: 'explore', area: 'campaign_banner', element: 'prompt', ...heroAttribution(entryId) });
}

/** v2: element_clicked { area: hero, element: try_prompt, position } — a starter idea chip; slide_id is the idea id, position is 1-based. */
export function reportYearEndStarterIdea(ideaId: string, position: number, entryId: string) {
  heroClick('try_prompt', entryId, { ...slugField('slide_id', ideaId), position });
}

/** v2: element_clicked { area: hero, element: surprise_me } — the random idea chip. */
export function reportYearEndSurpriseIdea(entryId: string) {
  heroClick('surprise_me', entryId);
}

/** v2: element_clicked { area: hero, element: nav_item, nav_target: studio } — the "Game Studio →" link in the idea strip; v1 nav_target is the Studio id. */
export function reportYearEndOpenGameStudio(entryId: string) {
  heroClick('nav_item', entryId, { nav_target: 'game' });
}

/** v2: element_clicked { area: hero, element: dismiss } — the user dismissed the bottom-floating prompt dock. */
export function reportYearEndFloatingPromptDismiss(entryId: string) {
  heroClick('dismiss', entryId, slugField('slide_id', 'floating-prompt'));
}

/** v2: element_viewed { page: explore, area: explore_spotlight, element: banner } — the Hot Games rail became half visible. */
export function reportHotGamesRailView() {
  send('surface_view', { page_name: 'explore', area: 'explore_spotlight', element: 'banner' });
}
