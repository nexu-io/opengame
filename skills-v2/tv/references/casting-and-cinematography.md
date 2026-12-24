# Casting, Cinematography & Canvas Audit

Visual-direction standards for character/scene anchor locking, cinematic camera grammar, combat choreography, zero-spend prompt reframing, and mandatory pre-spend canvas wiring audits.

## 1. Character & scene anchor purity and turnaround consistency

Prevent face, wardrobe, prop, and environment drift across multi-shot narratives by locking clean anchors in Stage 1–2 before generating shot keyframes:

1. **Three unmistakable visual invariants per lead:** Define hair silhouette, signature garment color/material, and one memorable permanent accessory or visual trait (carried consistently across transformations or episodes) so `image-to-image` and `reference-to-video` models maintain identity cleanly.
2. **Turnaround & scene anchor purity:**
   - **Anchor isolation:** Keep `character`, `scene`, `prop`, and `style` anchor nodes self-contained with concise visual descriptions and zero incoming `script`/`director` edges so narrative scripts never turn anchor sheets into multi-panel comics or caption posters.
   - **Neutral, prop-clean character turnaround (`16:9` or `4:3`):** *"clean light gray cyclorama studio background, even softbox lighting, no dramatic color cast"* with aligned front full-body, 3/4 side view, back view, and neutral expression portrait inset—omit transient single-shot action props so core turnarounds never leak objects into empty-hand scenes.
   - **Positive visual descriptors:** Specify concrete visible traits (silhouettes, materials, masks, mist, lighting temperature) rather than negated anatomy phrases that accidentally summon the excluded feature.
   - For user-uploaded actor photos or illustrations, wire them as reference inputs into `image-to-image` turnaround nodes without overwriting the original upload.
3. **Voice casting map:** Select distinct speaker voices from the live speech capability's advertised voice catalog (or leave default when unspecified) and recheck compatibility whenever switching speech models.
4. **Explicit turnaround-to-keyframe wiring (single source of truth):** Connect every approved character turnaround sheet, recurring antagonist/entity anchor, and active scene anchor directly into each participating shot's keyframe image node (`ref_image` target handle, canonical `image-to-image` mode, and a live reference-capable image model) before Stage 3 keyframe generation. Wire only entities and locations appearing in each shot. Keep `image-to-video` nodes wired strictly to `first_frame`, and enable `first-last-frame` (`first_frame` + `last_frame`) or `reference-to-video` multi-reference edges only when live discovery confirms support on the selected video model. Implicit consistency-lock metadata alone does not satisfy the pre-spend audit.
5. **Realistic-face portrait eligibility:** Inspect live video portrait restrictions on the **final connected input** of each shot (including turnaround and scene edges) before batching realistic faces; edited/upscaled frames do not inherit source eligibility. Verify one representative shot first, and explain trade-offs before switching models on rejection.

## 2. Cinematic shot design & camera grammar

Triage the user's need before drafting (zero spend for design-only requests):
- **Single keyframe still:** Freeze **only the opening anticipation beat immediately before motion begins** (keep post-impact outcomes and second timestamps out of the static frame), specifying composition, focal length, motivated light, texture, depth of field, and safe-zone clearance.
- **Single motion shot:** Drive one continuous physical progression (`initiating gesture -> action/contact -> witness reaction -> ending state`) with one primary camera trajectory, continuing forward from the prior cut without replaying completed gestures or triggering mid-clip jump cuts.
- **3–6 shot sequence:** Continuous 180-degree axis, eyeline match, shot-size progression, prop presence/absence continuity, and explicit cut/transition triggers.
- **Prompt diagnosis:** Keep subject/dialogue intact, flag concrete defects, and output a drop-in rewrite.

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
- **One primary camera move per clip:** Pair at most one clear trajectory per shot (slow dolly-in, lateral tracking, gentle crane reveal, or locked tripod).
- **Motivated lighting:** Specify light source, color temperature, and shadow falloff (cold cyan neon spill on wet asphalt vs. warm tungsten hallway key light, rim separation in rain mist, blue-hour dusk vs. diffused window light).

## 3. Action & fight choreography

Build readable, physically grounded combat, martial arts, and chase sequences without morphing limbs or broken geography:

1. **Preserve screen geography (180-degree axis):** Keep Fighter A driving left-to-right and Fighter B right-to-left across consecutive cuts unless an explicit orbital transition bridges the axis.
2. **Three-beat action grammar:** **Anticipation (0–1s)** weight shift/stance plant -> **Impact (1–3.5s)** clean strike vector, spark/debris reaction, controlled motion blur -> **Follow-through (3.5–5s)** recoil, dust settling, eyeline lock preparing the cut.
3. **First-last-frame bridging & combo extensions:** Author paired **Start Pose** and **End Pose** keyframes (wired from the same character reference) into one `first-last-frame` video node (`last_frame` target handle on the second image edge) when live discovery confirms first-last-frame support; chain `video-extend` onto the preceding clip for continuous 8–10s combos.
4. **Impact foley layer:** Pair strikes or collisions with dedicated `sfx` audio nodes describing metallic clangs, fabric whooshes, impact thuds, or footsteps when live discovery reports SFX available.

