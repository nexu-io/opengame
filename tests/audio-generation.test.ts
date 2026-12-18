import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOpenDesignMediaCatalog, buildOpenDesignMediaRequest, mergeAudioGenerationMetadata } from '../gateway/opendesign.ts';
import {
  audioGenerationSubtitleFiles,
  buildAudioGenerationBody,
  validateAudioGenerationRequest,
} from '../shared/audio-generation.ts';
import {
  assertOpenDesignMediaRequestParameters,
  generationOptions,
} from '../shared/generation-options.ts';
import { capabilitySupportsModel, defaultCapabilities, findCapability } from '../shared/capability-registry.ts';
import { classifyAudioKind } from '../shared/audio-kind.ts';
import { validateInput } from '../shared/phase1-tools.ts';
import { cloudPhase1Tools } from '../shared/cloud-phase1-tools.ts';
import { getKernelTool } from '../shared/opendesign-kernel-tools.ts';

/** Offline copy of the 2026-12-18 public catalog `seed-audio-1.5` row. */
const seedAudioRow = {
  model: 'seed-audio-1.5',
  name: 'Doubao Seed Audio 1.5',
  kind: 'audio_generations',
  capabilities: {
    modes: ['text', 'reference_image', 'reference_audio', 'reference_video', 'separate_audio', 'dubbing_video'],
    max_input_images: 1,
    max_voice_references: 6,
    subtitle_delivery: ['inline', 'task_download'],
  },
  description: 'BytePlus Doubao Seed Audio 1.5 multimodal audio generation model.',
  limits: {},
};

function parsedModel(provider: 'opendesign' | 'account' = 'opendesign') {
  const [model] = parseOpenDesignMediaCatalog([seedAudioRow], provider);
  assert.ok(model, 'expected seed-audio-1.5 in parsed catalog');
  return model;
}

test('catalog parsing lists audio_generations as a distinct audio kind and keeps existing audio mappings', () => {
  for (const provider of ['opendesign', 'account'] as const) {
    const models = parseOpenDesignMediaCatalog([
      seedAudioRow,
      { model: 'elevenlabs-v3', kind: 'audio_speech' },
      { model: 'elevenlabs-music-v2', kind: 'audio_music' },
      { model: 'elevenlabs-sound-v3', kind: 'audio_sound_effects' },
      { model: 'audio-transcription-x', kind: 'audio_transcription' },
    ], provider);
    const seed = models.find(m => m.modelId === 'seed-audio-1.5')!;
    assert.equal(seed.modality, 'audio');
    assert.equal(seed.mode, 'text-to-audio');
    assert.equal(seed.audioKind, 'generation');
    assert.deepEqual(seed.nativeOptions, seedAudioRow.capabilities);
    assert.equal(models.find(m => m.modelId === 'elevenlabs-v3')?.audioKind, 'speech');
    assert.equal(models.find(m => m.modelId === 'elevenlabs-music-v2')?.audioKind, 'music');
    assert.equal(models.find(m => m.modelId === 'elevenlabs-sound-v3')?.audioKind, 'sfx');
    assert.equal(models.some(m => m.modelId === 'audio-transcription-x'), false);
  }
  assert.equal(classifyAudioKind('opendesign:seed-audio-1.5', 'text-to-audio', 'generated'), 'generation');
  assert.equal(classifyAudioKind('account:seed-audio-1.5', undefined, 'generated'), 'generation');
});

test('audio_generations is not matched by the music, SFX or speech capabilities', () => {
  const model = parsedModel();
  const music = findCapability('music', defaultCapabilities)!;
  const sfx = findCapability('sound-effects', defaultCapabilities)!;
  const speech = findCapability('speech', defaultCapabilities)!;
  assert.equal(capabilitySupportsModel(music, model), false);
  assert.equal(capabilitySupportsModel(sfx, model), false);
  assert.equal(capabilitySupportsModel(speech, model), false);
  assert.deepEqual(generationOptions(model)?.fields.map(f => [f.key, f.default, f.choices?.map(c => c.value)]), [
    ['output_format', 'wav', ['wav', 'mp3', 'ogg_opus']],
  ]);
});

