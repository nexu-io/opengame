/**
 * What signing in unlocks, as one list. Only `live` entries are shown (the header, the image page strip, the model
 * picker badges and the guest generate button) and only they count as free in
 * `openDesignImageModelTier`. `pending` entries are perks the client cannot confirm yet: turn one on by setting its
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

/** Sign-up credit shown beside the perks, e.g. '$0.10'. Pending: no amount in code or config, so it stays null. */
export const SIGN_UP_CREDIT: string | null = null;

/** The live free models by name, for places without a model catalog. */
export const SIGN_IN_FREE_MODELS: readonly string[] = SIGN_IN_FREE_MODEL_CONFIG.filter(perk => perk.status === 'live').map(perk => perk.name);

/** Whether a model family label is a live free-after-sign-in model of this modality. */
export function isLiveSignInFreeLabel(label: string, modality: string): boolean {
  return SIGN_IN_FREE_MODEL_CONFIG.some(perk => perk.status === 'live' && perk.modality === modality && perk.pattern.test(label));
}

/** Whether a model family label or id is the Nano entry, whose free allowance is {@link SIGN_IN_NANO_IMAGES} images. */
export function isSignInNanoLabel(label: string | undefined): boolean {
  const nano = SIGN_IN_FREE_MODEL_CONFIG[0];
  return Boolean(label) && nano.status === 'live' && nano.pattern.test(label!);
}

/** Whether the perk a touchpoint states is live: the Nano entry for images, the HappyWan entry for videos. */
export function hasLiveSignInPerk(focus: SignInPerkFocus): boolean {
  const live = (pattern: RegExp) => SIGN_IN_FREE_MODEL_CONFIG.some(perk => perk.status === 'live' && pattern.test(perk.name));
  const images = live(/nano banana/i), videos = live(/happywan/i);
  return focus === 'image' ? images : focus === 'video' ? videos : images && videos;
}

/** Which perk a signed-out touchpoint states: the image page leads with Nano images, general entries name both. */
export type SignInPerkFocus = 'image' | 'video' | 'both';

type Translate = (key: string, values?: Record<string, string>) => string;

/** The signed-out perk line for a touchpoint, e.g. "Sign in to generate 100 Nano images free". */
export function signInPerkText(focus: SignInPerkFocus, t: Translate): string {
  const images = String(SIGN_IN_NANO_IMAGES), videos = String(SIGN_IN_HAPPYWAN_VIDEOS);
  if (focus === 'image') return t('Sign in to generate {images} Nano images free', { images });
  if (focus === 'video') return t('Sign in to generate {videos} HappyWan videos free', { videos });
  return t('Sign in to generate {images} Nano images or {videos} HappyWan videos free', { images, videos });
}
