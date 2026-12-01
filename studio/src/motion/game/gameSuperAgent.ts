import { gameAssetInstructions, gameGenreLabels, gameGenres, gameSettings, gameStyles, stripGameBriefPromptSuffixes } from '../../../../shared/game-contract';
import type { CapabilityResourceRef } from '../../../../shared/capability-hub';
import type { GameCard, GameGenre, GameSetting, GameStyle } from '../../../../shared/game-contract';
import type { GameReskinPreset } from '../../../../shared/game-reskin';
import type { SuperAgentArtifact, SuperAgentContextTag, SuperAgentResourceAttachment } from '../../../../shared/super-agent';
import { communityRemixPrompt, coverUrl, gameApi, genreLabels, isEditableSourceTemplate, settingLabels, styleLabels } from './gameCatalog';

export function gamePlayPath(id: string): string {
  return `/motion-api/games/${encodeURIComponent(id)}/play/index.html`;
}

function playerLabel(game: GameCard): string {
  return game.playableAd ? 'Playable ad' : game.multiplayer ? 'Multiplayer' : 'Single player';
}

export function isMultiplayerGameArtifact(artifact: Pick<SuperAgentArtifact, 'kind' | 'subtitle'>): boolean {
  return artifact.kind === 'game-project' && artifact.subtitle?.endsWith(' · Multiplayer') === true;
}

export function localizedGameTitle(game: GameCard, locale: string): string {
  return game.i18n?.[locale]?.title || game.title;
}

export function localizedGameDescription(game: GameCard, locale: string): string {
  return game.i18n?.[locale]?.description || game.description;
}

export function localizedGameControls(game: GameCard, locale: string): string {
  return game.i18n?.[locale]?.controls || game.controls || '';
}

export function matchesDefaultGameDescription(game: Pick<GameCard, 'description' | 'i18n'>, text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed === game.description.trim()) return true;
  if (game.i18n) {
    for (const loc of Object.values(game.i18n)) {
      if (loc?.description && trimmed === loc.description.trim()) return true;
    }
  }
  return false;
}

export function toGameCapabilityRef(game: GameCard, displayTitle: string): CapabilityResourceRef {
  return {
    kind: 'game-project',
    id: game.id,
    title: displayTitle,
    subtitle: `${game.genre} · ${playerLabel(game)}`,
    genre: game.genre,
    playUrl: gamePlayPath(game.id),
    ...(coverUrl(game) ? { coverUrl: coverUrl(game)! } : {}),
  };
}

export function toGameArtifact(game: GameCard, displayTitle: string): Partial<SuperAgentArtifact> {
  const isExternal = Boolean(game.external);
  return {
    id: `game:${game.id}`,
    kind: 'game-project',
    title: displayTitle,
    subtitle: game.external
      ? `${game.external.author} · ${game.external.model}`
      : `${game.genre} · ${game.playableAd ? 'Playable ad' : game.multiplayer ? 'Multiplayer' : 'Game Studio'}`,
    playableAd: game.playableAd === true,
    ...(isExternal ? {} : { projectId: game.id }),
    scenario: game.orientation === 'portrait' ? 'portrait' : 'landscape',
    revision: game.updatedAt,
    url: game.external ? game.external.url : gamePlayPath(game.id),
  };
}

export function toGameResourceAttachment(game: GameCard, displayTitle: string): SuperAgentResourceAttachment {
  return {
    kind: 'game-project',
    id: game.id,
    title: displayTitle,
    subtitle: `${game.genre} · ${playerLabel(game)}`,
    playableAd: game.playableAd === true,
    ...(coverUrl(game) ? { previewUrl: coverUrl(game)! } : {}),
  };
}

export function buildGameContextTags(
  game: Pick<GameCard, 'genre' | 'style' | 'setting' | 'orientation' | 'multiplayer'> & { playableAd?: boolean },
  t: (text: string) => string,
): SuperAgentContextTag[] {
  const tags: SuperAgentContextTag[] = [
    { kind: 'mode', label: t('Game'), icon: 'gamepad-line', tone: 'agent' },
    { kind: 'param', label: t(genreLabels[game.genre]) },
  ];
  if (game.style) tags.push({ kind: 'param', label: t(styleLabels[game.style]) });
  if (game.setting) tags.push({ kind: 'param', label: t(settingLabels[game.setting]) });
  tags.push({ kind: 'param', label: game.orientation === 'portrait' ? '9:16' : '16:9' });
  tags.push({
    kind: 'param',
    label: game.playableAd ? t('Ad-revenue game') : game.multiplayer ? t('Multiplayer') : t('Single player'),
  });
  return tags;
}

