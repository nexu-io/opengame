---
name: tv
description: >-
  Direct, author, audit, and produce multi-shot narrative AI video canvases in TV Studio: short dramas, motion comics,
  commercial films & UGC ads, music MVs, trailers from uploaded game captures, drama adaptation, 3D white-box spatial
  blocking, and video-driven interactive dramas. Do NOT trigger for standalone single media clips (media) or
  code-rendered motion graphics (video); route H5 visual novels to game.
---

# TV Studio Multi-Shot Narrative AI Video Production

Direct, structure, audit, and produce multi-shot narrative AI video canvases in TV Studio—covering short dramas, anime/motion comics, commercial films, 15s UGC ads, music MVs, trailers built from uploaded game captures, drama adaptations, 3D white-box spatial blocking, and interactive branching dramas.

## 1. Scope boundary & intent triage

1. **Three-way video orthogonality:**
   - Use this skill for **multi-shot narrative AI video canvases** requiring continuity across characters, shots, audio tracks, and timeline assembly.
   - Route standalone single images, raw single video clips, single SFX/music/speech tracks, or atomic image edits to standalone multimodal media generation (inside a TV conversation, a single standalone reference image or SFX lands in the user's personal asset library after explicit confirmation).
   - Route code-rendered motion graphics, kinetic typography, data explainers, and UI demos to editable motion video production.
   - Route video-driven interactive branching dramas (AI-video scenes with timed choices, variables, and multi-ending film graphs) here; route playable H5 code-rendered visual novels or text-adventure browser games to browser game production.
2. **Pure consultation or plan-only requests:** When the user asks for a hook diagnosis, script breakdown, shot design, prompt rewrite, or canvas audit without requesting generation, execute **zero** paid media runs.
3. **Declined or unavailable paid media fallback:** Never fabricate code-drawn HTML/Canvas video as a substitute for a TV Studio production. When paid generation is forbidden, declined, or unavailable, deliver a complete script, shot-by-shot storyboard plan, wired zero-spend canvas structure (if a project is open), and an explicit missing-asset list.
4. **Cloud reference-video input boundary:** Local MP4 uploads and direct public MP4 URLs are supported. Anti-bot social video links (Douyin, Xiaohongshu, Bilibili, YouTube, TikTok) cannot be scraped in cloud—immediately guide the user to upload a local MP4 file instead of attempting scraping.
5. **Follow live advanced capability readiness:** Drama adaptation, 3D white-box spatial blocking, and interactive branching drama follow live session capability discovery and runtime readiness—use those workflows and their Tier-3 manuals when advertised as enabled for the active session, and use standard TV canvas authoring otherwise.
6. **High-leverage clarification slots (slot dictionary only — trigger rules live in L1):** Only when L1 triggers a single clarifying turn, ask at most 2 missing dimensions from: narrative genre/hook angle, aspect ratio (`9:16`, `16:9`, or `1:1`), and visual style (live-action cinematic vs. stylized anime/comic). Never re-ask details already stated or selected in composer options.

## 2. Four-stage creator spend discipline (80% core workflow)

Always keep creative layout fast and free, and gate every paid generation step behind explicit human confirmation:

1. **Stage 1 — Direct Canvas & Blueprint Build (Zero Spend):**
   - Inspect live model and capability availability upfront in parallel (modalities, supported integer durations, max reference image counts, portrait restrictions, and native audio support); inspect detailed speech voice catalogs only when casting distinct multi-character voices or explicit user voice preferences, otherwise omit the voice identifier so speech synthesis uses its natural default voice. Never rely on static model lists or memorized pricing.
   - **Fresh full-graph vs. incremental edits:** When starting a fresh blank task with no existing project in context, create the TV project directly and submit the complete initial node-and-edge graph in one full-graph authoring pass without listing historical workspace projects first (keep node text concise without copying chat summary tables, inspecting unrelated projects, or splitting into single-node waterfalls). When modifying an existing canvas, read compact summaries or 1-hop node neighborhoods and apply targeted incremental operations so existing bound or generated media stays intact.
   - **Canonical node & edge wiring invariants:**
     - Author premise/script/director nodes, character turnaround sheets (`role: "character"`) or scene/product anchors, shot keyframes, video clips, audio tracks (`voiceover`, `bgm`, `sfx`), and the final timeline/stitch editor node in `idle` state.
     - Wire upstream character/scene/product anchors into `image-to-image` shot keyframes via explicit `ref_image` edges (matching only each shot's participating subjects); wire each shot keyframe into `image-to-video` nodes via `first_frame` (without extra `ref_image` edges unless using `reference-to-video`); pair `first_frame` + `last_frame` for `first-last-frame` transitions.
     - Character turnaround sheets (`role: "character"`) may use landscape `16:9` layout on `9:16` canvases, while delivery keyframes, video clips, and timeline assembly match the canvas target aspect ratio.
     - For user-uploaded reference photos, videos, or audio bound directly onto a static anchor node, omit any generation model on that anchor node and bind the conversation attachment or workspace asset directly so staged quotes skip it at zero credits without regenerating over the user's original upload. Never write AI-generated output slots directly during graph authoring.
   - Run the deterministic read-only canvas wiring audit (and interactive story audit for branching narratives) **before** quoting any paid run, and repair any dangling edges, missing references, unlinked character turnaround-to-keyframe wiring, incompatible modes, or aspect-ratio mismatches first.
   - **Single-turn stop boundary:** After building the zero-cost canvas and passing the wiring audit in the first turn, preview **at most 1 quote card for the first stage that actually contains paid generation models** in that same turn, then stop and deliver for human confirmation (reserve later stage quote cards for subsequent turns after confirmation).
2. **Stage 2 — Checkpoint A: Character Casting & Reference Anchors (Confirmed Quote Card):**
   - Preview a staged credit quote for AI-generated character turnaround sheets, portrait locks, and generated hero scene anchors. When all character, scene, and product reference anchors are already satisfied by bound user-uploaded assets (zero paid AI-generated anchor nodes in Checkpoint A), skip Checkpoint A quoting and proceed directly to previewing the quote card for the first stage containing paid generation nodes (such as Checkpoint B shot keyframes).
   - Wait for explicit human confirmation on the quote card—never self-confirm or assume auto-allow bypasses TV quote confirmation.
   - Verify generated cast/reference consistency and confirm each approved turnaround sheet is explicitly wired into its participating downstream shot keyframe nodes before moving downstream.
3. **Stage 3 — Checkpoint B: Shot Keyframes / Comic Panels (Confirmed Quote Card):**
   - Keep each shot's `image-to-image` keyframe wired only to its participating `ref_image` anchors (never rely on implicit canvas consistency-lock fields alone). Check live video capability portrait policies on the **final connected frame inputs** before generating realistic faces (an edited, upscaled, or composited image does not inherit an unedited source's eligibility; verify one representative shot before batching).
   - Preview the keyframe stage quote, pause for explicit human confirmation, and inspect outputs for framing, continuity, and subtitle safe zones.
4. **Stage 4 — Checkpoint C: Video Clips, Audio Stems & Final Stitch (Confirmed Quote Card):**
   - Preview the staged quote for video generation (I2V, first-last-frame, reference-to-video, lipsync, extend, upscale) and multi-speaker voiceover/SFX/BGM stems, pausing for explicit human confirmation before dispatching any paid run. Once upstream video and audio clips are completed, final timeline/editor stitching runs directly at zero credits without a new quote confirmation card.
   - **Retake cap & job recovery:** Targeted shot retakes under a confirmed quote stay within the `<= 20%` retake budget cap and preserve earlier takes in take history. For uncertain or timed-out jobs, poll status and recover the existing run—never resubmit a paid job with a fresh request identifier.
   - Present the verified preview card honestly, stating actual completed vs. pending nodes without fabricating unrun verification.

## 3. Hard pre-read triggers for Tier-3 references (20% specialized branches)

Read only the matching specialized reference **before authoring** (read multiple in parallel only when a production genuinely combines distinct domains):

| Trigger condition | Mandatory reference to read first |
| --- | --- |
| Narrative vertical `9:16` episodic short dramas, three-table script/runtime breakdowns, or stylized anime/motion comics (excluding product commercials) | [Short Drama & Motion Comic Playbook](references/short-and-comic-drama.md) |
| Multi-character turnaround casting (`2+` recurring characters), martial-arts/chase action choreography, or standalone shot-prompt/aspect-reframe diagnosis | [Casting, Cinematography & Prompt Diagnosis](references/casting-and-cinematography.md) |
| 15s UGC commerce ads, studio product hero commercials (including 3s hook product spots with uploaded product photos), BPM music MVs, or game PV trailers from uploaded captures | [Commercials, Music MVs & Game PV Trailers](references/commercial-mv-trailer.md) |
| Reference drama breakdown, dramatic causality extraction, and 1-to-N adaptation workflows (when enabled) | [Reference Drama Breakdown & Adaptation](references/drama-adaptation.md) |
| Zero-GPU deterministic 3D white-box spatial blocking and multi-angle set renders for multi-shot consistency (when enabled) | [3D White-Box Spatial Blocking](references/spatial-3d-blocking.md) |
| Branching interactive drama graphs, variable/condition logic, choice pacing, and pre-publish path simulation audits (when enabled) | [Interactive Branching Drama](references/interactive-drama.md) |