test('flat /audio/generations body per mode: text, reference image, reference audio + speakers, reference video', () => {
  const model = parsedModel();
  assert.deepEqual(
    buildAudioGenerationBody(model, 'Welcome to OpenDesign.', {
      output_format: 'mp3',
      audio_config: { speech_rate: 10, loudness_rate: -5, pitch_rate: 2, sample_rate: 24000 },
      include: ['subtitles.srt', 'video_url'],
    }, []),
    {
      model: 'seed-audio-1.5',
      prompt: 'Welcome to OpenDesign.',
      output_format: 'mp3',
      audio_config: { speech_rate: 10, loudness_rate: -5, pitch_rate: 2, sample_rate: 24000 },
      include: ['subtitles.srt', 'video_url'],
    },
  );

  // Unroled image/audio references infer their slot from media type; reference_speakers stay verbatim.
  assert.deepEqual(
    buildAudioGenerationBody(model, 'Describe the image', {}, [
      { assetId: 'ma_img', mimeType: 'image/png' },
    ]),
    { model: 'seed-audio-1.5', prompt: 'Describe the image', reference_image_asset_id: 'ma_img' },
  );
  assert.deepEqual(
    buildAudioGenerationBody(model, 'Say this in two voices', { reference_speakers: ['spk_a', 'spk_b'] }, [
      { assetId: 'ma_audio_1', mimeType: 'audio/mpeg' },
      { assetId: 'ma_audio_2', role: 'reference_audio', mimeType: 'audio/wav' },
    ]),
    {
      model: 'seed-audio-1.5',
      prompt: 'Say this in two voices',
      reference_speakers: ['spk_a', 'spk_b'],
      reference_audio_asset_ids: ['ma_audio_1', 'ma_audio_2'],
    },
  );
  assert.deepEqual(
    buildAudioGenerationBody(model, 'Match this video voice', {}, [
      { assetId: 'ma_video', role: 'reference_video', mimeType: 'video/mp4' },
      { assetId: 'ma_audio', role: 'reference_audio', mimeType: 'audio/mpeg' },
    ]),
    {
      model: 'seed-audio-1.5',
      prompt: 'Match this video voice',
      reference_video_asset_id: 'ma_video',
      reference_audio_asset_ids: ['ma_audio'],
    },
  );
  assert.deepEqual(
    buildAudioGenerationBody(model, 'Separate the vocal', { output_format: 'ogg_opus', audio_config: { sample_rate: 48000 } }, [
      { assetId: 'ma_mix', role: 'separate_audio', mimeType: 'audio/mpeg' },
    ]),
    {
      model: 'seed-audio-1.5',
      prompt: 'Separate the vocal',
      output_format: 'ogg_opus',
      audio_config: { sample_rate: 48000 },
      separate_audio_asset_id: 'ma_mix',
    },
  );
});

test('dubbing mode omits prompt, requires target_language and maps dubbing_video_asset_id', () => {
  const model = parsedModel();
  assert.deepEqual(
    buildAudioGenerationBody(model, '', {
      dubbing_config: { target_language: 'fr', dialogue_enhancement: 'low' },
      include: ['video_url', 'subtitles.srt', 'subtitles_source.srt'],
    }, [
      { assetId: 'ma_talk', role: 'dubbing_video', mimeType: 'video/mp4' },
    ]),
    {
      model: 'seed-audio-1.5',
      dubbing_config: { target_language: 'fr', dialogue_enhancement: 'low' },
      include: ['video_url', 'subtitles.srt', 'subtitles_source.srt'],
      dubbing_video_asset_id: 'ma_talk',
    },
  );
  assert.throws(
    () => buildAudioGenerationBody(model, 'Dub this', { dubbing_config: { target_language: 'fr' } }, [
      { assetId: 'ma_talk', role: 'dubbing_video', mimeType: 'video/mp4' },
    ]),
    /does not accept a prompt/,
  );
  assert.throws(
    () => buildAudioGenerationBody(model, '', {}, [
      { assetId: 'ma_talk', role: 'dubbing_video', mimeType: 'video/mp4' },
    ]),
    /target_language/,
  );
  assert.throws(
    () => buildAudioGenerationBody(model, '', { dubbing_config: { target_language: 'fr' }, audio_config: { speech_rate: 5 } }, [
      { assetId: 'ma_talk', role: 'dubbing_video', mimeType: 'video/mp4' },
    ]),
    /does not accept audio_config\.speech_rate/,
  );
  assert.throws(
    () => buildAudioGenerationBody(model, '', { dubbing_config: { target_language: 'fr' } }, [
      { assetId: 'ma_talk', role: 'dubbing_video', mimeType: 'video/mp4' },
      { assetId: 'ma_audio', role: 'reference_audio', mimeType: 'audio/mpeg' },
    ]),
    /cannot be combined with reference_audio/,
  );
});

