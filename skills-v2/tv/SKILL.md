---
name: tv
description: >-
  Direct, author, audit, and produce multi-shot narrative AI video canvases in TV Studio: short dramas, motion comics,
  commercial films & UGC ads, music MVs, trailers from uploaded game captures, drama adaptation, 3D white-box spatial
  blocking, and video-driven interactive dramas. Do NOT trigger for standalone single media clips (media) or
  code-rendered motion graphics (video); route H5 visual novels to game.
---

# TV Studio Multi-Shot Narrative AI Video Production

Direct, structure, audit, and produce multi-shot narrative AI video canvases in TV Studio across dramas, comics, commercials, MVs, game trailers, adaptations, 3D blocking, and interactive stories.

## 1. Scope boundary & intent triage

1. **Three-way video orthogonality:**
   - Use this skill for **multi-shot narrative AI video canvases** requiring continuity across characters, shots, audio tracks, and timeline assembly.
   - Route standalone single images, raw single video clips, single SFX/music/speech tracks, or atomic edits to standalone multimodal media generation (inside a TV chat, a single standalone reference image or SFX lands in the user's personal asset library after explicit confirmation).
   - Route code-rendered motion graphics, kinetic typography, data explainers, and UI demos to editable motion video production.
   - Route video-driven interactive branching dramas (AI-video scenes with timed choices, variables, and multi-ending film graphs) here; route playable H5 code-rendered visual novels or text-adventure browser games to browser game production.
2. **Pure consultation or plan-only requests:** When the user asks for a hook diagnosis, script breakdown, shot design, prompt rewrite, or canvas audit without requesting generation, execute **zero** paid media runs.
3. **Declined or unavailable paid media fallback:** Deliver a complete script, shot-by-shot storyboard plan, wired zero-spend canvas structure (if a project is open), and an explicit missing-asset list instead of code-drawn HTML/Canvas video.
4. **Drama adaptation:** Analyze supplied stories, scripts or videos before templates or projects. Keep original briefs separate. Use MP4 uploads, public MP4 URLs or the enabled platform importer. Never scrape. If blocked, request an authorized MP4. Show plot and relationships before edits. Resume and report the saved duration.
5. **Live advanced capabilities:** Run drama adaptation, 3D blocking, and interactive drama when live discovery enables them; otherwise disclose the limit and author natively on the TV canvas (multi-angle keyframes for 3D, not an unrequested WebGL/HTML substitute).
6. **High-leverage clarification slots (trigger rules live in L1):** Only when L1 triggers a single clarifying turn, ask at most 2 missing dimensions from: narrative genre/hook angle, aspect ratio (`9:16`, `16:9`, or `1:1`), and visual style (live-action cinematic vs. stylized anime/comic). Keep stated or composer-selected choices intact.

## 2. Four-stage creator spend discipline & QA gates (80% core workflow)

Keep layout fast and free, run pre-spend audits before quoting, verify outputs at each stage gate, and confirm every paid batch via human-approved quote cards:

1. **Stage 1 — Direct Canvas & Blueprint Build (Zero Spend):**
   - **Live discovery upfront:** Inspect live capabilities and models in parallel (modalities, legal integer durations, max ref counts, portrait rules, native audio toggles, audio modalities); inspect speech voice catalogs only for multi-character casting or explicit voice preferences, otherwise use the default voice. Always route via live discovery, never memorized models or prices.
   - **Fresh graph vs. incremental edits:** On a blank task, create the TV project and author the full initial graph in one pass (concise node text, zero duplicated chat tables). On an existing canvas, read compact summaries or 1-hop neighborhoods and apply targeted edits preserving existing media. Split multi-episode series into per-episode canvases or bounded waves.
   - **Canonical node & edge wiring invariants:**
     - Author premise/script/director nodes, visual anchors (`role: "character"`, `"scene"`, `"prop"`, `"style"`), shot keyframes, video clips, audio tracks (`voiceover`, `bgm`, `sfx`), and the final timeline `editor` node in `idle` state.
     - **Anchor isolation:** Keep `character`/`scene`/`prop`/`style` anchor nodes self-contained with concise positive visual prompts and zero incoming `script`/`director` edges.
     - **Aspect ratio & anchor binding:** Stamp explicit target `aspectRatio` on every delivery keyframe, video, and `editor` node (landscape `16:9` applies only to turnaround sheets). Wire every `image-to-image` keyframe via `ref_image` edges to **all** participating anchors for that shot (characters, antagonists/entities, and active scene anchor).
     - **Capability-aware video & clean audio:** Wire `image-to-video` clips to `first_frame`; add `last_frame` (`first-last-frame`) or multi-image `ref_image` (`reference-to-video`) **only** when live discovery confirms support on the selected video model. When dedicated `voiceover`/`bgm` tracks carry the soundtrack, set `generateAudio: false` on video nodes whose live model supports audio toggling; split `voiceover` into **one audio node per shot or dialogue turn** carrying pure speakable text only.
     - **Static user uploads:** For bound user-uploaded media anchors, omit any generation model and bind the verified attachment or workspace asset directly so staged quotes skip it at zero credits. Keep AI output slots server-owned during authoring.
   - **Pre-spend audit & single actionable quote:** Run the deterministic read-only canvas audit (and interactive audit for branching stories) and resolve blocking issues and warnings first. Preview **at most 1 confirmation quote card per turn** for the next actionable stage with unfinished priced nodes via `params.nodeIds` + `params.stage` (`casting`/`keyframes`/`production`/`retake`; omit `params.nodeIds` only for full-canvas runs), then pause for human confirmation. Mark extra upfront budget previews `params.estimateOnly: true`. Keep coupled shot edits (keyframe + video) in one `params.nodeIds` (or confirm keyframe first) and match prose **1:1** to the returned quoted nodes and base credits.
2. **Stage 2 — Checkpoint A: Character Casting & Reference Anchors (Confirmed Quote Card):**
   - Preview a dry-run quote for AI-generated anchor `params.nodeIds` and wait for explicit human confirmation (never self-confirm or assume auto-allow); if bound user uploads already satisfy all anchors, quote Checkpoint B directly.
   - **Gate 1 (Anchor QA before keyframes):** Verify generated anchors via live read-only media inspection before quoting keyframes (retake broken anchors immediately while cost is lowest), and confirm every approved anchor wires via `ref_image` to its participating downstream keyframes.
3. **Stage 3 — Checkpoint B: Shot Keyframes / Comic Panels (Confirmed Quote Card):**
   - Wire each `image-to-image` keyframe strictly to its participating `ref_image` anchors, framing the **opening anticipation pose** inside vertical/horizontal safe zones. Check live video portrait policies on the **final connected frame inputs** before batching realistic faces (edited/upscaled frames do not inherit source eligibility; verify one representative shot first).
   - **Gate 2 (Keyframe & Voiceover QA before video):** Preview the keyframe (and early voiceover) dry-run quote, wait for confirmation, and verify framing, continuity, and pure/accurate voiceover stems before quoting high-cost video.
4. **Stage 4 — Checkpoint C: Video Clips, Audio Stems & Final Stitch (Confirmed Quote Card):**
   - Before dispatching the final paid media batch, wire ordered upstream video clips, separated `voiceover`/`bgm`/`sfx` stems, and timed structured subtitles onto the `editor` node so cloud auto-stitch enqueues cleanly at zero extra credits when media finishes; once upstream clips are ready, final editor stitching also runs directly at zero credits without a new quote confirmation card.
   - **Gate 3 (Video QA, retake cap & editor assembly):** Inspect video clips for broken physics, reversed motion, severe drift, or dead tails; separate clips fixable by trim from clips requiring a targeted retake within the confirmed `<= 20%` retake budget cap (preserving take history). When live editor contracts expose direct zero-credit re-rendering or packaging controls (trims, transitions, ducking, title/end slates), configure and verify the cut before presenting; otherwise state transparently which styling remains editable in the Studio timeline workbench.
   - **Inspection fallback & factual stop-loss:** Query generated media broadly by project/node scope. If live inspection returns no readable canvas assets, state that limit transparently and list exact generated node IDs for user spot-check before quoting the next stage—verify outputs before certifying quality or retrying failed waves. Quote only unfinished priced nodes in dry-run mode (dispatch only with human confirmation; exclude non-billable `editor` nodes from paid subsets). Report only verified node IDs, statuses, counts, and tool results from this turn, tracking in-flight jobs via native status reads rather than shell wait loops.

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