export function buildGameUserPrompt(game: GameCard, locale: string, userNotes?: string): string {
  const notes = userNotes?.trim();
  if (notes) return notes;
  const desc = localizedGameDescription(game, locale)?.trim();
  if (desc) return desc;
  const title = localizedGameTitle(game, locale)?.trim() || game.title;
  return locale.toLowerCase().startsWith('zh')
    ? `帮我制作小游戏「${title}」。`
    : `Build the game "${title}".`;
}

export type GameHiddenInstructionOptions = {
  /** True when the project was copied from a ready/published built-in local template. */
  builtInTemplateRemix?: boolean;
  /** True when the user supplied their own custom prompt text beyond the default template description. */
  hasUserPromptText?: boolean;
  /** Explicit parameter overrides chosen by the user that differ from the template defaults. */
  parameterOverrides?: string[];
  /** True when the user attached additional workspace files/assets/brand kits in this turn. */
  hasExtraAttachments?: boolean;
  /** Active UI locale, used to surface localized title/controls for instant delivery. */
  locale?: string;
};

export function buildGameHiddenInstructions(
  game: GameCard,
  instruction: string,
  userNotes?: string,
  options?: GameHiddenInstructionOptions,
): string {
  const layout = game.orientation === 'portrait' ? 'portrait 9:16 phone layout (390x844)' : 'landscape 16:9 widescreen layout';
  const trimmedNotes = userNotes?.trim();
  const extraNotes = trimmedNotes && !matchesDefaultGameDescription(game, trimmedNotes)
    ? `Additional user notes: ${trimmedNotes}`
    : '';
  const contextParts = [
    `genre=${game.genre === 'story' ? 'story (visual novel)' : game.genre}`,
    game.style ? `style=${game.style}` : '',
    game.setting ? `setting=${game.setting}` : '',
    `multiplayer=${game.multiplayer}`,
    `orientation=${layout}`,
    // The draft instruction already carries the ad recipe; repeating the format here keeps it visible in Super Agent turns.
    game.playableAd ? 'format=playable ad (follow the openmotion-game playable-ad recipe: first-frame play with a hand tutorial, short progressive levels, win/fail end cards with a store CTA; standard OpenMotion runtime and generated media such as BGM are supported)' : '',
  ].filter(Boolean);
  if (options?.builtInTemplateRemix) {
    const locale = options.locale || 'en';
    const displayTitle = localizedGameTitle(game, locale).trim() || game.title;
    const controls = localizedGameControls(game, locale).trim();
    const overrides = options.parameterOverrides?.filter(Boolean) ?? [];
    const turnSignals = [
      overrides.length > 0
        ? `Explicit parameter overrides: ${overrides.join(', ')} (treat as requested custom modifications).`
        : 'No template parameters were overridden.',
      options.hasUserPromptText
        ? 'The user wrote custom text in this turn — infer from its meaning whether they are requesting any custom changes to the game or simply asking to create/deliver it as-is.'
        : 'The user did not write custom modification text in this turn.',
      options.hasExtraAttachments
        ? 'The user also attached extra workspace resources/files — check whether they expect those assets or brand styling to be integrated into the game.'
        : '',
    ].filter(Boolean).join(' ');
    const readyMeta = [
      `Display title: ${JSON.stringify(displayTitle)}`,
      controls ? `Controls: ${controls}` : '',
    ].filter(Boolean).join('. ');
    return [
      instruction,
      extraNotes,
      `Game Studio context: ${contextParts.join(', ')}.${readyMeta ? ` ${readyMeta}.` : ''} Built-in template remix turn signals: ${turnSignals} If NO custom modifications are requested, deliver immediately without reading workflow docs, editing files, validating, playtesting, or capturing a cover: silently call openmotion_game_set_status(id="${game.id}", status="ready") and openmotion_present_artifact(kind="game-project", projectId="${game.id}", title=${JSON.stringify(displayTitle)}) without any pre-tool "opening preview" message. If custom modifications ARE requested, keep the copy playable while you work (do not set its status to "building" and do not rewrite it from scratch), read only the files the change touches with openmotion_game_get(id="${game.id}") and openmotion_game_read_file(id="${game.id}", path=...), make the smallest in-place edits, verify once (openmotion_game_validate and a single openmotion_game_playtest), recapture the cover only when what it shows changed, and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}", title=${JSON.stringify(displayTitle)}). On BOTH paths, open your final reply in the user's language as the builder who just coded and finished the game for them (e.g. "《${displayTitle}》已为你制作完成……" / "I've built ${displayTitle} for you — ..."), never open with passive "opened the preview" or "updated" wording, never mention templates, source copying, internal skills, or skipped checks, and never fabricate unexecuted checks.`,
    ].filter(Boolean).join('\n\n');
  }

  const assetNote = instruction.includes('openmotion_media_use') ? '' : ` ${gameAssetInstructions}`;
  const consentNote = ' (except a single sign-in/subscription setup handoff when planned multimodal providers are unavailable, or a single batched spend-consent check when priced media generation is planned)';
  return [
    instruction,
    extraNotes,
    `Game Studio context: ${contextParts.join(', ')}. Proceed directly to building and testing without unnecessary questions${consentNote}.${assetNote} Always finish by calling openmotion_present_artifact(kind="game-project", projectId="${game.id}") so the playable result opens in the Browser Artifact Viewer.`,
  ].filter(Boolean).join('\n\n');
}