## 4. Prompt diagnosis & aspect-ratio reframing (zero spend)

Audit weak prompts for five failure modes before spending credits:

1. **Conflicting camera instructions:** Multiple competing moves in one short clip -> distill to one clear trajectory.
2. **Unanchored subject drift:** Missing clothing/prop/lighting invariants -> bind back to project entities and explicit turnaround-to-keyframe and scene-to-keyframe reference edges.
3. **Still-image buzzwords or outcome spoilers:** Replace static quality spam ("8k masterpiece") in video prompts with temporal physics and subject velocity; rewrite keyframes showing post-impact outcomes back to the pre-action opening beat.
4. **Aspect-ratio framing collision:** `16:9 -> 9:16` converts side-by-side two-shots into OTS/staggered depth with top ~15% title clearance and bottom ~20–25% subtitle clearance; `9:16 -> 16:9` expands horizontal thirds and left/right blocking; `-> 1:1` centers hero geometry cleanly.
5. **Preserve user locks:** Keep exact spoken dialogue, brand copy, and explicitly selected model IDs intact; deliver root causes (max 4 bullets), before/after diffs, and updated aspect-ratio settings.

## 5. Standard 6-column DAG layout & pre-spend canvas wiring audit

Organize TV canvases left-to-right for readable inspection and deterministic execution:
- **Col 0:** Premise / brief `text`, `script`, or `director` node.
- **Col 1:** Character turnaround sheets (`role: "character"`) and recurring scene/product anchors (`role: "scene"`), with zero incoming `script`/`director` edges.
- **Col 2:** Per-shot keyframe `image` nodes (+ optional image `upscale`), wired via `ref_image` from participating Col 1 anchors.
- **Col 3:** Per-shot `video` nodes (`image-to-video`, `first-last-frame`, `reference-to-video`, `lipsync`, `extend`, or `upscale`).
- **Col 4:** Multi-track `audio` nodes (per-shot/turn `voiceover`, `bgm`, `sfx`).
- **Col 5:** Final `editor` timeline/stitch node receiving all primary video clips, audio stems, and aligned subtitles.

### Five-point pre-spend wiring audit checklist

Always run the deterministic read-only canvas audit before quoting Stage 2–4 spend and report findings grouped into **Blocking Issues**, **Warnings**, and **Proposed Repairs**:

1. **Anchor isolation & reference integrity:** Zero `script`/`director` edges into `character`/`scene`/`prop`/`style` anchors; zero missing file references; participating shot keyframes carry explicit incoming `ref_image` edges (canonical `image-to-image` mode with a reference-capable image model) from both character turnarounds and active scene anchors.
2. **Edge & mode contract parity:**

| Target node mode | Required upstream inputs |
| --- | --- |
| `image` (`text-to-image`) | Self-contained visual prompt (or optional `text`/`script` for non-anchor shots only) |
| `image` (`image-to-image` / edit) | At least 1 upstream `image` or attached reference asset |
| `image` (`upscale`) | 1 upstream `image` |
| `video` (`image-to-video`) | 1 upstream `image` (first frame) |
| `video` (`first-last-frame`) | 2 upstream `image` nodes (second wired to `last_frame`) |
| `video` (`reference-to-video`) | At least 1 upstream reference `image` + Ref2V-capable live model |
| `video` (`lipsync`) | Both 1 upstream `video` AND 1 upstream `audio` |
| `video` (`extend` / `upscale`) | 1 upstream `video` |
| `editor` | At least 1 upstream `video` + optional `voiceover` / `bgm` / `sfx` audio stems |

3. **Explicit aspect-ratio parity:** Every delivery `image`, `video`, and `editor` node explicitly declares the canvas target `aspectRatio` (landscape turnaround sheets and static bound uploads exempt; explicit `auto` allowed on frame-anchored `video` nodes); flag drift across nodes feeding the same `editor`.
4. **Voiceover purity & duration accounting:** Voiceover/TTS nodes contain strictly speakable lines with zero embedded tone/acting directions or mixed-language cues; sum only primary shots feeding `editor`, excluding unattached A/B sibling branches.
5. **Clear node-state reporting:** Separate nodes honestly into `Unconfigured / Missing Refs`, `Ready (Idle, Zero Spend)`, `In-Flight`, and `Verified Output` (valid non-zero playable media).
