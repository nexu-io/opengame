import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS,
  AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS,
  AMR_FIXED_IMAGE_FALLBACKS,
  AMR_SPATIAL_FALLBACKS,
  AMR_VERIFIED_SPEECH_VOICES,
  applyAmrSpatialRowPatch,
  getAmrAudioMusicDurationBounds,
  getAmrFixedImageFallback,
  getAmrImageReferenceCap,
  getAmrPublishedBackgroundValues,
  getAmrSpatialFallbackLabel,
  getAmrSpatialMeshFaceParam,
  getAmrSpatialOperationRequirement,
  getAmrSpatialParameters,
  getAmrVerifiedSpeechVoices,
  getAmrVideoAudioFallback,
  isAmrFirstFrameRatioModel,
  parseAmrNativeParameters,
} from '../shared/amr-media-contract.ts';
import {
  assertOpenDesignMediaRequestParameters,
  generationOptions,
  knownSpeechVoiceName,
  modelDefaults,
  resolveGenerationParameters,
  usesInputImageRatio,
  validateGenerationOptions,
  videoAudioAlwaysOn,
} from '../shared/generation-options.ts';
import { modelReferenceLimit } from '../shared/gateway.ts';
import { openDesignImageReferenceCap } from '../shared/opendesign-models.ts';
import { openDesignVideoModels } from '../shared/video-features.ts';
import {
  cloudSpatialCatalog,
  extractSpatialOperations,
  OPEN_DESIGN_MEDIA_MODELS_PATH,
  parseOpenDesignMediaCatalog,
  productionApi,
} from '../gateway/opendesign.ts';
import { compactModelForDiscovery } from '../gateway/media-use.ts';

test('consolidated AMR registry is deeply frozen and retires expand=schema', () => {
  assert.equal(OPEN_DESIGN_MEDIA_MODELS_PATH, '/api/v1/media/models?include_audio=true');
  assert.equal(knownSpeechVoiceName('21m00Tcm4TlvDq8ikWAM'), 'Rachel');

  // Deep immutability checks across exported registries
  assert.equal(Object.isFrozen(AMR_VERIFIED_SPEECH_VOICES), true);
  assert.equal(Object.isFrozen(AMR_VERIFIED_SPEECH_VOICES['byteplus-tts-2']), true);
  assert.equal(Object.isFrozen(AMR_VERIFIED_SPEECH_VOICES['byteplus-tts-2'][0]), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS['tripo-3.0'].operations), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].limits), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].meshFaceParam), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].parameters), true);
  assert.equal(Object.isFrozen(AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].operationRequirements), true);

  // Returned voice & spatial parameter arrays are fresh copies
  const voicesCopy = getAmrVerifiedSpeechVoices('byteplus-tts-2')!;
  voicesCopy.push({ value: 'mutated', label: 'Mutated' });
  assert.equal(AMR_VERIFIED_SPEECH_VOICES['byteplus-tts-2'].length, 10);
  const initialHyParamsLen = AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].parameters!.length;
  const hyParamsCopy = getAmrSpatialParameters('hy-3d-3.6')!;
  hyParamsCopy.push({ key: 'mutated' });
  assert.equal(AMR_SPATIAL_FALLBACKS['hy-3d-3.6'].parameters?.length, initialHyParamsLen);
  assert.equal(initialHyParamsLen, 7);

  // Delegated image reference caps, video fallbacks & spatial mesh/preflight contracts
  assert.equal(openDesignImageReferenceCap('gpt-image-2.6-sunburst'), getAmrImageReferenceCap('gpt-image-2.6-sunburst'));
  assert.equal(openDesignImageReferenceCap('seedream-5.5'), 10);
  assert.equal(openDesignImageReferenceCap('constructor'), undefined);
  assert.equal(getAmrVideoAudioFallback('wan-2.7'), 'always_on');
  assert.equal(getAmrVideoAudioFallback('magi-2'), 'always_on');
  assert.equal(getAmrVideoAudioFallback('doubao-seedance-2-5-260628'), 'toggle_on');
  assert.equal(isAmrFirstFrameRatioModel('wan-2.7'), true);
  assert.equal(isAmrFirstFrameRatioModel('happywan'), false);
  assert.equal(openDesignVideoModels.find(m => m.modelId === 'magi-2')?.durations.default, 5);
  assert.deepEqual(getAmrSpatialMeshFaceParam('hy-3d-3.6'), {
    key: 'face_count',
    min: 1000,
    max: 2_000_000,
    defaultValue: 2_000_000,
  });
  assert.deepEqual(getAmrSpatialOperationRequirement('hy-3d-3.6', 'format')?.requiredParams, ['format']);
  assert.equal(getAmrSpatialOperationRequirement('hy-3d-3.6', 'constructor'), undefined);
});

