import { cloudVideoResolutions } from '../../../../../../packages/opentv-shared/video-resolutions.ts';
import { z } from 'zod';
import { Denied } from '../../pilot/access.ts';
import type { Step } from '../../workers/gen/plan.ts';

const shot = z.object({
  handoff: z.enum(['continue','reverse','reset']).optional(), timeJump: z.boolean().optional(),
  motionPrompt: z.string().optional(),
  lines: z.array(z.object({ speakerName: z.string(), text: z.string(), startSec: z.number(), endSec: z.number() })).optional(),
  sceneId: z.string().optional(), title: z.string().optional(), dialogue: z.string().optional(), characterIds: z.array(z.string()).default([]),
});
export const productionScript = z.object({
  projectId: z.string(), canvasId: z.string(), runId: z.string(), videoModel: z.string().optional(),
  visualStyle: z.string().optional(),
  scenes: z.array(z.object({ id: z.string(), name: z.string().optional(), description: z.string().optional(),
    visualPrompt: z.string().optional() })).default([]),
  characters: z.array(z.object({ id: z.string(), name: z.string(), visualPrompt: z.string().optional(),
    voiceStyle: z.string().optional(), libraryItemId: z.string().optional() })).default([]),
  shots: z.array(shot).min(1).max(60),
});
const graph = z.object({
  nodes: z.array(z.object({ id: z.string(), type: z.string(), data: z.object({
    prompt: z.string().trim().min(1), aspectRatio: z.enum(['16:9', '9:16', '1:1']),
    durationSec: z.number().int().positive(), model: z.string(),
    status: z.string().optional(), stale: z.boolean().optional(),
    outputAssets: z.array(z.object({ id: z.string(), kind: z.string() })).optional(),
  }) })),
});
const profile = z.object({
  model: z.string(), kind: z.string(), enabled: z.boolean().optional(), display_name: z.string().optional(),
  capabilities: z.object({
    durations: z.object({ values: z.array(z.number()) }),
    resolutions: z.union([
      z.array(z.string()),
      z.object({ values: z.array(z.string()), default: z.string().nullish() }),
    ]),
    defaultResolution: z.string().nullish(),
    default_resolution: z.string().nullish(),
    ratios: z.object({ values: z.array(z.string()) }),
    supports_audio_toggle: z.boolean().optional(),
    max_input_images: z.unknown().optional(),
  }),
});
const imageRoles = z.object({ input_schema: z.object({ properties: z.object({
  images: z.object({ items: z.object({ properties: z.object({ role: z.object({ enum: z.array(z.string()) }) }) }) }),
}) }) });

export function videoOptions(raw: unknown) {
  return z.array(z.unknown()).parse(raw).flatMap(row => {
    const parsed = profile.safeParse(row);
    if (!parsed.success || parsed.data.kind !== 'video' || parsed.data.enabled === false) return [];
    const { model, display_name, capabilities: caps } = parsed.data;
    const [resolution] = cloudVideoResolutions(model, caps.resolutions, caps.defaultResolution ?? caps.default_resolution);
    if (!resolution) return [];
    // A two-image limit may mean first/last frames only. Follow the canvas
    // multi-reference boundary and honor explicit role restrictions.
    const max = caps.max_input_images;
    const roles = imageRoles.safeParse(row).data?.input_schema.properties.images.items.properties.role.enum;
    const limit = typeof max === 'number' && Number.isSafeInteger(max) && max > 2 &&
      (!roles || roles.includes('reference')) ? Math.min(max, 8) : 0;
    return [{ model, label: display_name || model, resolution, ratios: caps.ratios.values,
      ...(limit > 0 && { castReferenceLimit: limit }),
      durations: caps.durations.values, audio: caps.supports_audio_toggle === true }];
  });
}

