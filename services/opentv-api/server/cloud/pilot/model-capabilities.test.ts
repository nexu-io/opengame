import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  adaptImageBodyFromAmrProfileError,
  extractCloudModelCapabilities,
  parseAmrUnsupportedProfileError,
  pickBestImageOutputProfile,
  resolveCloudImageOutput,
  resolveCloudVideoAudioParam,
  resolveCloudVideoDuration,
  resolveCloudVideoResolution,
} from './model-capabilities.ts';
import { prepareMediaEstimateSpec, type CloudCatalogModelEntry } from './media.ts';
import { planSteps } from '../workers/gen/plan.ts';

describe('Dynamic AMR model capability extraction & parameter adaptation', () => {
  it('extracts structured { values, default } capabilities and nested image outputProfiles from AMR rows', () => {
    const imgCaps = extractCloudModelCapabilities({
      model: 'future-image-v9',
      kind: 'image',
      capabilities: {
        edits: true,
        max_input_images: 4,
        profiles: {
          generations: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '2K' },
              { aspect_ratio: '9:16', resolution: '2K' },
              { aspect_ratio: '16:9', resolution: '2K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '2K' },
          },
          edits: {
            profiles: [
              { aspect_ratio: '1:1', resolution: '2K' },
              { aspect_ratio: '3:4', resolution: '2K' },
            ],
            default: { aspect_ratio: '1:1', resolution: '2K' },
          },
        },
      },
    });
    assert.deepEqual(imgCaps.resolutions, ['2K']);
    assert.equal(imgCaps.defaultResolution, '2K');
    assert.deepEqual(imgCaps.aspectRatios, ['1:1', '9:16', '16:9', '3:4']);
    assert.equal(imgCaps.edits, true);
    assert.equal(imgCaps.maxInputImages, 4);
    assert.equal(imgCaps.outputProfiles?.generations?.profiles.length, 3);
    assert.equal(imgCaps.outputProfiles?.edits?.profiles.length, 2);

    const vidCaps = extractCloudModelCapabilities({
      model: 'future-video-v9',
      kind: 'video',
      capabilities: {
        ratios: { values: ['16:9', '9:16'], default: '16:9' },
        resolutions: { values: ['480p', '1080p'], default: '480p' },
        durations: { values: [5, 10], default: 5 },
        audio: { values: ['on'], default: 'on' },
      },
    });
    assert.deepEqual(vidCaps.resolutions, ['480p', '1080p']);
    assert.equal(vidCaps.defaultResolution, '480p');
    assert.deepEqual(vidCaps.durations, [5, 10]);
    assert.equal(vidCaps.defaultDuration, 5);
    assert.deepEqual(vidCaps.aspectRatios, ['16:9', '9:16']);
    assert.deepEqual(vidCaps.audio, { values: ['on'], default: 'on' });
  });

  it('picks published image output profiles dynamically (2K-only models & nearest vertical aspect ratio)', () => {
    const twoKOnlyProfiles = [
      { aspect_ratio: '1:1', resolution: '2K' },
      { aspect_ratio: '9:16', resolution: '2K' },
      { aspect_ratio: '16:9', resolution: '2K' },
    ];
    // Requested 9:16 with default/missing resolution -> automatically selects published 2K
    assert.deepEqual(
      pickBestImageOutputProfile('9:16', '1K', twoKOnlyProfiles),
      { aspect_ratio: '9:16', resolution: '2K' },
    );

    const noNineSixteenProfiles = [
      { aspect_ratio: '1:1', resolution: '1K' },
      { aspect_ratio: '4:3', resolution: '1K' },
      { aspect_ratio: '3:4', resolution: '1K' },
      { aspect_ratio: '2:3', resolution: '1K' },
      { aspect_ratio: '3:2', resolution: '1K' },
    ];
    // Requested 9:16 (0.5625) -> snaps to closest vertical orientation 2:3 (0.6667), never landscape 3:2
    assert.deepEqual(
      pickBestImageOutputProfile('9:16', '1K', noNineSixteenProfiles),
      { aspect_ratio: '2:3', resolution: '1K' },
    );
    // Requested 16:9 (1.778) -> snaps to closest landscape orientation 3:2 (1.5)
    assert.deepEqual(
      pickBestImageOutputProfile('16:9', '1K', noNineSixteenProfiles),
      { aspect_ratio: '3:2', resolution: '1K' },
    );
  });

  it('parses AMR synchronous 400 unpublished output profile error and adapts request body pre-billing', () => {
    const errText =
      'unpublished output profile ({ aspect_ratio: "9:16", resolution: "1K" }) for model; supported { aspect_ratio, resolution } profiles: { aspect_ratio: "1:1", resolution: "2K" }, { aspect_ratio: "4:3", resolution: "2K" }, { aspect_ratio: "3:4", resolution: "2K" }, { aspect_ratio: "9:16", resolution: "2K" }';
    const parsed = parseAmrUnsupportedProfileError(errText);
    assert.equal(parsed.length, 4);

    const originalBody = JSON.stringify({
      model: 'dynamic-model-x',
      prompt: 'rain alley',
      output: { aspect_ratio: '9:16', resolution: '1K' },
    });
    const adapted = adaptImageBodyFromAmrProfileError(originalBody, errText);
    assert.ok(adapted);
    assert.deepEqual(JSON.parse(adapted!).output, { aspect_ratio: '9:16', resolution: '2K' });

    // Non-profile errors return null
    assert.equal(adaptImageBodyFromAmrProfileError(originalBody, 'prompt too long'), null);
  });

  it('dynamically adapts planSteps and prepareMediaEstimateSpec from live catalog without hardcoded model lists', () => {
    const dynamicCatalog: CloudCatalogModelEntry[] = [
      {
        id: 'opendesign:custom-2k-img',
        name: 'Custom 2K Img',
        displayName: 'Custom 2K Img',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'image',
        categories: ['IMAGE'],
        description: '',
        supportedModes: ['text-to-image'],
        capabilities: extractCloudModelCapabilities({
          capabilities: {
            profiles: {
              generations: {
                profiles: [
                  { aspect_ratio: '1:1', resolution: '2K' },
                  { aspect_ratio: '9:16', resolution: '2K' },
                ],
                default: { aspect_ratio: '1:1', resolution: '2K' },
              },
            },
          },
        }),
        source: 'live',
      },
      {
        id: 'opendesign:custom-480p-vid',
        name: 'Custom 480p Vid',
        displayName: 'Custom 480p Vid',
        providerId: 'opendesign-account',
        providerKind: 'opendesign-account',
        modality: 'video',
        categories: ['VIDEO'],
        description: '',
        supportedModes: ['text-to-video'],
        capabilities: extractCloudModelCapabilities({
          capabilities: {
            resolutions: { values: ['480p', '1080p'], default: '480p' },
            durations: { values: [5, 10], default: 5 },
            audio: { values: ['on'], default: 'on' },
          },
        }),
        source: 'live',
      },
    ];

    // 1. Estimate dynamically picks 2K for custom-2k-img and 480p for custom-480p-vid
    const imgEst = prepareMediaEstimateSpec(
      { model: 'custom-2k-img', nodeType: 'image', aspectRatio: '9:16' },
      process.env,
      dynamicCatalog[0],
    );
    assert.equal(imgEst.amrBody?.resolution, '2K');
    assert.equal(imgEst.amrBody?.size, '2K');

    const vidEst = prepareMediaEstimateSpec(
      { model: 'custom-480p-vid', nodeType: 'video', aspectRatio: '16:9', durationSec: 4 },
      process.env,
      dynamicCatalog[1],
    );
    assert.equal(vidEst.amrBody?.resolution, '480p');
    assert.equal(vidEst.amrBody?.duration, 5);

    // 2. planSteps dynamically adapts both image output profile and video duration/resolution/audio
    const steps = planSteps(
      {
        nodes: [
          {
            id: 'img-1',
            type: 'image',
            position: { x: 0, y: 0 },
            data: { model: 'custom-2k-img', aspectRatio: '9:16', prompt: 'neon alley' },
          } as never,
          {
            id: 'vid-1',
            type: 'video',
            position: { x: 200, y: 0 },
            data: {
              model: 'custom-480p-vid',
              aspectRatio: '9:16',
              resolution: '720p',
              durationSec: 4,
              generateAudio: false,
              prompt: 'dolly in',
            },
          } as never,
        ],
        edges: [],
      },
      undefined,
      dynamicCatalog,
    );
    const imgBody = JSON.parse(steps[0].body);
    assert.deepEqual(imgBody.output, { aspect_ratio: '9:16', resolution: '2K' });
    const vidBody = JSON.parse(steps[1].body);
    assert.equal(vidBody.resolution, '480p');
    assert.equal(vidBody.duration, 5);
    assert.equal(vidBody.generate_audio, undefined); // 'off' not in audio.values ['on']

    // Direct helper sanity checks
    assert.equal(resolveCloudVideoResolution(undefined, dynamicCatalog[1].capabilities, '720p'), '480p');
    assert.equal(resolveCloudVideoDuration(8, dynamicCatalog[1].capabilities), 10);
    assert.deepEqual(resolveCloudVideoAudioParam(false, dynamicCatalog[1].capabilities), { handled: true, value: undefined });
    assert.deepEqual(
      resolveCloudImageOutput('9:16', undefined, dynamicCatalog[0].capabilities, false),
      { aspect_ratio: '9:16', resolution: '2K' },
    );
  });
});