test('server-first ADR 0005 precedence + dirty-data shields (max_input_images, happywan -1, GPT 3K/4K aliases)', () => {
  for (const provider of ['opendesign', 'account'] as const) {
    const [zeroRef] = parseOpenDesignMediaCatalog([
      { model: 'gpt-image-2.6-sunburst', kind: 'image', capabilities: { edits: true, max_input_images: 0 } },
    ], provider);
    assert.equal(zeroRef.supportsImageReference, false, `${provider}: explicit max_input_images=0 disables image references`);
    assert.equal(zeroRef.maxInputImages, 0);
    assert.equal(modelReferenceLimit(zeroRef), 0);
    assert.throws(
      () => assertOpenDesignMediaRequestParameters(zeroRef, { images: ['ma_1'] }, 'edit'),
      /pinned references|does not accept reference images/i,
    );

    // Explicit server max_input_images always wins (e.g. live seedream-5.5 = 10, or a future upgrade to 12)
    const [seedream] = parseOpenDesignMediaCatalog([
      { model: 'seedream-5.5', kind: 'image', capabilities: { edits: true, max_input_images: 10 } },
    ], provider);
    assert.equal(seedream.maxInputImages, 10, `${provider}: explicit server max_input_images=10 on seedream-5.5 must be honored`);
    assert.equal(modelReferenceLimit(seedream), 10);

    const [seedreamRestricted] = parseOpenDesignMediaCatalog([
      { model: 'seedream-5.5', kind: 'image', capabilities: { edits: true, max_input_images: 1 } },
    ], provider);
    assert.equal(seedreamRestricted.maxInputImages, 1, `${provider}: explicit server max_input_images=1 must still restrict to 1`);
    assert.equal(modelReferenceLimit(seedreamRestricted), 1);
  }

  // Happywan with dirty `-1` leaked into capabilities.durations:
  // - UI choices strip `-1` and default cleanly to 5s (matching AMR video.ts:347)
  // - explicit `{ duration: -1 }` is rejected locally instead of letting AMR return HTTP 400
  // - first-frame ratio 16:9 is NOT blocked by adaptive-only override
  const [hw] = parseOpenDesignMediaCatalog([
    {
      model: 'happywan',
      kind: 'video',
      capabilities: {
        ratios: ['16:9', '9:16', 'adaptive'],
        resolutions: ['480p', '720p', '1080p'],
        durations: { values: [-1, 5, 10], default: -1 },
        max_input_images: 5,
      },
    },
  ], 'opendesign');
  const hwDurationField = generationOptions(hw)?.fields.find(f => f.key === 'duration');
  assert.deepEqual(hwDurationField?.choices?.map(c => c.value), [5, 10]);
  assert.equal(hwDurationField?.default, 5);
  assert.equal(usesInputImageRatio(hw, true), false);
  const hwResolved = resolveGenerationParameters(hw, { ratio: '16:9', resolution: '720p', duration: 5 }, true);
  assert.equal(hwResolved.ratio, '16:9');
  assert.doesNotThrow(() => validateGenerationOptions(hw, hwResolved, true));
  assert.throws(() => validateGenerationOptions(hw, { ratio: '16:9', resolution: '720p', duration: -1 }), /duration/i);
  assert.throws(() => assertOpenDesignMediaRequestParameters(hw, { duration: -1 }, 'Ocean'), /duration must be a positive integer/);

  // GPT Image 2 full server profiles keep 3K/4K legacy aliases & edits boundaries intact
  const [gpt2] = parseOpenDesignMediaCatalog([
    {
      model: 'gpt-image-2',
      kind: 'image',
      capabilities: {
        edits: true,
        max_input_images: 10,
        sizes: ['1K', '2K', '3K', '4K'],
        quality: { values: ['low', 'medium', 'high'], default: 'low' },
        profiles: {
          generations: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '1K' },
              { aspect_ratio: '16:9', resolution: '2K' },
              { aspect_ratio: '4:3', resolution: '3K' },
              { aspect_ratio: '16:9', resolution: '4K' },
            ],
            default: { aspect_ratio: '16:9', resolution: '2K' },
            legacyAliases: {
              '1K': { aspect_ratio: '1:1', resolution: '1K' },
              '2K': { aspect_ratio: '16:9', resolution: '2K' },
              '3K': { aspect_ratio: '4:3', resolution: '3K' },
              '4K': { aspect_ratio: '16:9', resolution: '4K' },
            },
          },
          edits: {
            profiles: [{ aspect_ratio: '1:1', resolution: '1K' }],
            default: { aspect_ratio: '1:1', resolution: '1K' },
          },
        },
      },
    },
  ], 'opendesign');
  assert.equal(gpt2.maxInputImages, 10);
  assert.doesNotThrow(() => validateGenerationOptions(gpt2, { size: '3K' }));
  assert.doesNotThrow(() => validateGenerationOptions(gpt2, { size: '4K' }));
  assert.throws(
    () => validateGenerationOptions(gpt2, { aspect_ratio: '4:3', resolution: '3K' }, true),
    /aspect ratio|resolution|profile|supported/i,
  );
});