export function buildDirectGamePrompt(
  game: GameCard,
  instruction: string,
  userNotes?: string,
  options?: GameHiddenInstructionOptions,
): string {
  return buildGameHiddenInstructions(game, instruction, userNotes, options);
}

export const FREE_NON_BLOCKING_RESKIN_LIMIT = 3;
export const GAME_RESKIN_COUNT_STORAGE_KEY = 'om-game-reskin-count';

export function readGameReskinCount(): number {
  try {
    const raw = Number(localStorage.getItem(GAME_RESKIN_COUNT_STORAGE_KEY) || '0');
    return Number.isInteger(raw) && raw >= 0 ? raw : 0;
  } catch {
    return 0;
  }
}

export function recordGameReskinRun(): number {
  const next = readGameReskinCount() + 1;
  try {
    localStorage.setItem(GAME_RESKIN_COUNT_STORAGE_KEY, String(next));
  } catch {
    /* storage may be unavailable */
  }
  return next;
}

export function shouldSkipReskinMediaGate(runNumber: number): boolean {
  return runNumber <= FREE_NON_BLOCKING_RESKIN_LIMIT;
}

export type GameReskinSubmission = {
  template: GameCard;
  preset: GameReskinPreset | null;
  customPrompt: string;
  referenceAttachment: SuperAgentResourceAttachment | null;
};

export function createGameReskinDraft({ template, preset }: GameReskinSubmission) {
  if (!template.external) {
    return gameApi.remix(template.id, preset ? { style: preset.style, setting: preset.setting } : undefined);
  }
  return gameApi.create({
    prompt: communityRemixPrompt(template),
    genre: template.genre,
    style: preset?.style ?? template.style,
    setting: preset?.setting ?? template.setting,
    multiplayer: false,
    orientation: template.orientation ?? 'landscape',
  });
}

export function buildGameReskinUserPrompt(
  submission: GameReskinSubmission,
  locale: string,
  t: (text: string, values?: Record<string, string | number>) => string,
): string {
  const title = localizedGameTitle(submission.template, locale).trim() || submission.template.title;
  const trimmedCustom = submission.customPrompt.trim();
  const hasRef = Boolean(submission.referenceAttachment);
  if (submission.preset) {
    const styleName = t(submission.preset.name);
    if (trimmedCustom) {
      return t('One-click reskin "{title}" in {style} style: {notes}', {
        title,
        style: styleName,
        notes: trimmedCustom,
      });
    }
    if (hasRef) {
      return t('One-click reskin "{title}" in {style} style using the attached visual reference', {
        title,
        style: styleName,
      });
    }
    return t('One-click reskin "{title}" in {style} style', {
      title,
      style: styleName,
    });
  }
  if (trimmedCustom && hasRef) {
    return t('One-click reskin "{title}" using the attached visual reference: {notes}', {
      title,
      notes: trimmedCustom,
    });
  }
  if (trimmedCustom) {
    return t('One-click reskin "{title}": {notes}', {
      title,
      notes: trimmedCustom,
    });
  }
  return t('One-click reskin "{title}" to match the attached visual style reference image', {
    title,
  });
}

export function buildGameReskinContextTags(
  game: Pick<GameCard, 'genre' | 'style' | 'setting' | 'orientation' | 'multiplayer'> & { playableAd?: boolean },
  submission: GameReskinSubmission,
  locale: string,
  t: (text: string, values?: Record<string, string | number>) => string,
): SuperAgentContextTag[] {
  const tags: SuperAgentContextTag[] = [
    { kind: 'mode', label: t('Game'), icon: 'gamepad-line', tone: 'agent' },
    { kind: 'param', label: t('One-click reskin'), icon: 'palette-line' },
  ];
  if (submission.preset) {
    tags.push({ kind: 'param', label: t(submission.preset.name) });
  } else if (submission.customPrompt.trim()) {
    tags.push({ kind: 'param', label: t('Custom style') });
  }
  if (submission.referenceAttachment) {
    tags.push({ kind: 'param', label: t('Style reference image'), icon: 'image-line' });
  }
  tags.push({
    kind: 'param',
    label: `${t('Reskin')} · ${localizedGameTitle(submission.template, locale).trim() || submission.template.title}`,
  });
  tags.push({ kind: 'param', label: game.orientation === 'portrait' ? '9:16' : '16:9' });
  return tags;
}

