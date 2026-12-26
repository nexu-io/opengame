export type EcommerceKitGuidanceOptions = {
  hasActiveProductImages: boolean;
  hasActiveDetailPoster: boolean;
  hasActiveVideoStep: boolean;
  hasActiveSocialStep: boolean;
  singlePoster?: boolean;
  aspect?: string;
  boundRun?: boolean;
};

export function buildEcommerceKitGuidance(options: EcommerceKitGuidanceOptions): string {
  const hasMediaDeliverable = options.hasActiveProductImages || options.hasActiveDetailPoster || options.hasActiveVideoStep;
  const parts: string[] = hasMediaDeliverable
    ? [
        options.boundRun
          ? 'Save standalone deliverables under /workspace/projects/_outputs/assets/ with ASCII filenames and output_role="deliverable" (auto-presented in chat and auto-synced to Assets & board after turn—do not wait on manual library registration).'
          : 'Save standalone deliverables under /workspace/projects/_outputs/assets/ with ASCII filenames and output_role="deliverable" (auto-presented in chat and auto-synced to Assets after turn—do not wait on manual library registration).',
      ]
    : [];
  const aspectHint = options.aspect ? ` (${options.aspect})` : '';
  if (options.singlePoster && options.hasActiveProductImages) {
    parts.push(
      `Hero Visual fast-start (1 image): generate ONLY 1 publication-ready raster PNG/JPG hero visual poster${aspectHint} with legible fact-grounded copy, plus a concise headline and 3 selling-point bullets in the reply. Do NOT generate multi-image poster sets, storefront PDP banners, videos, landing pages, or ZIP bundles in this turn.`,
    );
  } else if (options.hasActiveProductImages) {
    if (options.hasActiveDetailPoster) {
      parts.push(
        `Posters/visuals: cohesive raster PNG/JPG set${aspectHint} (hero poster/main shot, selling-point callout poster, lifestyle visual, plus wide storefront PDP banner e.g. assets/pdp-banner.png) with legible fact-grounded copy.`,
      );
    } else if (options.hasActiveVideoStep && !options.hasActiveSocialStep) {
      parts.push(
        `Cover/anchor frame: 1 high-impact raster PNG/JPG key cover${aspectHint} anchored on the real product to pair with the promo video.`,
      );
    } else if (options.hasActiveSocialStep && !options.hasActiveVideoStep) {
      parts.push(
        `Social visual set: cohesive raster PNG/JPG carousel/poster set${aspectHint} with legible fact-grounded copy tailored for social feeds.`,
      );
    } else {
      parts.push(
        `Posters/visuals: cohesive raster PNG/JPG set${aspectHint} (hero poster/main shot, selling-point callout poster, lifestyle visual) with legible fact-grounded copy.`,
      );
    }
  } else if (options.hasActiveDetailPoster) {
    parts.push(
      `Storefront PDP banner: raster PNG/JPG hero banner & selling-point poster${aspectHint} (e.g. assets/pdp-banner.png) with legible fact-grounded copy.`,
    );
  }
  if (options.hasActiveVideoStep) {
    parts.push(
      `Promo video: standalone AIGC MP4 clip(s)${aspectHint} via multimodal video generation (image-to-video / text-to-video / native-audio) anchored on the real product photo or hero frame.`,
    );
  }
  parts.push(
    'Build an interactive HTML page (studio="design") or editable Motion project (studio="motion") only if the user explicitly asks for an interactive webpage or editable Motion timeline.',
  );
  return `E-commerce AIGC kit: ${parts.join(' ')}`;
}

export function buildCompactEcommerceRule(options: Omit<EcommerceKitGuidanceOptions, 'boundRun'>): string | null {
  const aspectHint = options.aspect ? ` (${options.aspect})` : '';
  if (options.singlePoster && options.hasActiveProductImages) {
    return `E-commerce AIGC kit (Hero Visual): Deliver ONLY 1 standalone raster PNG/JPG hero visual poster${aspectHint} under /workspace/projects/_outputs/assets/ (output_role="deliverable"); no extra images, videos, HTML, or Motion projects.`;
  }
  const deliverables: string[] = [];
  if (options.hasActiveProductImages && options.hasActiveDetailPoster) {
    deliverables.push('standalone raster PNG/JPG promo posters/visuals + storefront PDP banner');
  } else if (options.hasActiveProductImages) {
    deliverables.push(
      options.hasActiveVideoStep && !options.hasActiveSocialStep
        ? '1 raster PNG/JPG cover/anchor frame'
        : 'standalone raster PNG/JPG promo posters/visuals',
    );
  } else if (options.hasActiveDetailPoster) {
    deliverables.push('a raster PNG/JPG storefront PDP banner');
  }
  if (options.hasActiveVideoStep) {
    deliverables.push('AIGC MP4 promo video(s)');
  }
  if (!deliverables.length) return null;
  return `E-commerce AIGC kit: Deliver only ${deliverables.join(' and ')}${aspectHint} under /workspace/projects/_outputs/assets/ (output_role="deliverable"); only create HTML/Motion projects if explicitly asked.`;
}
