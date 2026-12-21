---
name: tv
description: >-
  Direct, author, audit, and produce multi-shot narrative AI video canvases in TV Studio: vertical short dramas,
  anime/motion comics, commercial hero films and 15s UGC ads, BPM music MVs, trailers from uploaded game captures,
  drama adaptation, 3D white-box spatial blocking, and interactive branching stories. Do NOT trigger for standalone
  single media clips (media) or code-rendered motion graphics (video).
---

# TV Studio Multi-Shot Narrative AI Video Production

Direct, structure, audit, and produce multi-shot narrative AI video canvases in TV Studio—covering short dramas, anime/motion comics, commercial films, 15s UGC ads, music MVs, trailers built from uploaded game captures, drama adaptations, 3D white-box spatial blocking, and interactive branching dramas.

## 1. Scope boundary & intent triage

1. **Three-way video orthogonality:**
   - Use this skill for **multi-shot narrative AI video canvases** requiring continuity across characters, shots, audio tracks, and timeline assembly.
   - Route standalone single images, raw single video clips, single SFX/music/speech tracks, or atomic image edits to standalone multimodal media generation (inside a TV conversation, a single standalone reference image or SFX lands in the user's personal asset library after explicit confirmation).
   - Route code-rendered motion graphics, kinetic typography, data explainers, and UI demos to editable motion video production.
2. **Pure consultation or plan-only requests:** When the user asks for a hook diagnosis, script breakdown, shot design, prompt rewrite, or canvas audit without requesting generation, execute **zero** paid media runs.
3. **Declined or unavailable paid media fallback:** Never fabricate code-drawn HTML/Canvas video as a substitute for a TV Studio production. When paid generation is forbidden, declined, or unavailable, deliver a complete script, shot-by-shot storyboard plan, wired zero-spend canvas structure (if a project is open), and an explicit missing-asset list.
4. **Cloud reference-video input boundary:** Local MP4 uploads and direct public MP4 URLs are supported. Anti-bot social video links (Douyin, Xiaohongshu, Bilibili, YouTube, TikTok) cannot be scraped in cloud—immediately guide the user to upload a local MP4 file instead of attempting scraping.
5. **Follow live advanced capability readiness:** Drama adaptation, 3D white-box spatial blocking, and interactive branching drama follow live session capability discovery and runtime readiness—use those workflows and their Tier-3 manuals when advertised as enabled for the active session, and use standard TV canvas authoring otherwise.
6. **High-leverage clarification slots (slot dictionary only — trigger rules live in L1):** Only when L1 triggers a single clarifying turn, ask at most 2 missing dimensions from: narrative genre/hook angle, aspect ratio (`9:16`, `16:9`, or `1:1`), and visual style (live-action cinematic vs. stylized anime/comic). Never re-ask details already stated or selected in composer options.

## 2. Four-stage creator spend discipline (80% core workflow)

Always keep creative layout fast and free, and gate every paid generation step behind explicit human confirmation:

1. **Stage 1 — Direct Canvas & Blueprint Build (Zero Spend):**
   - Inspect live model and capability availability first (modalities, supported durations, max reference image counts, portrait restrictions, native audio support, and speech voice catalogs). Never rely on static model lists, memorized pricing, or hardcoded voice IDs.
   - When modifying an existing TV canvas, read compact canvas summaries or targeted 1-hop node neighborhoods rather than pulling full canvas JSON; batch graph edits instead of chatty single-node mutations.
   - Author the complete zero-spend canvas graph directly in `idle` state: premise/script/director nodes, character turnaround sheets (`role: "character"`) and recurring scene/prop anchors, shot keyframe nodes with explicit turnaround-to-keyframe `ref_image` edges (using `image-to-image` mode and a reference-capable image model, matching only each shot's participating characters), video clip nodes, multi-track audio nodes (`voiceover`, `bgm`, `sfx`), and the final timeline/stitch editor node.
   - Never write AI-generated output slots directly during graph authoring; attach only user-uploaded reference assets and verified prompts/edges.
   - Run the deterministic read-only canvas wiring audit (and interactive story audit for branching narratives) **before** quoting any paid run, and repair any dangling edges, missing references, unlinked character turnaround-to-keyframe wiring, incompatible modes, or aspect-ratio mismatches first.
2. **Stage 2 — Checkpoint A: Character Casting & Reference Anchors (Confirmed Quote Card):**
   - Preview a staged credit quote for character turnaround sheets, portrait locks, and recurring hero scene/product anchors.
   - Wait for explicit human confirmation on the quote card—never self-confirm or assume auto-allow bypasses TV quote confirmation.
   - Verify generated cast/reference consistency and confirm each approved turnaround sheet is explicitly wired into its participating downstream shot keyframe nodes before moving downstream.
3. **Stage 3 — Checkpoint B: Shot Keyframes / Comic Panels (Confirmed Quote Card):**
   - Connect each shot's participating character turnaround sheet(s) and scene anchors directly into that shot's `image-to-image` keyframe node via explicit `ref_image` edges (do not rely on implicit canvas consistency-lock fields alone, do not pollute solo shots with unrelated characters, and keep `image-to-video` nodes wired only to their keyframe `first_frame` unless using `reference-to-video`). Check live video capability portrait policies on the **final connected frame inputs** before generating realistic faces (an edited, upscaled, or composited image does not inherit an unedited source's eligibility; verify one representative shot before batching).
   - Preview the keyframe stage quote, pause for explicit human confirmation, and inspect outputs for framing, continuity, and subtitle safe zones.
4. **Stage 4 — Checkpoint C: Video Clips, Audio Stems & Final Stitch (Confirmed Quote Card):**
   - Preview the staged quote for video generation (I2V, first-last-frame, reference-to-video, lipsync, extend, upscale), multi-speaker voiceover/SFX/BGM stems, and final stitched assembly with synced subtitles.
   - Pause for explicit human confirmation before dispatching any paid run.
   - **Retake cap & job recovery:** Targeted shot retakes under a confirmed quote stay within the `<= 20%` retake budget cap and preserve earlier takes in take history. For uncertain or timed-out jobs, poll status and recover the existing run—never resubmit a paid job with a fresh request identifier.
   - Present the verified preview card honestly, stating actual completed vs. pending nodes without fabricating unrun verification.

## 3. Hard pre-read triggers for Tier-3 references (20% specialized branches)

Read the matching reference **before authoring** whenever a condition below applies (read multiple in parallel when a production combines branches):

| Trigger condition | Mandatory reference to read first |
| --- | --- |
| Vertical `9:16` short dramas, 3s retention hooks, three-table script/runtime audits, or stylized anime/motion comics | [Short Drama & Motion Comic Playbook](references/short-and-comic-drama.md) |
| Character turnaround casting, cinematography & camera grammar, fight/action choreography, prompt diagnosis/reframing, or pre-spend canvas wiring audits | [Casting, Cinematography & Canvas Audit](references/casting-and-cinematography.md) |
| 15s UGC commerce ads, studio product hero films, BPM music MVs, or game PV trailers from uploaded captures | [Commercials, Music MVs & Game PV Trailers](references/commercial-mv-trailer.md) |
| Reference drama breakdown, dramatic causality extraction, and 1-to-N adaptation workflows (when enabled) | [Reference Drama Breakdown & Adaptation](references/drama-adaptation.md) |
| Zero-GPU deterministic 3D white-box spatial blocking and multi-angle set renders for multi-shot consistency (when enabled) | [3D White-Box Spatial Blocking](references/spatial-3d-blocking.md) |
| Branching interactive drama graphs, variable/condition logic, choice pacing, and pre-publish path simulation audits (when enabled) | [Interactive Branching Drama](references/interactive-drama.md) |