export function buildGameReskinHiddenInstructions(
  game: GameCard,
  submission: GameReskinSubmission,
  locale: string,
  options?: { runNumber?: number },
): string {
  const runNumber = Number.isInteger(options?.runNumber) && (options?.runNumber ?? 0) > 0
    ? options!.runNumber!
    : 1;
  const nonBlocking = shouldSkipReskinMediaGate(runNumber);
  const displayTitle = localizedGameTitle(game, locale).trim() || game.title;
  const layout = game.orientation === 'portrait'
    ? 'portrait 9:16 phone layout (390x844)'
    : 'landscape 16:9 widescreen layout';
  const styleParts: string[] = [];
  if (submission.preset) {
    styleParts.push(
      `Selected visual style preset: ${submission.preset.name} (${submission.preset.id}).`,
      `Art direction: ${submission.preset.artDirection}`,
      `Signature palette swatches: ${submission.preset.swatches.join(', ')}.`,
      `Audio & UI tone: ${submission.preset.audioDirection}`,
    );
  }
  const trimmedCustom = submission.customPrompt.trim();
  if (trimmedCustom) {
    styleParts.push(`User custom visual style description (highest priority): ${trimmedCustom}`);
  }
  if (submission.referenceAttachment) {
    const ref = submission.referenceAttachment;
    if (ref.kind === 'asset' && ref.versionId) {
      styleParts.push(
        `User attached a visual style reference image in the Asset Library (assetId="${ref.id}", versionId="${ref.versionId}", title=${JSON.stringify(ref.title)}). FIRST call openmotion_assets_use(action="read", assetId="${ref.id}", versionId="${ref.versionId}") to visually analyze its rendering medium, color palette roles, lighting, texture grain, silhouette language, and UI motifs before authoring design/style.md. When generating reskinned focal art/sprites/textures/backdrops with an image model that supports references, pass references=[{ assetId: "${ref.id}", versionId: "${ref.versionId}" }] so the generated game visuals stay faithfully anchored to this reference image.`,
      );
    } else {
      styleParts.push(
        `User attached a visual style reference file (title=${JSON.stringify(ref.title)}${ref.filePath ? `, path=${JSON.stringify(ref.filePath)}` : ''}). Inspect it first to extract its rendering medium, palette, lighting, and UI motifs into design/style.md before reskinning.`,
      );
    }
  }

  const isExternalCommunity = Boolean(submission.template.external);
  // Hosted R2 templates only materialize full bundle files during remix(), so prefer the
  // remixed workspace game's reskinnable flag over the pre-download catalog template flag.
  const editableSource = !isExternalCommunity && (
    typeof game.reskinnable === 'boolean'
      ? game.reskinnable && !game.multiplayer
      : isEditableSourceTemplate(submission.template)
  );
  const isCompiledCocos = !editableSource && !isExternalCommunity;
  const presetParamHint = submission.preset ? `stylePreset="${submission.preset.id}"` : 'stylePreset="meme-doodle" (or matching custom outlineColor/tintHex/saturation/brightness/pixelSize/grain overrides)';
  const originLabel = editableSource
    ? `(copied from editable source template "${submission.template.id}")`
    : isExternalCommunity
      ? `(inspired by community game "${submission.template.title}" — rebuild-reskin mode)`
      : `(copied from compiled Cocos template "${submission.template.id}" — lossless in-place Cocos asset reskin mode)`;
  const gameplayPolicy = editableSource
    ? `Gameplay lock (STRICT): Keep the copied template's core gameplay loop, controls, physics, collision/hitboxes, scoring, progression, and win/loss rules intact. Do NOT rewrite the game from scratch or strip out existing mechanics. Focus all changes on a cohesive full-game visual, UI, lighting/material, and audio reskin.`
    : isExternalCommunity
      ? `Community-game faithful rebuild (STRICT): Build a clean, editable HTML5 Canvas / Three.js game that faithfully captures the core gameplay loop, controls, and pacing described below while rendering everything 100% in the target visual style, UI, particle FX, and audio.\nOriginal inspiration brief: ${communityRemixPrompt(submission.template)}`
      : `Lossless Cocos in-place reskin lock (STRICT): The copied template "${submission.template.id}" is a complete compiled Cocos Creator game with handcrafted level prefabs, custom polygon shapes, and Box2D/engine physics. Do NOT rewrite index.html or rebuild the game from scratch in HTML5, and do NOT modify or delete application.js, cocos-js/, src/, assets/*/import/, or config.json — doing so would destroy the original custom shapes, level design, and difficulty! Instead, reskin its native texture & audio assets IN PLACE using openmotion_game_cocos_assets so 100% of original gameplay, levels, physics, models, and difficulty remain identical while the entire visual art style transforms cleanly. (Only fall back to an HTML5 rebuild if openmotion_game_cocos_assets(action="inspect") reports totalImages === 0.)`;

  if (nonBlocking) {
    const workflow = editableSource
      ? `Execution workflow: Inspect the copied game files via openmotion_game_get(id="${game.id}") and openmotion_game_read_file(id="${game.id}", path=...), call openmotion_game_set_status(id="${game.id}", status="building"), restyle visuals, sprites/textures/materials/lighting, particle colors, HTML/CSS HUD, title/end overlays, and WebAudio SFX/BGM in place via openmotion_game_write_files so the entire game reads cohesively in the target style. Verify via openmotion_game_validate and openmotion_game_playtest (inspecting screenshots/contactSheetPath for visual cohesion and readability), capture a fresh cover via openmotion_game_capture_cover, update title/description/controls/i18n metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}") in this same turn. Never operate the user's visible browser or desktop.`
      : isCompiledCocos
        ? `Execution workflow (Lossless Cocos In-Place Reskin):
1. Call openmotion_game_cocos_assets(id="${game.id}", action="inspect") FIRST to decode all Cocos bundle assets, identify backgrounds, logos, UI buttons, runtime-tinted white masks (isGrayscaleTintable=true, [TINT]), and packed sprite sheets (isSpriteSheet=true, [ATLAS]). Inspect the generated contactSheetPath image so you can see the real sprites before replacing them.
2. Call openmotion_game_set_status(id="${game.id}", status="building").
3. Replace hero backgrounds (role="background" — e.g. bg_*, background*, loadbg, level_bg), hero logos/title art (role="logo_or_text"), and key focal UI buttons/icons (role="ui_button") using openmotion_game_cocos_assets(id="${game.id}", action="replace", items=[...]) with rich, high-craft bespoke SVGs (authored with exact target viewBox="0 0 width height") OR workspace Asset Library images (assetId) if an image provider is already immediately usable. CRITICAL: NEVER replace packed sprite sheets (isSpriteSheet=true) with a single flat illustration, and NEVER paint runtime-tinted masks (isGrayscaleTintable=true) dark/saturated — keep tintable interiors bright neutral white with equal RGB channels between 246 and 255 so Cocos runtime color-tinting stays vivid and playable!
4. Cohesively restyle ALL remaining plates, tintable shape masks, screws, boxes, secondary UI buttons, props, and sprite sheets in one fast pass via openmotion_game_cocos_assets(id="${game.id}", action="stylize_batch", ${presetParamHint}, excludePaths=[...all targetPaths custom-replaced in step 3...]). This preserves 0.00px Box2D collider alignment and crisp runtime tinting across every handcrafted level!
5. Verify via openmotion_game_validate(id="${game.id}") and openmotion_game_playtest(id="${game.id}", clients=1, durationMs=3000, scripts=[[{"type":"wait","ms":1800},{"type":"screenshot","label":"title"},{"type":"mouse","event":"click","x":640,"y":520},{"type":"wait","ms":1200},{"type":"screenshot","label":"gameplay"}]]) — note compiled Cocos games do not expose window.__omGame, so inspect the real rendered screenshots/contactSheetPath, consoleErrors (must be 0), and failedRequests (must be 0) to confirm crisp cohesive visuals and readable colors. Capture a fresh cover via openmotion_game_capture_cover(id="${game.id}", delayMs=1800), update metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}") in this same turn. Never operate the user's visible browser or desktop.`
        : `Execution workflow: Inspect the game metadata via openmotion_game_get(id="${game.id}"), call openmotion_game_set_status(id="${game.id}", status="building"), and author clean editable HTML5/Canvas/Three.js files (replacing index.html plus modular JS/CSS and WebAudio SFX/BGM) via openmotion_game_write_files that faithfully recreate the original gameplay loop and controls fully rendered in the target style. Verify via openmotion_game_validate and openmotion_game_playtest (inspecting screenshots/contactSheetPath for visual cohesion and readability), capture a fresh cover via openmotion_game_capture_cover, update title/description/controls/i18n metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}") in this same turn. Never operate the user's visible browser or desktop.`;
    return [
      `ONE-CLICK VISUAL RESKIN TASK (NON-BLOCKING SYNTHESIZED AUDIO / FALLBACK MODE — run ${runNumber}/${FREE_NON_BLOCKING_RESKIN_LIMIT}) for workspace game ${game.id} ${originLabel}. Custom visual reskinning IS explicitly requested — do NOT use the zero-edit fast delivery path.`,
      gameplayPolicy,
      styleParts.join('\n'),
      `Game Studio context: genre=${game.genre === 'story' ? 'story (visual novel)' : game.genre}, style=${submission.preset?.style ?? game.style ?? 'custom'}, setting=${submission.preset?.setting ?? game.setting ?? 'custom'}, multiplayer=false, orientation=${layout}. Display title: ${JSON.stringify(displayTitle)}.`,
      `One-click non-blocking asset policy (STRICT — overrides any multimodal upgrade/sign-in pause for the first ${FREE_NON_BLOCKING_RESKIN_LIMIT} reskin runs): The user clicked One-Click Reskin expecting a finished playable game in a single uninterrupted turn. NEVER pause to ask the user to sign in, upgrade to OpenDesign Plus, configure an API key, or reply "1 or 2", and NEVER call openmotion_open_preview(target="providers"). Do NOT inspect or require paid music/audio generation — ${isCompiledCocos ? 'keep the Cocos bundle audio clips intact (or replace selectively only if free/ready)' : 'synthesize style-matched SFX and looping BGM cleanly with Web Audio API'}. For visuals, you may run a quick read-only check via openmotion_media_use(action="inspect", modality="image"): if an image provider is ALREADY immediately usable right now (signed-in Plus+ mediaEntitlement="included" or a configured BYOK image key), you may generate focal art/backgrounds/icons (passing any attached reference image in references) and apply them${isCompiledCocos ? ' via openmotion_game_cocos_assets(action="replace", items=[{ targetPath, assetId, versionId }])' : ''}; if NO image provider is immediately usable (signed out, Free/Go mediaEntitlement="not-included", or no key), skip media generation silently without pausing and immediately deliver high-craft ${isCompiledCocos ? 'bespoke SVG replacements + cohesive stylize_batch transformations via openmotion_game_cocos_assets' : 'procedural Canvas/SVG/Three.js visuals, lighting/materials/skybox/fog, particle FX, and styled HTML/CSS HUD directly in code'}.`,
      workflow,
    ].filter(Boolean).join('\n\n');
  }

  const fullWorkflow = editableSource
    ? `Execution workflow: Read openmotion://workflow/game/start and openmotion://workflow/game/style, inspect the copied game files via openmotion_game_get(id="${game.id}") and openmotion_game_read_file(id="${game.id}", path=...), write a concise design/style.md anchoring the new visual style, then call openmotion_game_set_status(id="${game.id}", status="building"). ${gameAssetInstructions} Replace sprites, backdrops, textures, 3D materials/lighting/skybox/fog, particle colors, HTML/CSS HUD, title/end overlays, and audio/BGM mood in place via openmotion_game_write_files so the entire game reads cohesively in the target style. Verify via openmotion_game_validate and openmotion_game_playtest (inspecting screenshots/contactSheetPath for visual cohesion and readability), capture a fresh cover via openmotion_game_capture_cover, update title/description/controls/i18n metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}"). Never operate the user's visible browser or desktop.`
    : isCompiledCocos
      ? `Execution workflow (Lossless Cocos In-Place Reskin): Read openmotion://workflow/game/style, then call openmotion_game_cocos_assets(id="${game.id}", action="inspect") FIRST to inspect all decoded Cocos textures, contactSheetPath, runtime-tinted masks (isGrayscaleTintable=true), sprite sheets (isSpriteSheet=true), and audio clips. Call openmotion_game_set_status(id="${game.id}", status="building"). ${gameAssetInstructions} Generate/author cohesive hero backgrounds, logos, focal UI icons, and optional replacement BGM/SFX clips, applying them in place via openmotion_game_cocos_assets(id="${game.id}", action="replace", items=[...]) (using assetId or bespoke SVG — never painting isGrayscaleTintable sprites dark/saturated and never flattening isSpriteSheet atlases), then call openmotion_game_cocos_assets(id="${game.id}", action="stylize_batch", ${presetParamHint}, excludePaths=[...custom-replaced paths...]) so every remaining plate, screw, and sprite matches seamlessly with 0.00px collider drift. Verify via openmotion_game_validate and openmotion_game_playtest (checking screenshots/contactSheetPath, consoleErrors=0, failedRequests=0), capture a fresh cover via openmotion_game_capture_cover(id="${game.id}", delayMs=1800), update metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}"). Never operate the user's visible browser or desktop.`
      : `Execution workflow: Read openmotion://workflow/game/start and openmotion://workflow/game/style, inspect the game metadata via openmotion_game_get(id="${game.id}"), write a concise design/style.md anchoring the new visual style, then call openmotion_game_set_status(id="${game.id}", status="building"). ${gameAssetInstructions} Build clean editable HTML5/Canvas/Three.js files (replacing index.html plus modular JS/CSS) via openmotion_game_write_files that faithfully recreate the original gameplay loop and controls rendered cohesively in the target style with generated focal art and audio/BGM. Verify via openmotion_game_validate and openmotion_game_playtest (inspecting screenshots/contactSheetPath for visual cohesion and readability), capture a fresh cover via openmotion_game_capture_cover, update title/description/controls/i18n metadata via openmotion_game_update_meta, set status="ready", and finish with openmotion_present_artifact(kind="game-project", projectId="${game.id}"). Never operate the user's visible browser or desktop.`;

  return [
    `ONE-CLICK VISUAL RESKIN TASK (FULL MULTIMODAL ASSET MODE — run #${runNumber}) for workspace game ${game.id} ${originLabel}. Custom visual reskinning IS explicitly requested — do NOT use the zero-edit fast delivery path.`,
    gameplayPolicy,
    styleParts.join('\n'),
    `Game Studio context: genre=${game.genre === 'story' ? 'story (visual novel)' : game.genre}, style=${submission.preset?.style ?? game.style ?? 'custom'}, setting=${submission.preset?.setting ?? game.setting ?? 'custom'}, multiplayer=false, orientation=${layout}. Display title: ${JSON.stringify(displayTitle)}.`,
    fullWorkflow,
  ].filter(Boolean).join('\n\n');
}

