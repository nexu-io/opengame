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
   - Route standalone single images, raw single video clips, single SFX/music/speech tracks, or atomic edits to standalone multimodal media generation (inside a TV chat, a single standalone reference image or SFX lands in the user's personal asset library after explicit confirmation).
   - Route code-rendered motion graphics, kinetic typography, data explainers, and UI demos to editable motion video production.
   - Route video-driven interactive branching dramas (AI-video scenes with timed choices, variables, and multi-ending film graphs) here; route playable H5 code-rendered visual novels or text-adventure browser games to browser game production.
2. **Pure consultation or plan-only requests:** When the user asks for a hook diagnosis, script breakdown, shot design, prompt rewrite, or canvas audit without requesting generation, execute **zero** paid media runs.
3. **Declined or unavailable paid media fallback:** Deliver a complete script, shot-by-shot storyboard plan, wired zero-spend canvas structure (if a project is open), and an explicit missing-asset list instead of code-drawn HTML/Canvas video.
4. **Cloud reference-video input boundary:** Use local MP4 uploads and direct public MP4 URLs; for anti-bot social links (Douyin, Xiaohongshu, Bilibili, YouTube, TikTok), guide the user to upload a local MP4 file immediately.
5. **Follow live advanced capability readiness:** Run drama adaptation, 3D white-box spatial blocking, and interactive branching drama when live discovery advertises them as enabled; otherwise author a standard TV canvas.
6. **High-leverage clarification slots (trigger rules live in L1):** Only when L1 triggers a single clarifying turn, ask at most 2 missing dimensions from: narrative genre/hook angle, aspect ratio (`9:16`, `16:9`, or `1:1`), and visual style (live-action cinematic vs. stylized anime/comic). Keep stated or composer-selected choices intact.

## 2. Four-stage creator spend discipline & QA gates (80% core workflow)

Keep layout fast and free, run pre-spend audits before quoting, verify outputs at each stage gate, and confirm every paid batch via human-approved quote cards:

1. **Stage 1 — Direct Canvas & Blueprint Build (Zero Spend):**
   - **Live discovery upfront:** Inspect live capabilities and models in parallel (modalities, legal integer durations, max reference image counts, portrait rules, native audio toggles, and available audio modalities); inspect detailed speech voice catalogs only for multi-character casting or explicit voice preferences, otherwise use the natural default voice. Always route via live discovery rather than memorized models or prices.
   - **Fresh full-graph vs. incremental edits:** For a blank task with no existing project in context, create the TV project directly and author the full initial node-and-edge graph in one pass (concise node text, zero duplicated chat tables). For an existing canvas, read compact summaries or 1-hop neighborhoods and apply targeted incremental operations that preserve existing media. For multi-episode series, organize separate per-episode canvases or bounded per-episode waves to keep concurrency reliable.
   - **Canonical node & edge wiring invariants:**
     - Author premise/script/director nodes, visual anchors (`role: "character"`, `"scene"`, `"prop"`, `"style"`), shot keyframes, video clips, audio tracks (`voiceover`, `bgm`, `sfx`), and the final timeline `editor` node in `idle` state.
     - **Anchor isolation:** Keep `character`/`scene`/`prop`/`style` anchor nodes self-contained with concise positive visual prompts and zero incoming `script`/`director` edges.
     - **Aspect ratio & anchor binding:** Stamp explicit target `aspectRatio` on every delivery keyframe, video, and `editor` node (landscape `16:9` applies only to turnaround sheets). Wire every `image-to-image` keyframe via `ref_image` edges to **all** participating anchors for that shot (characters, antagonists/entities, and active scene anchor).
     - **Capability-aware video & clean audio:** Wire `image-to-video` clips to `first_frame`; add `last_frame` (`first-last-frame`) or multi-image `ref_image` (`reference-to-video`) **only** when live discovery confirms support on the selected video model. When dedicated `voiceover`/`bgm` tracks carry the soundtrack, set `generateAudio: false` on video nodes whose live model supports audio toggling; split `voiceover` into **one audio node per shot or dialogue turn** carrying pure speakable text only.
     - **Static user uploads:** For bound user-uploaded media anchors, omit any generation model and bind the verified attachment or workspace asset directly so staged quotes skip it at zero credits. Keep AI output slots server-owned during authoring.
   - **Pre-spend audit & Turn 1 stop:** Run the deterministic read-only canvas audit (and interactive audit for branching stories) and resolve blocking issues and warnings first. In Turn 1, preview **at most 1 dry-run quote card for the first stage with unfinished priced nodes**, then pause for human confirmation.
2. **Stage 2 — Checkpoint A: Character Casting & Reference Anchors (Confirmed Quote Card):**
   - Preview a staged dry-run quote covering only AI-generated anchors; when bound user uploads already satisfy all anchors, move straight to previewing the first paid stage (Checkpoint B).
   - **Gate 1 (Anchor QA before keyframes):** Verify generated anchors via live read-only media inspection before quoting keyframes (retake broken anchors immediately while cost is lowest), and confirm every approved anchor wires via `ref_image` to its participating downstream keyframes.
3. **Stage 3 — Checkpoint B: Shot Keyframes / Comic Panels (Confirmed Quote Card):**
   - Wire each `image-to-image` keyframe strictly to its participating `ref_image` anchors, framing the **opening anticipation pose** inside vertical/horizontal safe zones. Check live video portrait policies on the **final connected frame inputs** before batching realistic faces (edited/upscaled frames do not inherit source eligibility; verify one representative shot first).
   - **Gate 2 (Keyframe & Voiceover QA before video):** Preview the keyframe (and early voiceover) dry-run quote, wait for confirmation, and verify framing, continuity, and pure/accurate voiceover stems before quoting high-cost video.
4. **Stage 4 — Checkpoint C: Video Clips, Audio Stems & Final Stitch (Confirmed Quote Card):**
   - Before dispatching the final paid media batch, wire ordered upstream video clips, separated `voiceover`/`bgm`/`sfx` stems, and timed structured subtitles onto the `editor` node so cloud auto-stitch enqueues cleanly at zero extra credits when media finishes.
   - **Gate 3 (Video QA, retake cap & editor assembly):** Inspect video clips for broken physics, reversed motion, severe drift, or dead tails; separate clips fixable by trim from clips requiring a targeted retake within the confirmed `<= 20%` retake budget cap (preserving take history). When live editor contracts expose direct zero-credit re-rendering or packaging controls (trims, transitions, ducking, title/end slates), configure and verify the cut before presenting; otherwise state transparently which styling remains editable in the Studio timeline workbench.
   - **Inspection fallback & factual stop-loss:** Query generated media broadly by project/node scope. If live media inspection returns no readable canvas assets in the active runtime, state that boundary transparently and list the exact generated node IDs for user spot-check before quoting the next stage—verify outputs before certifying quality or re-running failed waves. Quote only unfinished priced nodes in dry-run mode (dispatch only with a human-confirmed quote; keep non-billable `editor` nodes out of paid-only quote subsets). Report only verified node IDs, statuses, counts, and actual tool results from this turn, tracking in-flight jobs via native job status reads rather than shell wait loops.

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
