import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';
import type {
  TvCanvasGraphDocument,
  TvInternalInteractiveStoryGraph,
} from '../../packages/opentv-contracts/index.ts';
import { runTvCanvasAudit, runTvInteractiveAudit } from '../../src/mcp/pilot-tv-verifiers.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');

describe('TV Studio Deterministic Read-Only Verifiers', () => {
  it('canvas_audit passes a clean multi-shot canvas graph with zero errors', () => {
    const cleanGraph: TvCanvasGraphDocument = {
      aspectRatio: '9:16',
      maxDurationSec: 20,
      consistencyLock: { characterSheetNodeId: 'img-cast' },
      nodes: [
        { id: 'script-1', type: 'script', data: { label: 'Beat 1', prompt: 'Hero steps into neon rain' } },
        { id: 'img-cast', type: 'image', data: { label: 'Character Sheet', prompt: 'Turnaround', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'img-kf1', type: 'image', data: { label: 'Shot 1 KF', mode: 'image-to-image', prompt: 'Wide alley', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { label: 'Shot 1', mode: 'image-to-video', prompt: 'Push in', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
        { id: 'aud-1', type: 'audio', data: { label: 'VO 1', dialogueText: 'Watch the rooftops.', model: 'minimax-speech-02' } },
        { id: 'ed-1', type: 'editor', data: { label: 'Final Stitch', aspectRatio: '9:16' } },
      ],
      edges: [
        { id: 'e1', source: 'script-1', target: 'img-kf1' },
        { id: 'e2', source: 'img-cast', target: 'img-kf1', targetHandle: 'reference' },
        { id: 'e3', source: 'img-kf1', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e4', source: 'vid-1', target: 'ed-1' },
        { id: 'e5', source: 'aud-1', target: 'ed-1' },
      ],
    };

    const report = runTvCanvasAudit(cleanGraph);
    assert.equal(report.passed, true, JSON.stringify(report.issues));
    assert.equal(report.stats.errorCount, 0);
    assert.equal(report.stats.totalVideoDurationSec, 5);
  });

  it('canvas_audit catches dangling edges, broken node refs, missing media inputs, model/mode mismatch, aspect drift, and duration budget violations', () => {
    const brokenGraph: TvCanvasGraphDocument = {
      aspectRatio: '9:16',
      maxDurationSec: 15,
      consistencyLock: { characterSheetNodeId: 'missing-cast-node' },
      nodes: [
        {
          id: 'dir-1',
          type: 'director',
          data: { scriptShots: [{ imageNodeId: 'missing-shot-img' }] },
        },
        {
          id: 'img-i2i-orphan',
          type: 'image',
          data: { mode: 'image-to-image', prompt: 'edit', aspectRatio: '16:9', model: 'happywan-i2v' },
        },
        {
          id: 'vid-i2v-missing',
          type: 'video',
          data: { mode: 'image-to-video', prompt: 'run', aspectRatio: '9:16', durationSec: 10, model: 'nano-banana-3' },
        },
        {
          id: 'vid-lipsync-broken',
          type: 'video',
          data: { mode: 'lipsync', aspectRatio: '9:16', durationSec: 10, model: 'kling-2.1' },
        },
        {
          id: 'ed-empty',
          type: 'editor',
          data: { aspectRatio: '9:16' },
        },
      ],
      edges: [
        { id: 'e-dangling', source: 'ghost-source', target: 'vid-i2v-missing' },
        { id: 'e-self', source: 'dir-1', target: 'dir-1' },
      ],
    };

    const report = runTvCanvasAudit(brokenGraph);
    assert.equal(report.passed, false);
    const codes = new Set(report.issues.map(i => i.code));
    assert.ok(codes.has('dangling_edge_source'), 'must catch dangling edge');
    assert.ok(codes.has('self_loop_edge'), 'must catch self-loop edge');
    assert.ok(codes.has('broken_node_ref'), 'must catch broken consistencyLock / scriptShots node refs');
    assert.ok(codes.has('missing_reference_media'), 'must catch missing reference media inputs');
    assert.ok(codes.has('model_mode_incompatible'), 'must catch model/mode/modality mismatch');
    assert.ok(codes.has('aspect_ratio_drift'), 'must catch aspect ratio drift');
    assert.ok(codes.has('duration_budget_exceeded'), 'must catch total duration budget overflow (20s > 15s)');
  });

  it('canvas_audit treats legacy image-edit as edit mode with canonical image-to-image fixHint and requires canonical last_frame on first-last-frame', () => {
    // 1. Legacy image-edit without ref image must flag BOTH missing_reference_media and non_canonical_mode with image-to-image fixHint
    const legacyImageEditReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'img-legacy-edit', type: 'image', data: { mode: 'image-edit', prompt: 'Restyle hero', aspectRatio: '9:16', model: 'nano-banana-3' } },
      ],
      edges: [],
    });
    assert.equal(legacyImageEditReport.passed, false);
    const missingRefIssue = legacyImageEditReport.issues.find(i => i.code === 'missing_reference_media' && i.nodeId === 'img-legacy-edit');
    const modeIssue = legacyImageEditReport.issues.find(i => i.code === 'non_canonical_mode' && i.nodeId === 'img-legacy-edit');
    assert.ok(missingRefIssue, 'image-edit without reference must flag missing_reference_media instead of falling through to text-to-image');
    assert.ok(modeIssue, 'image-edit must flag non_canonical_mode');
    assert.match(modeIssue.fixHint, /image-to-image/);

    // 2. first-last-frame with legacy end_frame handle must fail with fixHint recommending last_frame
    const legacyEndFrameReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'kf-start', type: 'image', data: { prompt: 'Start pose', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'kf-end', type: 'image', data: { prompt: 'End pose', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'vid-flf', type: 'video', data: { mode: 'first-last-frame', prompt: 'Jump cut', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-first', source: 'kf-start', target: 'vid-flf', targetHandle: 'first_frame' },
        { id: 'e-end', source: 'kf-end', target: 'vid-flf', targetHandle: 'end_frame' },
      ],
    });
    assert.equal(legacyEndFrameReport.passed, false);
    const handleIssue = legacyEndFrameReport.issues.find(i => i.code === 'invalid_target_handle' && i.nodeId === 'vid-flf');
    assert.ok(handleIssue, 'end_frame handle on first-last-frame must be flagged');
    assert.match(handleIssue.fixHint, /last_frame/);

    // 3. Canonical first_frame + last_frame passes cleanly
    const canonicalFlfReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'kf-start', type: 'image', data: { prompt: 'Start pose', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'kf-end', type: 'image', data: { prompt: 'End pose', aspectRatio: '9:16', model: 'nano-banana-3' } },
        { id: 'vid-flf', type: 'video', data: { mode: 'first-last-frame', prompt: 'Jump cut', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-first', source: 'kf-start', target: 'vid-flf', targetHandle: 'first_frame' },
        { id: 'e-last', source: 'kf-end', target: 'vid-flf', targetHandle: 'last_frame' },
      ],
    });
    assert.equal(canonicalFlfReport.passed, true, JSON.stringify(canonicalFlfReport.issues));
  });

  it('canvas_audit blocks unlinked turnaround -> keyframe graphs, accepts landscape turnarounds wired to portrait keyframes, and prevents false video frame+reference conflicts', async () => {
    // 1. Character turnaround exists (even with consistencyLock set and director edge), but keyframes lack ref edges -> error
    const unlinkedReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      consistencyLock: { characterSheetNodeId: 'char-linye' },
      nodes: [
        { id: 'dir-1', type: 'director', data: { label: 'AI Director', prompt: 'Neon rooftop chase' } },
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Character turnaround reference sheet', model: 'nano-banana-3' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1 KF', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Lin Ye on rooftop', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { label: 'Shot 1', mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, prompt: 'Slow push in', model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-char-dir', source: 'char-linye', target: 'dir-1', sourceHandle: 'out_image', targetHandle: 'ref_image' },
        { id: 'e-dir-kf', source: 'dir-1', target: 'kf-1' },
        { id: 'e-kf-vid', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(unlinkedReport.passed, false);
    const unlinkedIssue = unlinkedReport.issues.find(i => i.code === 'unlinked_character_reference' && i.nodeId === 'kf-1');
    assert.ok(unlinkedIssue, `expected unlinked_character_reference on kf-1, got ${JSON.stringify(unlinkedReport.issues)}`);
    assert.equal(unlinkedIssue.severity, 'error');
    assert.match(unlinkedIssue.fixHint, /ref_image/);
    assert.match(unlinkedIssue.fixHint, /image-to-image/);
    assert.equal(
      unlinkedReport.issues.some(i => i.code === 'aspect_ratio_drift' && i.nodeId === 'char-linye'),
      false,
      '16:9 turnaround sheet must not falsely fail aspect_ratio_drift in a 9:16 canvas',
    );
    assert.equal(
      unlinkedReport.issues.some(i => i.code === 'frame_reference_conflict'),
      false,
      'first-frame-only video node must not report frame_reference_conflict',
    );

    // 2. Properly wired turnaround (16:9) -> keyframe (9:16, image-to-image) -> first-frame video (9:16, image-to-video) passes cleanly
    const wiredReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Character turnaround reference sheet', model: 'nano-banana-3' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1 KF', mode: 'image-to-image', aspectRatio: '9:16', prompt: 'Lin Ye on rooftop', model: 'google/nano-banana-3/edit' } },
        { id: 'vid-1', type: 'video', data: { label: 'Shot 1', mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, prompt: 'Slow push in', model: 'happywan-i2v' } },
        { id: 'ed-1', type: 'editor', data: { label: 'Final Cut', aspectRatio: '9:16' } },
      ],
      edges: [
        { id: 'e-char-kf', source: 'char-linye', target: 'kf-1', sourceHandle: 'out_image', targetHandle: 'ref_image' },
        { id: 'e-kf-vid', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e-vid-ed', source: 'vid-1', target: 'ed-1' },
      ],
    });
    assert.equal(wiredReport.passed, true, JSON.stringify(wiredReport.issues));
    assert.equal(wiredReport.stats.errorCount, 0);
    assert.equal(wiredReport.stats.warningCount, 0);

    // 3. Text-only /text-to-image model wired with ref_image is rejected, and video mixing first_frame + ref_image triggers frame_reference_conflict
    const conflictReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround', model: 'google/nano-banana-3/text-to-image' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1 KF', mode: 'image-to-image', aspectRatio: '9:16', prompt: 'Rooftop', model: 'google/nano-banana-3/text-to-image' } },
        { id: 'vid-1', type: 'video', data: { label: 'Shot 1', mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, prompt: 'Push in', model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-char-kf', source: 'char-linye', target: 'kf-1', targetHandle: 'ref_image' },
        { id: 'e-kf-vid', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e-char-vid', source: 'char-linye', target: 'vid-1', targetHandle: 'ref_image' },
      ],
    });
    assert.equal(conflictReport.passed, false);
    assert.ok(conflictReport.issues.some(i => i.code === 'model_mode_incompatible' && i.nodeId === 'kf-1'));
    assert.ok(conflictReport.issues.some(i => i.code === 'frame_reference_conflict' && i.nodeId === 'vid-1'));

    // 4. Multi-character: orphan turnaround blocks when unlinked keyframe exists; all turnarounds wired + characterless establishing shot warns without failing
    const orphanCastReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-a', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround A', model: 'nano-banana-3' } },
        { id: 'char-b', type: 'image', data: { label: '角色三视图 · 苏晚', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround B', model: 'nano-banana-3' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1', mode: 'image-to-image', aspectRatio: '9:16', prompt: 'Lin Ye solo', model: 'nano-banana-3' } },
        { id: 'kf-2', type: 'image', data: { label: 'Shot 2', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Su Wan solo', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
        { id: 'vid-2', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-a-1', source: 'char-a', target: 'kf-1', targetHandle: 'ref_image' },
        { id: 'e-1-v1', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e-2-v2', source: 'kf-2', target: 'vid-2', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(orphanCastReport.passed, false);
    assert.ok(orphanCastReport.issues.some(i => i.code === 'unlinked_character_reference' && i.nodeId === 'char-b'));

    const establishingWarnReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-a', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround A', model: 'nano-banana-3' } },
        { id: 'char-b', type: 'image', data: { label: '角色三视图 · 苏晚', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround B', model: 'nano-banana-3' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1', mode: 'image-to-image', aspectRatio: '9:16', prompt: 'Lin Ye solo', model: 'nano-banana-3' } },
        { id: 'kf-2', type: 'image', data: { label: 'Shot 2', mode: 'image-to-image', aspectRatio: '9:16', prompt: 'Su Wan solo', model: 'nano-banana-3' } },
        { id: 'kf-3', type: 'image', data: { label: 'Shot 3 Skyline', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Empty neon skyline', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
        { id: 'vid-2', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
        { id: 'vid-3', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-a-1', source: 'char-a', target: 'kf-1', targetHandle: 'ref_image' },
        { id: 'e-b-2', source: 'char-b', target: 'kf-2', targetHandle: 'ref_image' },
        { id: 'e-1-v1', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e-2-v2', source: 'kf-2', target: 'vid-2', targetHandle: 'first_frame' },
        { id: 'e-3-v3', source: 'kf-3', target: 'vid-3', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(establishingWarnReport.passed, true, JSON.stringify(establishingWarnReport.issues));
    assert.equal(establishingWarnReport.stats.errorCount, 0);
    assert.ok(establishingWarnReport.issues.some(i => i.code === 'keyframe_missing_character_ref' && i.severity === 'warning' && i.nodeId === 'kf-3'));

    // 4b. Keyframe wired with ref_image but still left in explicit text-to-image mode (even with generic model) must fail
    const t2iModeWithRefReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround', model: 'nano-banana-3' } },
        { id: 'kf-1', type: 'image', data: { label: 'Shot 1', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Lin Ye on roof', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { label: 'Vid 1', mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-char-kf', source: 'char-linye', target: 'kf-1', targetHandle: 'ref_image' },
        { id: 'e-kf-vid', source: 'kf-1', target: 'vid-1', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(t2iModeWithRefReport.passed, false);
    const t2iModeIssue = t2iModeWithRefReport.issues.find(i => i.code === 'model_mode_incompatible' && i.nodeId === 'kf-1');
    assert.ok(t2iModeIssue, `expected model_mode_incompatible on kf-1, got ${JSON.stringify(t2iModeWithRefReport.issues)}`);
    assert.match(t2iModeIssue.fixHint, /image-to-image/);

    // 4c. Shot keyframes whose ID contains "char" (e.g. shot-1-char-reveal, kf-char-1) must NOT be misclassified as turnaround sheets
    const shotCharIdReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'shot-1-char-reveal', type: 'image', data: { label: 'Shot 1 Hero Reveal', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Hero steps into rain', model: 'nano-banana-3' } },
        { id: 'shot-2-alley', type: 'image', data: { label: 'Shot 2 Alley', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Empty alley', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
        { id: 'vid-2', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e1', source: 'shot-1-char-reveal', target: 'vid-1', targetHandle: 'first_frame' },
        { id: 'e2', source: 'shot-2-alley', target: 'vid-2', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(shotCharIdReport.passed, true, `shot-1-char-reveal must not trigger false unlinked_character_reference: ${JSON.stringify(shotCharIdReport.issues)}`);

    // And when a real unlinked turnaround exists, kf-char-1 must still be flagged as an unlinked keyframe
    const kfCharIdUnlinkedReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround', model: 'nano-banana-3' } },
        { id: 'kf-char-1', type: 'image', data: { label: 'Shot 1 Close-up', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Lin Ye close-up', model: 'nano-banana-3' } },
        { id: 'vid-1', type: 'video', data: { mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e1', source: 'kf-char-1', target: 'vid-1', targetHandle: 'first_frame' },
      ],
    });
    assert.equal(kfCharIdUnlinkedReport.passed, false);
    assert.ok(
      kfCharIdUnlinkedReport.issues.some(i => i.code === 'unlinked_character_reference' && i.nodeId === 'kf-char-1'),
      `expected unlinked_character_reference on kf-char-1, got ${JSON.stringify(kfCharIdUnlinkedReport.issues)}`,
    );

    // 4d. Plain scene/reference images wired via ref_image into a reference-to-video node must NOT be treated as unlinked keyframes
    const ref2vSceneReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'script-1', type: 'script', data: { label: 'Script', prompt: 'Lin Ye walks in neon alley' } },
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround', model: 'nano-banana-3' } },
        { id: 'scene-alley', type: 'image', data: { label: '霓虹雨巷参考', mode: 'text-to-image', aspectRatio: '9:16', prompt: 'Rainy neon alley backdrop', model: 'nano-banana-3' } },
        { id: 'vid-ref2v', type: 'video', data: { label: 'Shot 1 Ref2V', mode: 'reference-to-video', aspectRatio: '9:16', durationSec: 5, prompt: 'Lin Ye walks down rainy alley', model: 'magi-2' } },
        { id: 'ed-1', type: 'editor', data: { label: 'Final Cut', aspectRatio: '9:16' } },
      ],
      edges: [
        { id: 'e-script-scene', source: 'script-1', target: 'scene-alley' },
        { id: 'e-char-v', source: 'char-linye', target: 'vid-ref2v', targetHandle: 'ref_image' },
        { id: 'e-scene-v', source: 'scene-alley', target: 'vid-ref2v', targetHandle: 'ref_image' },
        { id: 'e-v-ed', source: 'vid-ref2v', target: 'ed-1' },
      ],
    });
    assert.equal(ref2vSceneReport.passed, true, `ref2v scene ref must not trigger false unlinked_character_reference: ${JSON.stringify(ref2vSceneReport.issues)}`);
    assert.equal(ref2vSceneReport.stats.errorCount, 0);

    // 4e. Video in image-to-video mode with ONLY a ref_image edge (no first_frame) must fail audit
    const refOnlyI2vReport = runTvCanvasAudit({
      aspectRatio: '9:16',
      nodes: [
        { id: 'char-linye', type: 'image', data: { label: '角色三视图 · 林夜', role: 'character', aspectRatio: '16:9', prompt: 'Turnaround', model: 'nano-banana-3' } },
        { id: 'vid-i2v-refonly', type: 'video', data: { label: 'Shot 1 I2V', mode: 'image-to-video', aspectRatio: '9:16', durationSec: 5, prompt: 'Push in', model: 'happywan-i2v' } },
      ],
      edges: [
        { id: 'e-char-v', source: 'char-linye', target: 'vid-i2v-refonly', targetHandle: 'ref_image' },
      ],
    });
    assert.equal(refOnlyI2vReport.passed, false);
    assert.ok(
      refOnlyI2vReport.issues.some(i => i.code === 'missing_reference_media' && i.nodeId === 'vid-i2v-refonly'),
      `expected missing_reference_media on ref-only image-to-video node, got ${JSON.stringify(refOnlyI2vReport.issues)}`,
    );
    assert.ok(
      refOnlyI2vReport.issues.some(i => i.code === 'frame_reference_conflict' && i.nodeId === 'vid-i2v-refonly'),
      `expected frame_reference_conflict on ref-only image-to-video node, got ${JSON.stringify(refOnlyI2vReport.issues)}`,
    );

    // 5. Built-in short drama & motion comic templates wire lead turnaround -> keyframe cleanly and pass canvas_audit
    for (const rel of [
      'packages/opentv-studio/templates/workflows/tpl-short-drama-9x16/template.json',
      'packages/opentv-studio/templates/workflows/tpl-comic-changan-16x9/template.json',
    ]) {
      const tpl = JSON.parse(await readFile(path.join(REPO_ROOT, rel), 'utf8')) as TvCanvasGraphDocument;
      const report = runTvCanvasAudit(tpl);
      assert.equal(report.passed, true, `${rel} failed canvas_audit: ${JSON.stringify(report.issues)}`);
      assert.equal(report.stats.errorCount, 0, `${rel} errorCount`);
      assert.equal(report.stats.warningCount, 0, `${rel} warningCount`);
      assert.ok(
        tpl.nodes.some(n => n.type === 'image' && n.data?.role === 'character'),
        `${rel} must include a lead character turnaround node`,
      );
      assert.ok(
        tpl.edges.some(e => e.targetHandle === 'ref_image'),
        `${rel} must explicitly wire turnaround -> keyframe via ref_image`,
      );
    }
  });

  it('interactive_audit passes a clean branching story with multiple reachable endings', () => {
    const cleanStory: TvInternalInteractiveStoryGraph = {
      id: 'story-clean',
      projectId: 'tv-1',
      title: 'Midnight Crossing',
      startNodeId: 'intro',
      nodes: [
        {
          id: 'intro',
          role: 'start',
          choices: [
            { id: 'c-left', label: 'Take bridge', targetNodeId: 'bridge' },
            { id: 'c-right', label: 'Take subway', targetNodeId: 'subway' },
          ],
        },
        { id: 'bridge', role: 'main', nextNodeId: 'end-good' },
        { id: 'subway', role: 'main', nextNodeId: 'end-secret' },
        { id: 'end-good', role: 'ending', ending: { id: 'e1', title: 'Escape', kind: 'good' } },
        { id: 'end-secret', role: 'ending', ending: { id: 'e2', title: 'Hidden Truth', kind: 'secret' } },
      ],
    };

    const report = runTvInteractiveAudit(cleanStory);
    assert.equal(report.passed, true, JSON.stringify(report.issues));
    assert.equal(report.stats.errorCount, 0);
    assert.deepEqual([...report.reachableEndingIds].sort(), ['end-good', 'end-secret']);

    // Converge role + timeoutTargetNodeId (direct and choiceTrigger) are recognized transitions (no false dead_end_branch)
    const convergeTimeoutStory: TvInternalInteractiveStoryGraph = {
      id: 'story-timeout',
      projectId: 'tv-1',
      startNodeId: 's-start',
      nodes: [
        { id: 's-start', role: 'start', choiceTrigger: { mode: 'at_end', timeoutTargetNodeId: 's-conv' }, choices: [] },
        { id: 's-conv', role: 'converge', timeoutTargetNodeId: 's-end' },
        { id: 's-end', role: 'ending', ending: { id: 'e-t', title: 'Timeout Ending', kind: 'neutral' } },
      ],
    };
    const timeoutReport = runTvInteractiveAudit(convergeTimeoutStory);
    assert.equal(timeoutReport.passed, true, JSON.stringify(timeoutReport.issues));
    assert.deepEqual(timeoutReport.reachableEndingIds, ['s-end']);
  });

  it('interactive_audit catches missing start, broken choice targets, orphan scenes, dead ends, missing endings, and inescapable cycles', () => {
    const brokenStory: TvInternalInteractiveStoryGraph = {
      id: 'story-broken',
      projectId: 'tv-1',
      startNodeId: 's1',
      nodes: [
        {
          id: 's1',
          role: 'start',
          choices: [
            { id: 'c-dead', targetNodeId: 's-dead' },
            { id: 'c-loop', targetNodeId: 's-loop-a' },
            { id: 'c-broken', targetNodeId: 'missing-scene' },
          ],
        },
        { id: 's-dead', role: 'main', choices: [] },
        { id: 's-loop-a', role: 'main', nextNodeId: 's-loop-b' },
        { id: 's-loop-b', role: 'main', nextNodeId: 's-loop-a' },
        { id: 's-orphan', role: 'main', nextNodeId: 'end-unreachable' },
        { id: 'end-unreachable', role: 'ending', ending: { id: 'e-u', title: 'Unreachable' } },
      ],
    };

    const report = runTvInteractiveAudit(brokenStory);
    assert.equal(report.passed, false);
    const codes = new Set(report.issues.map(i => i.code));
    assert.ok(codes.has('broken_choice_target'), 'must catch broken choice target');
    assert.ok(codes.has('dead_end_branch'), 'must catch dead-end branch');
    assert.ok(codes.has('orphan_scene'), 'must catch orphan scene');
    assert.ok(codes.has('unreachable_ending'), 'must catch unreachable ending');
    assert.ok(codes.has('inescapable_cycle'), 'must catch inescapable cycle');
    assert.ok(codes.has('no_reachable_ending'), 'must catch zero reachable endings');

    // Missing start scene & zero endings
    const emptyStoryReport = runTvInteractiveAudit({
      id: 'story-empty',
      projectId: 'tv-1',
      startNodeId: 'missing-start',
      nodes: [{ id: 'only', role: 'main', choices: [] }],
    });
    assert.equal(emptyStoryReport.passed, false);
    const emptyCodes = new Set(emptyStoryReport.issues.map(i => i.code));
    assert.ok(emptyCodes.has('missing_start_scene'));
    assert.ok(emptyCodes.has('missing_endings'));
  });
});
