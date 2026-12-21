# Casting, Cinematography & Canvas Audit

Core visual-direction standards for character turnaround locking, cinematic camera grammar, combat/action choreography, zero-spend prompt reframing, and mandatory pre-spend canvas wiring audits.

## 1. Character casting & turnaround consistency

Prevent face, wardrobe, and voice drift across multi-shot narratives by locking cast anchors in Stage 1–2 before generating shot keyframes:

1. **Three unmistakable visual invariants per lead:** Define hair silhouette, signature garment color/material, and one memorable prop, scar, or accessory so `image-to-image` and `reference-to-video` models never confuse recurring characters.
2. **Turnaround sheet specification:**
   - Neutral studio backdrop: *"clean light gray cyclorama studio background, even softbox lighting, no dramatic color cast."*
   - Aligned views in `16:9` or `4:3`: front full-body, 3/4 side view, back view, plus a neutral expression portrait inset.
   - When the user uploads an existing actor photo or illustration, attach it as the reference input to an `image-to-image` turnaround node without overwriting the original upload.
3. **Voice casting map:** Select distinct speaker voices from the live speech capability's advertised voice catalog (or leave default when unspecified) and recheck compatibility whenever switching speech models.
4. **Explicit turnaround-to-keyframe wiring (single source of truth):** Connect every approved character turnaround sheet directly into each participating shot's keyframe image node (`ref_image` target handle, canonical `image-to-image` mode, and a live reference-capable image model) before Stage 3 keyframe generation. Wire only the characters appearing in each shot so solo shots are not polluted by unrelated cast sheets, and keep `image-to-video` video nodes wired only to their shot keyframe (`first_frame`) instead of mixing extra reference edges onto a first-frame video node. Do not rely on implicit canvas consistency-lock fields alone—the deterministic pre-spend canvas audit flags unlinked turnaround-to-keyframe graphs as blocking errors.
5. **Realistic-face portrait eligibility:** Before generating keyframes containing realistic human faces, inspect the selected video capability's portrait restrictions via live discovery (treat missing policy info as unknown). Evaluate the **final connected input** of each shot—including all explicit turnaround and scene reference edges connected to the keyframe. An edited, upscaled, or composited frame does not inherit an unedited source image's eligibility. Verify one representative planned shot before batching; on confirmed policy rejection, stop the affected route and explain the trade-off before switching models.

## 2. Cinematic shot design & camera grammar

Triage the user's need before drafting (zero spend for design-only requests):
- **Single keyframe still:** composition, focal length, motivated light, texture, depth of field, and negative constraints.
- **Single motion shot:** opening-frame anchor, physical subject action, single primary camera trajectory, and clip pacing.
- **3–6 shot sequence:** continuous spatial axis (180-degree rule), eyeline match, shot-size progression, and cut triggers.
- **Prompt diagnosis:** keep subject/dialogue intact, flag concrete defects, and output a drop-in rewrite.

### Shot-scale & lens pairing

| Shot scale | Typical lens | Best use in AI video |
| --- | --- | --- |
| Extreme Wide / Establishing (EWS) | 21–24mm | World reveal, skyline, architectural scale |
| Wide / Full Body (WS) | 28–35mm | Two-character blocking, pursuit geography |
| Medium Shot (MS) | 50mm | Dialogue exchange, over-the-shoulder confrontation, upper-body gestures |
| Close-Up (CU) | 85mm f/1.4 | Emotional turn, spoken dialogue, lip-sync target |
| Insert / Detail (ECU) | 100mm macro | Clue or prop reveal (ring, blade, phone screen, data chip) |

### Emotion-to-camera translation rules

- Replace abstract emotion labels ("sad", "tense", "epic") with **observable physical acting** (eyes dropping to a cracked watch, jaw tightening, wet trench coat clinging to shoulders, breath misting in cold air).
- **One primary camera move per clip:** Pair at most one clear trajectory per shot (slow dolly-in, lateral tracking, gentle crane reveal, or locked tripod). Never stack conflicting moves ("orbit 360 while zooming in and craning up").
- **Motivated lighting:** Always specify the light source, color temperature, and shadow falloff (cold cyan neon spill on wet asphalt vs. warm tungsten hallway key light, rim separation in rain mist, blue-hour dusk vs. diffused overcast window light).

## 3. Action & fight choreography

Build readable, physically grounded combat, martial arts, and chase sequences without morphing limbs or broken geography:

1. **Preserve screen geography (180-degree axis):** Keep Fighter A driving left-to-right and Fighter B right-to-left across consecutive cuts unless an explicit orbital transition bridges the axis.
2. **Three-beat action grammar:**
   - **Anticipation (0–1s):** Weight shift, stance plant, weapon draw.
   - **Impact (1–3.5s):** Clean directional strike vector, spark/debris reaction, controlled motion blur.
   - **Follow-through (3.5–5s):** Recoil, dust settling, eyeline lock preparing the cut.
