import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildBusinessInstructions,
  buildCloudHostEnvironment,
  buildPilotInstructions,
  BUSINESS_INSTRUCTIONS_MAX_CHARS,
  PILOT_INSTRUCTIONS_MAX_BYTES,
  PILOT_INSTRUCTIONS_VERSION,
  resolveTvAdvancedCapabilities,
  TV_ADVANCED_ACTION_IDS,
  TV_ADVANCED_ACTIONS_ENV,
} from '../../gateway/cloud/pilot/instructions.ts';
import {
  formatTvCanvasSummary,
  formatTvCanvasTurnContext,
  TV_CANVAS_CONTEXT_TAG,
  TV_CANVAS_SUMMARY_MAX_BYTES,
} from '../../gateway/cloud/pilot/tv-canvas-summary.ts';
import { checkSkillsV2, EXPECTED_SKILLS_V2 } from '../../scripts/check-skills-v2.ts';
import { CLOUD_SKILLS, frontMatterValue } from '../../scripts/upload-cloud-skills.ts';
import { runtimeEnv } from '../../shared/runtime-env.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('TV Studio SuperAgent Strategy (L1 / L2 / L3 / L4)', () => {
  it('L1 raises char cap +10% (3600 -> 3960), preserves existing rules verbatim, and adds TV Studio identity + spend discipline', () => {
    assert.equal(BUSINESS_INSTRUCTIONS_MAX_CHARS, 3960);
    const l1 = buildBusinessInstructions();
    assert.ok(l1.length <= BUSINESS_INSTRUCTIONS_MAX_CHARS, `L1 length ${l1.length} > ${BUSINESS_INSTRUCTIONS_MAX_CHARS}`);
    assert.ok(Buffer.byteLength(l1, 'utf8') < 4096, `L1 UTF-8 bytes ${Buffer.byteLength(l1, 'utf8')} >= 4096`);

    // Existing Game/Design/Motion rules preserved
    assert.match(l1, /playable browser games, 16:9 slide decks \(PPT\/slides\), documents, interactive prototypes, posters and store covers, editable Motion videos/);
    assert.match(l1, /Single-player games only/);
    assert.match(l1, /draw in code \+ Web Audio and state coded vs\. generated \(Game\/Design\/Motion\)/);

    // Incremental TV Studio identity + decline fallback + Stage 1 zero-spend / staged quote confirmation
    assert.match(l1, /TV Studio narrative AI video canvases \(short dramas, motion comics, commercial films, music MVs, interactive stories\)/);
    assert.match(l1, /for TV Studio deliver a complete script\/storyboard plan and missing-asset list instead of code-drawn video/);
    assert.match(l1, /TV Studio builds Stage 1 canvases at zero spend and requires human confirmation on staged credit quote cards for paid runs/);

    // No static skill-name routing entry or legacy tool leaks (only `<opendesign_*>` L4 XML tags are allowed in L1)
    assert.equal(l1.includes('`tv`'), false, 'L1 must not hardcode a static routing entry for `tv`');
    assert.doesNotMatch(l1, /\b(?:tv|opentv|openmotion)_[a-z0-9_]+\b/i);
    assert.doesNotMatch(l1, /(?<!<)opendesign_(?:discover|project_|file_|asset_|catalog|studio_action|verify|capability_run|job_|present|publish)/i);
  });

  it('L2 raises combined byte cap +10% (16384 -> 18022), defers version bump, and encodes TV cloud host guardrails', () => {
    assert.equal(PILOT_INSTRUCTIONS_MAX_BYTES, 18022);
    assert.equal(PILOT_INSTRUCTIONS_VERSION, 39, 'PILOT_INSTRUCTIONS_VERSION must remain 39 until final cloud/opentv -> main cutover');

    const defaultFull = buildPilotInstructions();
    const disabledFull = buildPilotInstructions({ tvAdvancedEnv: 'off' });
    const l2 = buildCloudHostEnvironment();

    assert.ok(Buffer.byteLength(defaultFull, 'utf8') < PILOT_INSTRUCTIONS_MAX_BYTES);
    assert.ok(Buffer.byteLength(disabledFull, 'utf8') < PILOT_INSTRUCTIONS_MAX_BYTES);

    // Positive-declarative TV cloud host guidance
    assert.match(l2, /TV Studio projects \(`studio="tv"`\) are cloud-managed/);
    assert.match(l2, /1-hop node neighborhoods/);
    assert.match(l2, /action="canvas_author"/);
    assert.match(l2, /verifier="canvas_audit" \| "interactive_audit"/);
    assert.match(l2, /action="stage_produce"/);
    assert.match(l2, /standalone downloadable media asset requested inside a TV chat.*explicit human confirmation/i);
    assert.match(l2, /never bypassed by auto-allow/i);
    assert.match(l2, /<= 20%.*retake cap/i);
    assert.match(l2, /single standalone reference image or SFX requested inside a TV chat lands in the user's personal asset library/i);
    assert.match(l2, /anti-bot social links \(Douyin, Xiaohongshu, Bilibili, YouTube, TikTok\) cannot be scraped in cloud.*upload a local MP4 file/i);
    assert.match(l2, /direct public MP4 URLs/);

    // Never leak env var names or legacy tool names into prompt text
    assert.equal(defaultFull.includes(TV_ADVANCED_ACTIONS_ENV), false);
    assert.equal(disabledFull.includes(TV_ADVANCED_ACTIONS_ENV), false);
    assert.doesNotMatch(defaultFull, /\b(?:tv|opentv|openmotion)_[a-z0-9_]+\b/i);
    assert.doesNotMatch(disabledFull, /\b(?:tv|opentv|openmotion)_[a-z0-9_]+\b/i);
  });

  it('L2 coupled feature flag OPENDESIGN_TV_ADVANCED_ACTIONS aligns parsing and suppresses disabled manuals', () => {
    assert.equal(TV_ADVANCED_ACTIONS_ENV, 'OPENDESIGN_TV_ADVANCED_ACTIONS');
    assert.deepEqual([...TV_ADVANCED_ACTION_IDS], ['adapt_drama', 'sculta_3d', 'interactive_story']);

    // Default-on values
    for (const raw of [undefined, '', '  ', '1', 'true', 'YES', 'on', 'all']) {
      assert.deepEqual(resolveTvAdvancedCapabilities(raw), {
        adapt_drama: true,
        sculta_3d: true,
        interactive_story: true,
      });
    }

    // All-off values
    for (const raw of ['0', 'false', 'NO', 'off', 'none']) {
      assert.deepEqual(resolveTvAdvancedCapabilities(raw), {
        adapt_drama: false,
        sculta_3d: false,
        interactive_story: false,
      });
    }

    // Selective CSV subset & unknown tokens fail closed
    assert.deepEqual(resolveTvAdvancedCapabilities('adapt_drama, sculta_3d'), {
      adapt_drama: true,
      sculta_3d: true,
      interactive_story: false,
    });
    assert.deepEqual(resolveTvAdvancedCapabilities('unknown_flag'), {
      adapt_drama: false,
      sculta_3d: false,
      interactive_story: false,
    });

    // Disabled flag removes offering & loading of corresponding Tier-3 manuals in L2
    const allDisabledL2 = buildCloudHostEnvironment({ tvAdvancedEnv: '0' });
    assert.match(allDisabledL2, /Disabled advanced TV actions in this deployment:/);
    assert.match(allDisabledL2, /do not offer these workflows or load their reference manuals/i);
    assert.match(allDisabledL2, /references\/drama-adaptation\.md/);
    assert.match(allDisabledL2, /references\/spatial-3d-blocking\.md/);
    assert.match(allDisabledL2, /references\/interactive-drama\.md/);

    // Selective disable excludes only the disabled capability
    const onlyInteractiveDisabled = buildCloudHostEnvironment({ tvAdvancedEnv: 'adapt_drama,sculta_3d' });
    assert.match(onlyInteractiveDisabled, /Active advanced TV actions: `adapt_drama`, `sculta_3d`/);
    assert.match(onlyInteractiveDisabled, /references\/interactive-drama\.md/);
    assert.equal(onlyInteractiveDisabled.includes('references/drama-adaptation.md'), false);
    assert.equal(onlyInteractiveDisabled.includes('references/spatial-3d-blocking.md'), false);

    // Live environment coupling via RuntimeEnv source
    const prior = runtimeEnv.source[TV_ADVANCED_ACTIONS_ENV];
    try {
      runtimeEnv.source[TV_ADVANCED_ACTIONS_ENV] = 'false';
      const envDisabledL2 = buildCloudHostEnvironment();
      assert.match(envDisabledL2, /Disabled advanced TV actions in this deployment:/);
      assert.match(envDisabledL2, /references\/spatial-3d-blocking\.md/);
    } finally {
      if (prior === undefined) delete runtimeEnv.source[TV_ADVANCED_ACTIONS_ENV];
      else runtimeEnv.source[TV_ADVANCED_ACTIONS_ENV] = prior;
    }
  });

  it('L4 compact TV canvas summary stays strictly <= 250 UTF-8 bytes and fails open when absent', () => {
    assert.equal(TV_CANVAS_SUMMARY_MAX_BYTES, 250);

    // Fail-open when no TV canvas is attached or input is empty/invalid
    assert.equal(formatTvCanvasSummary(undefined), undefined);
    assert.equal(formatTvCanvasSummary(null), undefined);
    assert.equal(formatTvCanvasSummary('   '), undefined);
    assert.equal(formatTvCanvasSummary({ projectId: '  ' }), undefined);
    assert.equal(formatTvCanvasTurnContext(undefined), undefined);
    assert.equal(formatTvCanvasTurnContext(null), undefined);

    // Standard compact TV canvas summary matches canonical fields
    const sample = {
      projectId: 'tv-proj-42',
      canvasId: 'canvas-ep1',
      revision: 7,
      aspectRatio: '9:16',
      stage: 'keyframes',
      nodeCount: 14,
      readyCount: 6,
      edgeCount: 18,
      pendingQuoteId: 'q-901',
      activeJobs: 2,
    };
    const summary = formatTvCanvasSummary(sample);
    assert.equal(
      summary,
      'TV project=tv-proj-42 canvas=canvas-ep1 rev=7 9:16 stage=keyframes nodes=14(ready=6) edges=18 quote=q-901 jobs=2',
    );
    assert.ok(Buffer.byteLength(summary!, 'utf8') <= TV_CANVAS_SUMMARY_MAX_BYTES);

    const wrapped = formatTvCanvasTurnContext(sample)!;
    assert.ok(wrapped.startsWith(`<${TV_CANVAS_CONTEXT_TAG}>`));
    assert.ok(wrapped.endsWith(`</${TV_CANVAS_CONTEXT_TAG}>`));
    assert.ok(Buffer.byteLength(wrapped, 'utf8') <= TV_CANVAS_SUMMARY_MAX_BYTES);
    assert.equal(
      wrapped,
      `<${TV_CANVAS_CONTEXT_TAG}>TV project=tv-proj-42 canvas=canvas-ep1 rev=7 9:16 stage=keyframes nodes=14(ready=6) edges=18 quote=q-901 jobs=2</${TV_CANVAS_CONTEXT_TAG}>`,
    );

    // Adversarial long multi-byte CJK, XML chars, NULs, and newlines stay valid UTF-8 and <= 250 bytes
    const adversarial = formatTvCanvasTurnContext({
      projectId: '短剧<&>"\0\n' + '剧'.repeat(120),
      canvasId: '画布-' + '镜'.repeat(80),
      revision: 'rev-99999999999999999999',
      aspectRatio: '9:16',
      stage: 'video_audio_stitch',
      nodeCount: 99,
      readyCount: 42,
      edgeCount: 140,
      pendingQuoteId: 'quote-' + 'q'.repeat(60),
      activeJobs: 5,
    })!;
    assert.ok(Buffer.byteLength(adversarial, 'utf8') <= TV_CANVAS_SUMMARY_MAX_BYTES);
    assert.ok(adversarial.startsWith(`<${TV_CANVAS_CONTEXT_TAG}>`));
    assert.ok(adversarial.endsWith(`</${TV_CANVAS_CONTEXT_TAG}>`));
    assert.equal(adversarial.includes('\0'), false);
    assert.equal(adversarial.includes('\n'), false);
    assert.equal(adversarial.includes('\uFFFD'), false);
    assert.match(adversarial, /&lt;&amp;&gt;/);
  });

  it('L3 registers 9 skills with razor-sharp 3-way orthogonal video routing descriptions <= 450 chars', async () => {
    assert.equal(EXPECTED_SKILLS_V2.length, 9);
    assert.deepEqual([...CLOUD_SKILLS], [...EXPECTED_SKILLS_V2]);
    assert.ok((EXPECTED_SKILLS_V2 as readonly string[]).includes('tv'));

    const [mediaMd, videoMd, tvMd] = await Promise.all([
      readFile(path.join(REPO_ROOT, 'skills-v2/media/SKILL.md'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'skills-v2/video/SKILL.md'), 'utf8'),
      readFile(path.join(REPO_ROOT, 'skills-v2/tv/SKILL.md'), 'utf8'),
    ]);

    const mediaDesc = frontMatterValue(mediaMd, 'description');
    const videoDesc = frontMatterValue(videoMd, 'description');
    const tvDesc = frontMatterValue(tvMd, 'description');

    for (const [name, desc] of [['media', mediaDesc], ['video', videoDesc], ['tv', tvDesc]] as const) {
      assert.ok(desc.length > 0 && desc.length <= 450, `${name} description ${desc.length} chars > 450`);
    }

    // Orthogonal routing boundaries across all three video-adjacent skills
    assert.match(mediaDesc, /standalone single media assets/i);
    assert.match(mediaDesc, /Do NOT trigger for multi-shot narrative AI video canvases \(tv\), code-rendered motion videos \(video\)/i);

    assert.match(videoDesc, /code-rendered editable motion graphics/i);
    assert.match(videoDesc, /kinetic typography, data explainers, UI demos/i);
    assert.match(videoDesc, /Do NOT trigger for multi-shot narrative AI video canvases \(tv\), standalone raw video clips \(media\)/i);

    assert.match(tvDesc, /multi-shot narrative AI video canvases in TV Studio/i);
    assert.match(tvDesc, /short dramas.*motion comics.*commercial.*music MVs.*uploaded game captures.*drama adaptation.*3D white-box spatial blocking.*interactive/i);
    assert.match(tvDesc, /Do NOT trigger for standalone single media clips \(media\) or code-rendered motion graphics \(video\)/i);
  });

  it('L3 skills-v2/tv includes 1 entry + 6 pure-semantic manuals with zero tool/model/desktop leaks and strict spend/asset boundaries', async () => {
    const tvDir = path.join(REPO_ROOT, 'skills-v2/tv');
    const refsDir = path.join(tvDir, 'references');
    const expectedRefs = [
      'casting-and-cinematography.md',
      'commercial-mv-trailer.md',
      'drama-adaptation.md',
      'interactive-drama.md',
      'short-and-comic-drama.md',
      'spatial-3d-blocking.md',
    ];
    const actualRefs = (await readdir(refsDir)).filter(name => !name.startsWith('.')).sort();
    assert.deepEqual(actualRefs, expectedRefs);

    const entry = await readFile(path.join(tvDir, 'SKILL.md'), 'utf8');
    for (const ref of expectedRefs) {
      assert.ok(entry.includes(`(references/${ref})`), `skills-v2/tv/SKILL.md must link references/${ref}`);
    }

    // 4-stage creator spend discipline in entry SKILL.md
    assert.match(entry, /Stage 1 — Direct Canvas & Blueprint Build \(Zero Spend\)/);
    assert.match(entry, /Stage 2 — Checkpoint A: Character Casting & Reference Anchors \(Confirmed Quote Card\)/);
    assert.match(entry, /Stage 3 — Checkpoint B: Shot Keyframes \/ Comic Panels \(Confirmed Quote Card\)/);
    assert.match(entry, /Stage 4 — Checkpoint C: Video Clips, Audio Stems & Final Stitch \(Confirmed Quote Card\)/);
    assert.match(entry, /<= 20%.*retake budget cap/i);

    // Pure-semantic cloud-first purity audit across all 7 markdown files
    const forbiddenLeakRe = /\b(?:opendesign|openmotion|opentv|tv)_[a-z0-9_]+\b|nano-banana|seedream|happywan|magi-2|minimax\/h3|flux-3|kling|seedance|gpt-image|deepseek|qwen|elevenlabs|veed\/lipsync|atlascloud|\bbyok\b|electron|yt-dlp|sculta-3d|sculta-mcp|ScultaStudioModal|fs\.watch|OpenTVProjects|\$[0-9]/i;
    for (const rel of ['SKILL.md', ...expectedRefs.map(r => `references/${r}`)]) {
      const content = await readFile(path.join(tvDir, rel), 'utf8');
      assert.doesNotMatch(content, forbiddenLeakRe, `skills-v2/tv/${rel} leaked forbidden tool/model/desktop token`);
    }

    // Game PV trailer manual explicitly forbids cross-studio auto-mount and relies on uploaded captures
    const commercialMd = await readFile(path.join(refsDir, 'commercial-mv-trailer.md'), 'utf8');
    assert.match(commercialMd, /no cross-studio auto-mount/i);
    assert.match(commercialMd, /user-uploaded gameplay captures/i);

    // Full skills-v2 validator passes end-to-end
    await checkSkillsV2({ quiet: true });
  });
});