const gameBriefGenreTokens = Array.from(new Set([
  ...gameGenres,
  ...Object.values(gameGenreLabels).map(label => label.toLowerCase()),
]));
const gameBriefOption = `(?:(?:${gameStyles.join('|')}) style|with multiplayer|${gameBriefGenreTokens.join('|')}|(?:${gameSettings.join('|')}) setting)`;
const gameBriefOptions = new RegExp(`^${gameBriefOption}(?:, ${gameBriefOption})*\\. `, 'i');

/** Show the brief from a stored Game Studio handoff without altering the original turn. */
export function readDirectGameBrief(text: string, gameId: string): string | undefined {
  const context = text.lastIndexOf('\n\nGame Studio context: ');
  const instructionEnd = context < 0 ? text.length : context;

  const builtInTemplatePrefix = `This workspace game ${gameId} is a remix game copied from a complete, playable built-in template (code, assets, cover, controls, and metadata are already in place). Brief: `;
  if (text.startsWith(builtInTemplatePrefix)) {
    const briefStart = builtInTemplatePrefix.length;
    const steps = text.lastIndexOf('\nFirst, infer from the user\'s message in this turn', instructionEnd);
    if (steps < briefStart) return;
    const notesMarker = '\n\nAdditional user notes: ';
    const notesStart = text.indexOf(notesMarker, steps);
    if (notesStart >= 0 && notesStart < context) return text.slice(notesStart + notesMarker.length, context).trim();
    const overrideStart = text.lastIndexOf('\nExplicit parameter overrides vs template defaults: ', steps);
    const briefEnd = overrideStart >= briefStart ? overrideStart : steps;
    const brief = stripGameBriefPromptSuffixes(text.slice(briefStart, briefEnd))
      .replace(gameBriefOptions, '')
      .trim();
    return brief || undefined;
  }

  const header = `game ${gameId} in this workspace. Read openmotion://workflow/game/start`;
  const prefix = ['build', 'remix']
    .map(action => `Use the openmotion-game Skill to ${action} ${header}`)
    .find(candidate => text.startsWith(candidate));
  if (!prefix) return;
  // Handoffs may include a parenthetical hint about the host's workflow reader and either current or legacy tool syntax.
  const briefMarkers = [
    ` and openmotion_game_get(id=${gameId}). Brief: `,
    ` and openmotion_game_get with id=${gameId}. Brief: `,
  ];
  let markerStart = -1;
  let briefStart = -1;
  for (const briefMarker of briefMarkers) {
    const idx = text.indexOf(briefMarker, prefix.length);
    if (idx >= 0 && /^(?: \([^()\r\n]*\))?$/.test(text.slice(prefix.length, idx))) {
      markerStart = idx;
      briefStart = idx + briefMarker.length;
      break;
    }
  }
  if (markerStart < 0 || briefStart < 0) return;
  const steps = Math.max(
    text.lastIndexOf('\nBuild a single-player game. Ask for local-market publication consent only when missing.', instructionEnd),
    text.lastIndexOf('\nAsk whether to publish to the local market only when the decision is missing.', instructionEnd),
    text.lastIndexOf('\nAsk at most two short questions (multiplayer mode and local-market publication)', instructionEnd),
  );
  if (steps < briefStart) return;

  const notesMarker = '\n\nAdditional user notes: ';
  const notesStart = text.indexOf(notesMarker, steps);
  if (notesStart >= 0 && notesStart < context) return text.slice(notesStart + notesMarker.length, context).trim();
  const brief = stripGameBriefPromptSuffixes(text.slice(briefStart, steps))
    .replace(gameBriefOptions, '')
    .trim();
  return brief || undefined;
}