test('BytePlus verified voices + Magi-2 always-on audio fallback remain intact without expand=schema', () => {
  const parsed = parseOpenDesignMediaCatalog([
    {
      model: 'byteplus-tts-2',
      kind: 'audio_speech',
      capabilities: {},
      limits: { max_prompt_length: 1024 },
      input_schema: {
        type: 'object',
        properties: {
          voice: { type: 'string', enum: ['en_female_candice_emo_v2_mars_bigtts'] },
        },
      },
    },
    {
      model: 'magi-2',
      kind: 'video',
      capabilities: { durations: [4, 5], resolutions: ['1080p'] },
    },
  ], 'opendesign');

  const bp = parsed.find(m => m.modelId === 'byteplus-tts-2')!;
  assert.equal(modelDefaults(bp).voice, 'zh_female_vv_uranus_bigtts');
  assert.equal(bp.limits?.max_prompt_length, 1024);

  const magi = parsed.find(m => m.modelId === 'magi-2')!;
  assert.equal(videoAudioAlwaysOn(magi), true);
  assert.equal(generationOptions(magi)?.fields.some(f => f.key === 'generate_audio'), false);
});

test('spatial contract unlocks 3D/World operations, limits, and parameters from pure ADR 0005 rows without expand=schema', async () => {
  const seenUrls: string[] = [];
  const fetcher = (async (url: unknown) => {
    seenUrls.push(String(url));
    return Response.json({
      models: [
        { model: 'tripo-3.0', kind: '3d_generations', capabilities: {} },
        { model: 'hy-3d-3.6', kind: '3d_generations', capabilities: {} },
        { model: 'worldlabs-atlas', kind: 'world_generations', capabilities: {} },
      ],
    });
  }) as never;

  const { models3d, modelsWorld } = await cloudSpatialCatalog(productionApi, 'test-key', fetcher);
  assert.deepEqual(seenUrls, [`${productionApi}/api/v1/media/models?include_audio=true`]);

  const tripo = models3d.find(m => m.modelId === 'tripo-3.0')!;
  assert.ok(tripo.operations?.includes('text_to_model'));
  assert.ok(tripo.operations?.includes('rig_retarget'));
  assert.ok(tripo.operations?.includes('smartsegment'));
  assert.equal(tripo.operations?.includes('image_to_splat'), false, 'must not advertise unexecutable Tripo operation');
  assert.equal(tripo.operations?.includes('mesh_edit'), false, 'must not advertise unexecutable Tripo operation');

  const hy = models3d.find(m => m.modelId === 'hy-3d-3.6')!;
  assert.equal(hy.label, getAmrSpatialFallbackLabel('hy-3d-3.6'));
  assert.ok(hy.operations?.includes('retopology'));
  assert.ok(hy.operations?.includes('rig'));
  assert.ok(hy.operations?.includes('motion'));
  assert.equal(hy.limits?.max_prompt_length, 1024);
  assert.equal(hy.limits?.motion_max_prompt_length, 128);
  assert.equal(hy.parameters?.find(p => p.key === 'face_count')?.max, 2_000_000);
  assert.deepEqual(hy.parameters?.find(p => p.key === 'face_level')?.enum, ['low', 'medium', 'high']);
  assert.deepEqual(hy.parameters?.find(p => p.key === 'result_format')?.enum, ['GLB']);
  assert.deepEqual(hy.parameters?.find(p => p.key === 'format')?.enum, ['GLB']);
  assert.equal('inputSchema' in hy, false);
  assert.equal('endpoints' in hy, false);

  const world = modelsWorld.find(m => m.modelId === 'worldlabs-atlas')!;
  assert.deepEqual(world.operations, [
    'atlasTextToImage',
    'images2PosedRGBD',
    'atlasGenerate',
    'atlasChisel',
    'posedImages2Splats',
    'splats2Mesh',
  ]);

  // Higher server prompt limit (2048) MUST NOT be capped down to fallback 1024
  const generousHy = applyAmrSpatialRowPatch({
    model: 'hy-3d-3.6',
    kind: '3d_generations',
    capabilities: { operations: ['retopology'] },
    limits: { max_prompt_length: 2048, max_file_bytes: 52_428_800 },
  }) as any;
  assert.equal(generousHy.limits.max_prompt_length, 2048);
  assert.equal(generousHy.limits.motion_max_prompt_length, 128);
  assert.equal(generousHy.limits.max_file_bytes, 52_428_800);
  assert.equal(generousHy.operations, undefined);
  assert.deepEqual(extractSpatialOperations(generousHy), ['retopology']);

  // Explicit empty operations array from server is authoritative (no fallback injection)
  const emptyOps = applyAmrSpatialRowPatch({
    model: 'hy-3d-3.6',
    kind: '3d_generations',
    capabilities: { operations: [] },
  }) as any;
  assert.equal(emptyOps.operations, undefined);
  assert.deepEqual(emptyOps.capabilities.operations, []);
  assert.equal(extractSpatialOperations(emptyOps), undefined);

  // Retired input_schema is ignored by extractSpatialOperations and applyAmrSpatialRowPatch
  const schemaOnlyRow = {
    model: 'hy-3d-3.6',
    kind: '3d_generations',
    capabilities: {},
    input_schema: { type: 'object', properties: { operation: { type: 'string', const: 'retopology' } } },
  };
  assert.equal(extractSpatialOperations(schemaOnlyRow), undefined);
  const patchedSchemaOnly = applyAmrSpatialRowPatch(schemaOnlyRow) as any;
  assert.ok(patchedSchemaOnly.operations.includes('text_to_model'));
});