export function orderedShots(script: z.infer<typeof productionScript>, input: unknown) {
  const { data, success } = graph.safeParse(input);
  if (!success) throw new Denied(409, 'CANVAS_CHANGED');
  const { nodes } = data;
  if (nodes.length !== script.shots.length || new Set(nodes.map(n => n.id)).size !== nodes.length) {
    throw new Denied(409, 'CANVAS_CHANGED');
  }
  return script.shots.map((shot, i) => {
    const node = nodes.find(n => n.id === 'shot-' + (i + 1));
    if (!node || node.type !== 'video') throw new Denied(409, 'CANVAS_CHANGED');
    const { prompt, aspectRatio, durationSec, status, outputAssets, stale } = node.data;
    // Never treat a stale take or an altered canvas as permission to buy a replacement.
    if (stale || (outputAssets?.length && (status !== 'completed' || outputAssets[0].kind !== 'video'))) {
      throw new Denied(409, 'CANVAS_CHANGED');
    }
    const asset = status === 'completed' ? outputAssets?.[0]?.id : undefined;
    if (status === 'completed' && !asset) throw new Denied(409, 'CANVAS_CHANGED');
    const scene = script.scenes.find(s => s.id === shot.sceneId);
    const setting = scene && [...new Set([scene.name, scene.visualPrompt, scene.description].filter(Boolean))].join(' · ');
    const actors = script.characters.filter(c => shot.characterIds.includes(c.id));
    const cast = actors.map(c => [c.name, c.visualPrompt, c.voiceStyle].filter(Boolean).join(' · '));
    const portraits = actors.flatMap(({ name, libraryItemId }) =>
      libraryItemId && /^cast-[A-Za-z0-9_-]+$/.test(libraryItemId) && name.trim() &&
      actors.filter(a => a.libraryItemId === libraryItemId).length === 1
        ? [{ name, assetId: libraryItemId }] : []);
    return { id: node.id, asset, title: shot.title, dialogue: shot.dialogue, durationSec, aspectRatio, portraits,
      prompt: [script.visualStyle, setting, ...cast, prompt, 'Speak only the scripted lines in their original language at a natural conversational pace. No added subtitles, captions, logos or watermarks.'].filter(Boolean).join('\n') };
  });
}
export type Shot = ReturnType<typeof orderedShots>[number];

export const retakeTarget = z.strictObject({ nodeId: z.string().regex(/^shot-[1-9]\d?$/), asset: z.string().min(1).max(256) });

export function planMissing(shots: Shot[], option: ReturnType<typeof videoOptions>[number], preview: boolean,
  retake?: z.infer<typeof retakeTarget>, useCastReferences = false): Step[] {
  // A retake authorizes exactly one existing take. Never fall back to a missing
  // shot, or buy a replacement for a newer take the user has not seen.
  const pending = retake ? shots.filter(s => s.id === retake.nodeId && s.asset === retake.asset)
    : shots.filter(s => !s.asset);
  if (retake && (preview || pending.length !== 1 || !pending[0].asset)) throw new Denied(409, 'QUOTE_CHANGED');
  if (!pending.length) throw new Denied(409, 'NO_MISSING_SHOTS');
  return (preview ? pending.slice(0, 1) : pending).map((s, i) => {
    if (!option.ratios.includes(s.aspectRatio) || !option.durations.includes(s.durationSec)) {
      throw new Denied(409, 'UNSUPPORTED_PROFILE');
    }
    const portraits = useCastReferences ? s.portraits.slice(0, option.castReferenceLimit ?? 0) : [];
    const prompt = portraits.length
      ? ['人物定妆参考（只用于对应角色的脸、发型与服装，场景与动作按分镜）：' +
        portraits.map((p, index) => '图' + (index + 1) + '为' + p.name).join('，'), s.prompt].join('\n')
      : s.prompt;
    return { nodeId: s.id, parents: i ? [pending[i - 1].id] : [],
      ...(portraits.length > 0 && {
        modality: 'video' as const, mode: 'reference-to-video', maxInputImages: option.castReferenceLimit,
        staticAssets: portraits.map(({ assetId }) => ({ assetId, role: 'reference' as const })),
      }),
      body: JSON.stringify({
        model: option.model, resolution: option.resolution, ratio: s.aspectRatio, duration: s.durationSec,
        prompt, ...(option.audio ? { generate_audio: true } : {}),
      }),
    };
  });
}