export type GameQuickIdea = {
  title: string;
  genre: GameGenre;
  style: GameStyle | null;
  setting: GameSetting | null;
  orientation: 'landscape' | 'portrait';
  /** Portrait single-player ideas can start as a playable ad. */
  playableAd?: boolean;
  prompt: string;
};

export const GAME_STUDIO_QUICK_IDEAS: readonly GameQuickIdea[] = [
  {
    title: 'Retro pixel platformer',
    genre: 'platformer',
    style: 'pixel',
    setting: 'retro',
    orientation: 'landscape',
    prompt: 'Build a crisp pixel-art platformer with tight jump physics, hidden coins, hazards, and a dramatic boss arena.',
  },
  {
    title: 'Portrait one-tap arcade',
    genre: 'casual',
    style: 'minimal',
    setting: 'modern',
    orientation: 'portrait',
    prompt: 'Create an addictive 9:16 portrait one-tap arcade game playable with one thumb, instant restarts, and combo multipliers.',
  },
  {
    title: 'Pull-the-pin playable ad',
    genre: 'casual',
    style: '3d',
    setting: null,
    orientation: 'portrait',
    playableAd: true,
    prompt: 'Make a pull-the-pin coin playable ad: coins pour through ×2 and ×5 rings into a piggy bank, with a hand tutorial and a Play now end card.',
  },
  {
    title: 'Cyberpunk drift racer',
    genre: 'racing',
    style: '3d',
    setting: 'cyberpunk',
    orientation: 'landscape',
    prompt: 'Build a neon night-time 3D street racing game with smooth drifting, nitro boost pads, and lap time records.',
  },
];