test('documented mode exclusions and schema values run as a free preflight', () => {
  const model = parsedModel();
  const expectError = (parameters: Record<string, unknown>, prompt: string, refs: Array<{ role?: string; mimeType?: string }>, pattern: RegExp) => {
    assert.throws(
      () => assertOpenDesignMediaRequestParameters(model, parameters, prompt, refs as never),
      pattern,
    );
  };
  // Prompt required outside dubbing; schema maxLength 12000.
  expectError({}, '', [], /requires a non-empty prompt/);
  expectError({}, 'x'.repeat(12_001), [], /at most 12000/);
  // Unroled video is ambiguous; duplicate singletons and audio/speaker caps.
  expectError({}, 'x', [{ mimeType: 'video/mp4' }], /require an explicit role/);
  expectError({}, 'x', [{ mimeType: 'image/png' }, { mimeType: 'image/png' }], /at most one reference_image/);
  expectError({}, 'x', Array.from({ length: 7 }, () => ({ mimeType: 'audio/mpeg' })), /at most 6 reference_audio/);
  expectError({ reference_speakers: Array.from({ length: 7 }, (_, i) => `spk_${i}`) }, 'x', [], /at most 6 speaker/);
  expectError({ reference_speakers: ['spk_1'] }, 'x', Array.from({ length: 6 }, () => ({ mimeType: 'audio/mpeg' })), /exceed the model's 6 voice references/);
  // Reference image excludes audio/speakers/video; separate audio excludes other media and rates.
  expectError({ reference_speakers: ['spk_1'] }, 'x', [{ mimeType: 'image/png' }], /Reference image cannot be combined with reference_speakers/);
  expectError({ audio_config: { speech_rate: 1 } }, 'x', [{ mimeType: 'audio/mpeg', role: 'separate_audio' }], /Audio separation does not accept audio_config\.speech_rate/);
  expectError({}, 'x', [{ mimeType: 'audio/mpeg', role: 'separate_audio' }, { mimeType: 'audio/mpeg' }], /Audio separation cannot be combined with reference_audio/);
  // Role/media mismatch and video roles are rejected.
  expectError({}, 'x', [{ mimeType: 'audio/mpeg', role: 'reference_image' }], /requires image media/);
  expectError({}, 'x', [{ mimeType: 'image/png', role: 'first_frame' }], /does not accept the "first_frame" reference role/);
  // Schema values.
  expectError({ output_format: 'pcm' }, 'x', [], /"pcm" is not supported/);
  expectError({ output_format: 'ogg_opus', audio_config: { sample_rate: 24000 } }, 'x', [], /requires parameters\.audio_config\.sample_rate 48000/);
  expectError({ include: ['video_url', 'bogus'] }, 'x', [], /Unsupported parameters\.include value/);
  expectError({ include: Array.from({ length: 9 }, () => 'video_url') }, 'x', [], /at most 8 items/);
  expectError({ duration: 5 }, 'x', [], /Unsupported audio generation parameter: duration/);
  expectError({ reference_image_asset_id: 'ma_direct' }, 'x', [], /Use pinned references with roles/);
  expectError({ audio_config: { extra: 1 } }, 'x', [], /Unsupported parameters\.audio_config\.extra/);
  expectError({ audio_config: { speech_rate: 101 } }, 'x', [], /between -50 and 100/);
  expectError({ dubbing_config: { target_language: 'xx' } }, '', [{ mimeType: 'video/mp4', role: 'dubbing_video' }], /target_language must be one of/);
  expectError({ dubbing_config: { target_language: 'fr', glossaries: [{ source: 'a' }], custom_subtitle: { format: 'srt', url: 'https://example.test/a.srt' } } }, '', [{ mimeType: 'video/mp4', role: 'dubbing_video' }], /mutually exclusive/);
  assert.doesNotThrow(() => validateAudioGenerationRequest(model, {
    output_format: 'wav',
    audio_config: { sample_rate: 16000 },
    include: ['subtitles.srt'],
  }, 'Hello'));
});

test('subtitle include parsing keeps only requested subtitle files and deduplicates', () => {
  assert.deepEqual(audioGenerationSubtitleFiles({}), []);
  assert.deepEqual(audioGenerationSubtitleFiles({ include: ['video_url'] }), []);
  assert.deepEqual(
    audioGenerationSubtitleFiles({ include: ['subtitles.srt', 'video_url', 'subtitles.jsonl', 'subtitles.srt'] }),
    ['subtitles.srt', 'subtitles.jsonl'],
  );
  assert.throws(() => audioGenerationSubtitleFiles({ include: 'subtitles.srt' }), /array of include values/);
});

test('buildOpenDesignMediaRequest routes audio generation flat to /audio/generations without a parameters wrapper', () => {
  const model = parsedModel();
  const request = buildOpenDesignMediaRequest(
    { modality: 'audio', model, prompt: 'Welcome', references: [{ mimeType: 'audio/mpeg', role: 'reference_audio' }] },
    { output_format: 'wav', reference_speakers: ['spk_1'] },
    ['ma_audio'],
  );
  assert.equal(request.endpoint, '/audio/generations');
  assert.deepEqual(request.payload, {
    model: 'seed-audio-1.5',
    prompt: 'Welcome',
    output_format: 'wav',
    reference_speakers: ['spk_1'],
    reference_audio_asset_ids: ['ma_audio'],
  });
});

test('MCP Cloud and Kernel schemas accept audio-generation reference roles', () => {
  const reference = {
    assetId: '00000000-0000-4000-8000-000000000001',
    versionId: '00000000-0000-4000-8000-000000000002',
    role: 'dubbing_video',
  };
  const cloudTool = cloudPhase1Tools().find(tool => tool.name === 'openmotion_assets_use');
  assert.ok(cloudTool);
  assert.doesNotThrow(() => validateInput(cloudTool.inputSchema, {
    action: 'generate',
    requestId: 'seed-audio-cloud-1',
    model: 'opendesign:seed-audio-1.5',
    modality: 'audio',
    mode: 'text-to-audio',
    references: [reference],
  }));
  const kernelTool = getKernelTool('opendesign_capability_run');
  assert.ok(kernelTool);
  assert.doesNotThrow(() => validateInput(kernelTool.inputSchema, {
    requestId: 'seed-audio-kernel-1',
    model: 'seed-audio-1.5',
    modality: 'audio',
    mode: 'text-to-audio',
    references: [reference],
  }));
});

test('dubbing_config requires target_language and allows schema extensions while non-media refs are rejected', () => {
  const model = parsedModel();
  const expectError = (parameters: Record<string, unknown>, prompt: string, refs: Array<{ role?: string; mimeType?: string; modality?: string }>, pattern: RegExp) => {
    assert.throws(() => validateAudioGenerationRequest(model, parameters, prompt, refs as never), pattern);
  };
  expectError({ dubbing_config: { dialogue_enhancement: 'high' } }, 'Hello', [], /target_language is required/);
  const body = buildAudioGenerationBody(
    model,
    '',
    { dubbing_config: { target_language: 'fr', future_option: true } },
    [{ assetId: 'ma_video', mimeType: 'video/mp4', role: 'dubbing_video' }],
  );
  assert.deepEqual(body.dubbing_config, { target_language: 'fr', future_option: true });
  expectError({}, 'x', [{ modality: '3d', role: 'reference_image' } as never], /cannot use 3d media/);
  expectError({}, 'x', [{ mimeType: 'model/gltf-binary', role: 'reference_image' }], /cannot use model\/gltf-binary media/);
  expectError({}, 'x', [{ mimeType: 'image/png', role: 'bogus' } as never], /Unsupported audio generation reference role/);
});

test('subtitle metadata overflow keeps inline provider subtitles and missing files within the result cap', () => {
  const raw = { subtitles: [{ text: 'a'.repeat(1_999_900) }] };
  const merged = mergeAudioGenerationMetadata(raw, {
    subtitleFiles: [],
    missingSubtitles: ['subtitles.srt', 'subtitles.jsonl', 'subtitles_source.srt', 'subtitles_source.jsonl'],
  });
  assert.ok(merged);
  assert.ok(Array.isArray(merged.subtitles), 'inline subtitles must be preserved');
  assert.equal((merged.subtitles as unknown[]).length, 1);
  assert.deepEqual(merged.missingSubtitles, ['subtitles.srt', 'subtitles.jsonl', 'subtitles_source.srt', 'subtitles_source.jsonl']);
  assert.ok(JSON.stringify(merged).length <= 2_000_000, 'merged metadata must stay within the 2 MB cap');
});