test('consolidated fixed-shape image, music duration, and ADR 0005 native parameters follow server-wins with client safety guardrails', () => {
  assert.equal(Object.isFrozen(AMR_FIXED_IMAGE_FALLBACKS), true);
  assert.equal(Object.isFrozen(AMR_FIXED_IMAGE_FALLBACKS['seedream-5.5']), true);
  assert.equal(Object.isFrozen(AMR_CLIENT_SUPPORTED_IMAGE_OUTPUT_FORMATS), true);
  assert.equal(Object.isFrozen(AMR_CLIENT_SUPPORTED_VIDEO_OUTPUT_FORMATS), true);
  assert.equal(getAmrFixedImageFallback('gpt-image-2.6-flare')?.kind, 'quality_only');
  assert.equal(getAmrFixedImageFallback('seedream-5.5')?.kind, 'size_only');
  assert.equal(getAmrFixedImageFallback('constructor'), undefined);
  assert.deepEqual(getAmrAudioMusicDurationBounds('elevenlabs-music-v2'), {
    minSeconds: 3,
    maxSeconds: 300,
    minMs: 3_000,
    maxMs: 300_000,
  });

  // 1. GPT Image 2.6 with AMR origin/main capabilities.parameters (OPEND-5552):
  //    - background upgrades from fallback ['transparent'] to server-published ['auto', 'opaque', 'transparent']
  //    - svg is filtered out of discovery and rejected locally (network.ts mediaType only supports raster formats)
  //    - mask_asset_id (type: 'asset') is hidden from discovery and rejected locally
  //    - frame_count requires output_format='gif'; background='transparent' conflicts with jpeg/gif
  const [flare] = parseOpenDesignMediaCatalog([
    {
      model: 'gpt-image-2.6-flare',
      kind: 'image',
      capabilities: {
        edits: true,
        max_input_images: 16,
        sizes: ['1K', '2K'],
        quality: { values: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'], default: 'medium' },
        parameters: {
          output_format: { type: 'enum', values: ['png', 'jpeg', 'webp', 'gif', 'svg'], default: 'png' },
          background: {
            type: 'enum',
            values: ['auto', 'opaque', 'transparent'],
            disallowed_formats_when: { transparent: ['jpeg', 'gif'] },
          },
          complexity: { type: 'enum', values: ['low', 'medium', 'high'] },
          n: { type: 'integer', min: 1, max: 10, default: 1 },
          frame_count: { type: 'integer', min: 2, max: 64, requires_format: ['gif'] },
          mask_asset_id: { type: 'asset', operations: ['image_edits'] },
        },
      },
    },
  ], 'opendesign');

  assert.deepEqual(getAmrPublishedBackgroundValues(flare.nativeOptions, false), ['auto', 'opaque', 'transparent']);
  const flareBgField = generationOptions(flare)?.fields.find(f => f.key === 'background');
  assert.deepEqual(flareBgField?.choices?.map(c => c.value), ['auto', 'opaque', 'transparent']);

  const flareNative = parseAmrNativeParameters('image', flare.nativeOptions);
  assert.deepEqual(flareNative.find(p => p.key === 'output_format')?.values, ['png', 'jpeg', 'webp', 'gif']);
  assert.equal(flareNative.some(p => p.key === 'mask_asset_id'), false, 'asset-upload params must not be advertised until upload wire exists');
  assert.equal(flareNative.find(p => p.key === 'n')?.max, 10);

  // Studio generationOptions stays curated (does not dump raw backend params like frame_count/complexity into toolbar)
  assert.equal(generationOptions(flare)?.fields.some(f => f.key === 'frame_count'), false);
  assert.equal(generationOptions(flare)?.fields.some(f => f.key === 'complexity'), false);

  // Validation enforces server-published rules + local decoder/upload guardrails
  assert.doesNotThrow(() => validateGenerationOptions(flare, { quality: 'high', background: 'opaque', output_format: 'webp', n: 2 }));
  assert.doesNotThrow(() => validateGenerationOptions(flare, { output_format: 'gif', frame_count: 12 }));
  assert.doesNotThrow(() => assertOpenDesignMediaRequestParameters(flare, { quality: 'high', background: 'transparent' }, 'icon'));
  assert.throws(() => validateGenerationOptions(flare, { output_format: 'svg' }), /Unsupported image output_format "svg"/);
  assert.throws(() => validateGenerationOptions(flare, { mask_asset_id: 'ma_123' }, true), /asset upload.*not yet supported/i);
  assert.throws(() => validateGenerationOptions(flare, { frame_count: 12, output_format: 'png' }), /requires output_format=gif/);
  assert.throws(() => validateGenerationOptions(flare, { background: 'transparent', output_format: 'jpeg' }), /not compatible with output_format="jpeg"/);
  assert.throws(() => validateGenerationOptions(flare, { background: 'transparent', output_format: 'gif', frame_count: 12 }), /not compatible with output_format="gif"/);
  assert.throws(() => validateGenerationOptions(flare, { n: 11 }), /expected integer between 1 and 10/);

  // 2. Seedream 5.5 server-wins: if AMR declares background on fixed-shape catalog (before multi-ratio profiles),
  //    background is allowed instead of being falsely blocked by legacy fixed-shape rejection.
  //    And edit-only background (seedream-5.0-flash) is rejected on generation but accepted on edit.
  const [seedream55, seedream50Flash] = parseOpenDesignMediaCatalog([
    {
      model: 'seedream-5.5',
      kind: 'image',
      capabilities: {
        edits: true,
        max_input_images: 10,
        sizes: ['1K', '2K'],
        parameters: {
          background: { type: 'enum', values: ['auto', 'opaque', 'transparent'] },
          seed: { type: 'integer', min: 0, max: 2147483647 },
          watermark: { type: 'boolean', default: false },
        },
      },
    },
    {
      model: 'seedream-5.0-flash',
      kind: 'image',
      capabilities: {
        edits: true,
        max_input_images: 10,
        sizes: ['1K', '1.5K', '2K'],
        parameters: {
          background: { type: 'enum', values: ['auto', 'opaque', 'transparent'], operations: ['image_edits'] },
        },
      },
    },
  ], 'opendesign');

  const s55Resolved = resolveGenerationParameters(seedream55, { size: '2K', background: 'transparent', seed: 42, watermark: false });
  assert.equal(s55Resolved.background, 'transparent');
  assert.doesNotThrow(() => validateGenerationOptions(seedream55, s55Resolved));
  assert.doesNotThrow(() => assertOpenDesignMediaRequestParameters(seedream55, s55Resolved, 'mascot'));
  assert.throws(() => resolveGenerationParameters(seedream55, { aspect_ratio: '16:9' }), /does not support aspect_ratio/i);

  assert.throws(() => resolveGenerationParameters(seedream50Flash, { background: 'transparent' }, false), /does not support background/i);
  assert.doesNotThrow(() => validateGenerationOptions(seedream50Flash, { size: '2K', background: 'transparent' }, true));
  assert.throws(() => assertOpenDesignMediaRequestParameters(seedream50Flash, { size: '2K', background: 'transparent' }, 'sprite', false), /only supported for image_edits/i);

  // 3. Video extended capabilities (supported_output_formats, supports_watermark, supports_return_last_frame)
  const [wan3, wanLimited] = parseOpenDesignMediaCatalog([
    {
      model: 'wan-3.0',
      kind: 'video',
      capabilities: {
        ratios: ['16:9', '9:16'],
        resolutions: ['720p', '1080p'],
        durations: [5, 10],
        max_input_images: 2,
        supported_output_formats: ['mp4', 'mov'],
        supports_watermark: true,
        supports_return_last_frame: true,
      },
    },
    {
      model: 'wan-limited',
      kind: 'video',
      capabilities: {
        ratios: ['16:9'],
        resolutions: ['720p'],
        durations: [5],
        max_input_images: 1,
        supports_watermark: false,
        supports_return_last_frame: false,
      },
    },
  ], 'opendesign');

  const wan3Native = parseAmrNativeParameters('video', wan3.nativeOptions);
  assert.deepEqual(wan3Native.find(p => p.key === 'output_format')?.values, ['mp4']);
  assert.equal(wan3Native.some(p => p.key === 'watermark'), true);
  assert.equal(wan3Native.some(p => p.key === 'return_last_frame'), true);
  assert.doesNotThrow(() => validateGenerationOptions(wan3, { ratio: '16:9', resolution: '720p', duration: 5, output_format: 'mp4', watermark: false, return_last_frame: true }));
  assert.throws(() => validateGenerationOptions(wan3, { output_format: 'mov' }), /Unsupported video output_format "mov"/);
  assert.throws(() => validateGenerationOptions(wan3, { watermark: 'no' }), /Invalid watermark.*expected boolean/);
  assert.throws(() => validateGenerationOptions(wanLimited, { watermark: false }), /does not support parameters\.watermark/);
  assert.throws(() => assertOpenDesignMediaRequestParameters(wanLimited, { return_last_frame: true }, 'wave'), /does not support parameters\.return_last_frame/);

  // 4. Consolidated music duration bounds
  const [music] = parseOpenDesignMediaCatalog([
    { model: 'elevenlabs-music-v2', kind: 'audio_music', capabilities: {} },
  ], 'opendesign');
  const musicDurationField = generationOptions(music)?.fields.find(f => f.key === 'duration');
  assert.equal(musicDurationField?.min, 3);
  assert.equal(musicDurationField?.max, 300);
  assert.throws(() => assertOpenDesignMediaRequestParameters(music, { music_length_ms: 2000 }, 'chill beat'), /between 3000 and 300000/);
  assert.doesNotThrow(() => assertOpenDesignMediaRequestParameters(music, { music_length_ms: 15_000 }, 'chill beat'));

  // 5. MCP compact discovery exposes client-safe nativeParameters when AMR publishes them, and omits them when absent
  const compactFlare = compactModelForDiscovery({ ...flare, generationOptions: generationOptions(flare) }) as any;
  assert.equal(Array.isArray(compactFlare.nativeParameters), true);
  assert.deepEqual(compactFlare.nativeParameters.find((p: any) => p.key === 'output_format')?.values, ['png', 'jpeg', 'webp', 'gif']);
  assert.equal(compactFlare.nativeParameters.some((p: any) => p.key === 'mask_asset_id'), false);
  assert.deepEqual(compactFlare.nativeParameters.find((p: any) => p.key === 'background')?.disallowedFormatsWhen, { transparent: ['jpeg', 'gif'] });

  const compactWan3 = compactModelForDiscovery({ ...wan3, generationOptions: generationOptions(wan3) }) as any;
  assert.deepEqual(compactWan3.nativeParameters.map((p: any) => p.key), ['output_format', 'watermark', 'return_last_frame']);

  const compactMusic = compactModelForDiscovery({ ...music, generationOptions: generationOptions(music) }) as any;
  assert.equal('nativeParameters' in compactMusic, false);
});
