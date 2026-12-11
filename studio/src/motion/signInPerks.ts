/**
 * What signing in unlocks, as one list. Only `live` entries are stated (the header, the guest Generate button and the
 * signed-out resolution lock) and only they make the Generate button read "free". `pending` entries are perks the client cannot confirm yet: turn one on by setting its
 * status to 'live' once the account service grants it.
 *
 * Signed-out visitors get either perk, not both: {@link SIGN_IN_NANO_IMAGES} Nano images or
 * {@link SIGN_IN_HAPPYWAN_VIDEOS} HappyWan videos. The account service grants them; the client only states them.
 */
export type SignInPerkStatus = 'live' | 'pending';

export interface SignInFreeModel {
  name: string;
  modality: 'image' | 'video';
  /** Matched against the model's family label and its model id (catalog entries without a label show the id). */
  pattern: RegExp;
  status: SignInPerkStatus;
}

/** Free Nano images after sign-in (the image half of the either-or perk). */
export const SIGN_IN_NANO_IMAGES = 100;
/** Free HappyWan videos after sign-in (the video half of the either-or perk). */
export const SIGN_IN_HAPPYWAN_VIDEOS = 10;

export const SIGN_IN_FREE_MODEL_CONFIG: readonly SignInFreeModel[] = [
  { name: 'Nano Banana 3 Lite', modality: 'image', pattern: /nano[- ]banana[- ]3[- ]lite/i, status: 'live' },
  { name: 'GPT Image 2.6 Flare', modality: 'image', pattern: /gpt[- ]image[- ]2\.6[- ]flare/i, status: 'live' },
  { name: 'Seedream 5.0 Flash', modality: 'image', pattern: /seedream[- ]5\.0[- ]flash/i, status: 'live' },
  { name: 'HappyWan Lite', modality: 'video', pattern: /happywan[- ]lite/i, status: 'live' },
];

/** Whether the perk a touchpoint states is live: the Nano entry for images, the HappyWan entry for videos, both for 'both'. */
export function hasLiveSignInPerk(focus: SignInPerkFocus): boolean {
  const live = (pattern: RegExp) => SIGN_IN_FREE_MODEL_CONFIG.some(perk => perk.status === 'live' && pattern.test(perk.name));
  const images = live(/nano banana/i), videos = live(/happywan/i);
  return focus === 'image' ? images : focus === 'video' ? videos : images && videos;
}

/** Which perk a signed-out touchpoint states: Nano pages name the images, HappyWan pages the videos, general entries both. */
export type SignInPerkFocus = 'image' | 'video' | 'both';

/**
 * The perk a model's own touchpoint states: the Nano family names the Nano images, HappyWan the HappyWan videos, and
 * any other model both. Matched on the family label or the model id.
 */
export function signInPerkFocus(...names: Array<string | undefined>): SignInPerkFocus {
  const text = names.filter(Boolean).join(' ');
  if (/nano[- ]banana/i.test(text)) return 'image';
  if (/happywan/i.test(text)) return 'video';
  return 'both';
}

type Translate = (key: string, values?: Record<string, string>) => string;

/** The signed-out perk line for a touchpoint, e.g. "Sign in to generate 100 Nano images free". */
export function signInPerkText(focus: SignInPerkFocus, t: Translate): string {
  const images = String(SIGN_IN_NANO_IMAGES), videos = String(SIGN_IN_HAPPYWAN_VIDEOS);
  if (focus === 'image') return t('Sign in to generate {images} Nano images free', { images });
  if (focus === 'video') return t('Sign in to generate {videos} HappyWan videos free', { videos });
  return t('Sign in to generate {images} Nano images or {videos} HappyWan videos free', { images, videos });
}