3. **First-last-frame bridging & combo extensions:**
   - For high-precision combat poses or stunt transitions, author paired **Start Pose** and **End Pose** keyframes (wired from the same character reference) into one `first-last-frame` video node (`last_frame` target handle on the second image edge) using a live capability confirmed to support first-last-frame mode.
   - For continuous 8–10s combo sequences, chain a `video-extend` node onto the preceding clip.
4. **Impact foley layer:** Pair every strike or collision shot with a dedicated `sfx` audio node describing metallic clangs, fabric whooshes, impact thuds, or footsteps.

## 4. Prompt diagnosis & aspect-ratio reframing (zero spend)

Audit weak prompts for five failure modes before spending credits:

1. **Conflicting camera instructions:** Multiple competing moves in one short clip -> distill to one clear trajectory.
2. **Unanchored subject drift:** Missing clothing/prop/lighting invariants -> bind back to project entities and explicit turnaround-to-keyframe reference edges.
3. **Still-image buzzwords in video prompts:** Replace static quality spam ("8k masterpiece") with temporal physics, subject action, and camera velocity.
4. **Aspect-ratio framing collision:**
   - `16:9 -> 9:16`: Convert wide side-by-side two-shots into over-the-shoulder or staggered foreground/background depth; keep primary eyes in the upper third and reserve the bottom 22% for subtitles.
   - `9:16 -> 16:9`: Expand environmental storytelling across horizontal thirds, establish leading lines, and re-specify left/right blocking.
   - `-> 1:1`: Center hero geometry with balanced breathing room for square feed crops.
5. **Preserve user locks:** Never delete exact spoken dialogue, brand copy, or explicitly selected model IDs. Deliver root causes (max 4 bullets), before/after diffs, and updated aspect-ratio settings.

## 5. Standard 6-column DAG layout & pre-spend canvas wiring audit

Organize TV canvases left-to-right for readable inspection and deterministic execution:
- **Col 0:** Premise / brief `text`, `script`, or `director` node.
- **Col 1:** Character turnaround sheets (`role: "character"`) and recurring scene/product anchors (`role: "scene"`).
- **Col 2:** Per-shot keyframe `image` nodes (+ optional image `upscale` nodes).
- **Col 3:** Per-shot `video` nodes (`image-to-video`, `first-last-frame`, `reference-to-video`, `lipsync`, `extend`, or `upscale`).
- **Col 4:** Multi-track `audio` nodes (`voiceover`, `bgm`, `sfx`).
- **Col 5:** Final `editor` timeline/stitch node receiving all primary video clips, audio stems, and optional SRT subtitles.

### Five-point pre-spend wiring audit checklist

Always run the deterministic read-only canvas audit before quoting Stage 2–4 spend and report findings grouped into **Blocking Issues**, **Warnings**, and **Proposed Repairs**:

1. **Asset & reference integrity:** Zero missing file references; whenever character turnaround or casting nodes exist on the canvas, participating downstream shot keyframe nodes must carry explicit incoming `ref_image` edges (canonical `image-to-image` mode with a reference-capable image model)—implicit consistency-lock metadata alone does not satisfy the audit.
2. **Edge & mode contract parity:**

| Target node mode | Required upstream inputs |
| --- | --- |
| `image` (`text-to-image`) | Optional `text` / `script` / `director` |
| `image` (`image-to-image` / edit) | At least 1 upstream `image` or attached reference asset |
| `image` (`upscale`) | 1 upstream `image` |
| `video` (`image-to-video`) | 1 upstream `image` (first frame) |
| `video` (`first-last-frame`) | 2 upstream `image` nodes (second wired to `last_frame`) |
| `video` (`reference-to-video`) | At least 1 upstream reference `image` + Ref2V-capable live model |
| `video` (`lipsync`) | Both 1 upstream `video` AND 1 upstream `audio` |
| `video` (`extend` / `upscale`) | 1 upstream `video` |
| `editor` | At least 1 upstream `video` + optional `voiceover` / `bgm` / `sfx` audio stems |

3. **Aspect-ratio parity:** Flag mixed `9:16`, `16:9`, or `1:1` nodes feeding the same `editor` node.
4. **Duration & branch accounting:** Sum only primary shots feeding `editor`; exclude unattached A/B comparison sibling nodes.
5. **Clear node-state reporting:** Separate nodes honestly into `Unconfigured / Missing Refs`, `Ready (Idle, Zero Spend)`, `In-Flight`, and `Verified Output` (valid non-zero playable media).