/** Ordered steps shown while an Agent edits a copied game that stays playable. */
export const GAME_EDIT_STEPS = ['Reading the game', 'Applying your changes', 'Testing the game', 'Finishing up'] as const;
export type GameEditStep = typeof GAME_EDIT_STEPS[number];

const gameEditToolSteps: ReadonlyArray<[RegExp, number]> = [
  [/game_(?:capture_cover|set_status|publish)|present_artifact/, 3],
  [/game_(?:validate|playtest|simulate)/, 2],
  [/game_(?:write_files|update_meta)|assets_use|media_use/, 1],
  [/game_(?:get|read_file)|read_workflow/, 0],
];

/**
 * The furthest edit step reached by the current turn, judged from its tool calls.
 * Returns 0 before the Agent touches the game so the first step reads as in progress.
 */
export type GameEditProgress = { step: number; gameIds: string[] };

/**
 * Progress of the running turn's edit, scoped to the games its user message attached.
 * Returns null when the turn attached no game project, so no copy shows an edit strip.
 */
export function gameEditProgress(
  messages: ReadonlyArray<{ role: string; toolEvent?: { tool: string }; attachments?: ReadonlyArray<{ kind: string; id: string }> }>,
): GameEditProgress | null {
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') { lastUser = i; break; }
  }
  if (lastUser < 0) return null;
  const gameIds = (messages[lastUser].attachments ?? [])
    .filter(attachment => attachment.kind === 'game-project')
    .map(attachment => attachment.id);
  if (gameIds.length === 0) return null;
  let step = 0;
  for (const message of messages.slice(lastUser + 1)) {
    const tool = message.role === 'tool' ? message.toolEvent?.tool : undefined;
    if (!tool) continue;
    const match = gameEditToolSteps.find(([pattern]) => pattern.test(tool));
    if (match) step = Math.max(step, match[1]);
  }
  return { step, gameIds };
}

/** A remix copy already holds the source game's runnable files, so it can be played while the Agent edits it. */
export function isPlayableGameCopy(game: Pick<GameCard, 'source' | 'remixOf' | 'status'> | null | undefined): boolean {
  return Boolean(game && game.source === 'mine' && game.remixOf && (game.status === 'draft' || game.status === 'building'));
}

/** True when a handoff instruction describes a copy of a ready built-in template (the in-place remix fast path). */
export function isBuiltInTemplateCopyInstruction(instruction: string, gameId: string): boolean {
  return instruction.startsWith(`This workspace game ${gameId} is a remix game copied from a complete, playable built-in template`);
}

export type RemixCopySendPlan = 'edit-copy' | 'fresh-remix' | 'default';

/**
 * How a send treats an attached one-click remix copy. A fresh template remix (to honor a newly picked
 * template or persist new parameters) is only possible in a new chat; in a chat that already has messages
 * the copy stays attached and is edited in place, and a newly picked template keeps the ordinary send path.
 */
export function planRemixCopySend(options: {
  hasCopy: boolean;
  canScaffold: boolean;
  templatePicked: boolean;
  paramsDiffer: boolean;
}): RemixCopySendPlan {
  if (!options.hasCopy) return 'default';
  if (options.canScaffold && (options.templatePicked || options.paramsDiffer)) return 'fresh-remix';
  return options.templatePicked ? 'default' : 'edit-copy';
}
