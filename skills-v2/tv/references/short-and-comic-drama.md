# Short Drama & Motion Comic Playbook

Production discipline for vertical `9:16` short dramas, 3-second retention hooks, pre-spend story/continuity contracts, stylized anime or motion comics, and capability-aware audio/edit orchestration.

## 1. Vertical 9:16 short-drama story engine & pacing discipline

1. **Cold-open conflict & known-premise reframing (0–3s):**
   - Start *in media res* on a high-stakes visual contradiction paired with one razor-sharp opening line (up to 14 Mandarin characters or 9 English words) and an active audio hook (voice, impact hit, or musical motif—cut silent intros and "three years ago..." exposition).
   - For familiar folklore, classics, or well-known tropes, anchor a fresh POV, concrete information gap, or early status reversal so viewers cannot predict the entire arc by second 3.
   - When diagnosing a weak opening (zero spend), deliver:
     - **Diagnosis:** Why seconds 0–3 lose scroll attention.
     - **Three hook variants** (Suspense Reveal, Status Reversal, Emotional Confrontation), each specifying opening visual, spoken line, and SFX cue.
     - **Polished 4–6 shot beat sheet** preserving all mandatory plot points and character names.
2. **Kinetic beat rhythm aligned to live video durations:**
   - Replace padded 10–12s static takes with dramatic beats escalating every 5–8 seconds (each shot flips status, reveals a clue/prop, or raises stakes).
   - Size shot count and per-shot durations to the dramatic beats **and** the live video model's shortest legal integer durations (a typical 60s vertical episode targets ~12–18 kinetic beats/cuts; split explosive impacts or transformations across 2–3 sub-beats such as *trigger/anticipation -> peak reveal/impact -> reaction/aftermath*). When a crisp beat runs shorter than the model's shortest legal duration, generate at the shortest legal integer and mark ~0.5–1s head/tail trim handles in the edit plan.
3. **Show-don't-tell, grounded motives & consistent antagonist arcs:**
   - Let physical acting, dialogue confrontation, and reaction close-ups carry dramatic turns rather than wall-to-wall voiceover summary.
   - Give the protagonist concrete stakes/backstory and sustain a coherent, escalating antagonist pressure arc across scenes and episodes.
4. **Acting carrier, register unity & blind-listening clarity:**
   - Assign an explicit visual/acoustic carrier to every spoken line:
     - *On-camera dialogue:* Close-up/medium framing with visible micro-expression and lip-sync plan (`video + voiceover audio -> lipsync`), paired with over-the-shoulder or listener reaction reverse cuts in two-person exchanges.
     - *Off-screen / inner monologue / non-human or underwater/distant speakers:* Declare explicitly as inner voice/VO paired with expressive eyes/posture close-ups and matched spatial acoustic intent, keeping lips closed and avoiding an occluded mouth pretending to speak.
   - Maintain one unified dialogue register across the drama (avoid mixing archaic prose, casual slang, and slogan commentary). Keep every spoken line clear by ear; for rare, archaic, or polyphonic characters/terms, write **dual-track copy**: phonetically clear wording for TTS speech synthesis alongside authentic orthography for display subtitles.
5. **Dual vertical safe zones (top + bottom):**
   - Frame faces, eyes, and hero props inside the middle-upper safe band, keeping the **top ~15%** clear for title/episode overlays and the **bottom ~20–25%** clear for two-line synced subtitles.
6. **Cliffhanger exit beat (episodic cuts):**
   - End non-final episodes mid-revelation or on a decisive turning point (a door swinging open, a masked face turning, a completed transformation) with a controlled dolly-in hold—avoid closing Episode 1 with a moralizing summary. Keep standalone stories cleanly resolved when requested.

## 2. Four pre-spend planning contracts & multi-episode organization

When breaking down a script, synopsis, or novel excerpt (zero spend until the user confirms canvas materialization or paid stages), produce auditable pre-spend contracts covering four locks:

1. **Contract 1 — Global Bible, Hook/Reversal Map & Cast/Audio Roster (Table 1):**
   - Aspect ratio (`9:16`, `16:9`, or `1:1`), target duration (seconds), locked visual style/palette, unified dialogue register, per-episode **0–3s hook / mid-turn escalation / cliffhanger exit beat**, and recurring entity roster (`character`, `antagonist`, `scene`, `prop`, plus structured voices from live discovery). Preserve user-specified dialogue, models, or references and flag conflicts openly.
2. **Contract 2 — Act Rhythm & Runtime Audit (Table 2):**
   - Group shots into dramatic beats (`Hook`, `Escalation`, `Turn`, `Climax`, `Cliffhanger`), showing narration vs. dialogue share and aligning shot durations to live legal integer video durations.
   - Compute `sum(durationSec)` per act and across the primary cut, **excluding A/B sibling branches**. Verify `computedTotalSec` against `targetDurationSec` (rebalance if `|delta| > 2s`, noting trim handles where beats are shorter than the shortest legal clip duration).
3. **Contract 3 — Shot-by-Shot Script & Inter-Shot Continuity Matrix (Table 3):**
   - Columns: `Shot #`, `Beat`, `Duration (s)`, `Scale & Camera`, `Characters / Scene Refs`, `Keyframe Prompt (Opening Pose)`, `Motion Prompt`, `Cut Continuity & Transition`, `Exact Dialogue / VO`, `SFX / BGM Cue`.
   - Tag every shot with all participating character, antagonist, scene, and prop anchors (e.g. `[char-lead]`, `[char-rival]`, `[scene-alley]`) so pre-spend audits confirm complete reference coverage.
   - **Mandatory `Cut Continuity & Transition` per adjacent shot pair:**
     - *Exit state -> Entry pose:* Pair prior exit posture, motion vector, and lighting with the next shot's **opening anticipation pose** (freeze only the beat before motion starts; never pre-bake finished outcomes or two timestamps into one still, and advance forward without replaying the prior shot's finished beat).
     - *180-degree screen-direction axis:* Lock consistent left/right travel and confrontation geography across consecutive cuts.
     - *Prop & wardrobe state:* Track explicit presence/absence carry-over across cuts (dropped, thrown, or damaged props stay absent/altered downstream; specify empty hands or unobstructed mouth when needed).
     - *Transition & J/L-Cut audio bridge:* Declare cut grammar per seam (hard cut for kinetic action, dissolve/fade-black for time/space jumps or emotional drop, flash-white for sudden bursts) plus 0.5–1s audio lead-in (J-Cut) or carry-over (L-Cut).
4. **Contract 4 — Cross-Episode Continuity & Callback Plan (2+ episodes):**
   - Lock **2–3 unmistakable recurring visual invariants** on the lead across episodes (vital across time jumps, wardrobe shifts, or transformations) and confirm them within the next episode's opening 3s.
   - Keep art-style baseline, antagonist visual identity, shared musical motif (`leitmotif`), and loudness consistency unified across episodes.
   - Plan cross-episode flashback/callback cuts explicitly (wiring a brief `0.8–1.5s` earlier-episode clip/keyframe into a later episode's emotional climax).
5. **Multi-episode canvas & batching hygiene:**
   - Organize multi-episode series across a shared **World & Cast Bible** canvas plus per-episode canvases (or bounded per-episode/per-act quote waves) rather than pushing dozens of multi-episode video and audio nodes into one mega-batch.

### Speaking-pace checks

- **Mandarin Chinese:** ~3.5–4.5 chars/s (20 chars >= 5s with breath room). **English:** ~2.2–2.8 words/s (14 words >= 5s). Trim exposition instead of rushing speech or clipping endings.

## 3. Stylized anime & motion-comic direction

Apply these rules for illustrated 2D anime, guofeng cyber, or webtoon motion comics (`9:16` or `16:9`):

1. **Lock art direction up front:** Create clean turnaround and scene anchors (`role: "character"`, `role: "scene"`), wire participating anchors into `image-to-image` comic panels via `ref_image` edges alongside one consistent art-style/palette prompt anchor, and organize multi-chapter series into a **World & Cast Bible** canvas plus per-chapter **Episode Storyboard** canvases.
2. **Draft economically, upscale hero panels:** Use live discovery to pick a fast low-cost image option for rough layout drafts, generate hero panels with a high-detail stylized capability referencing locked anchors, and upscale detailed hero close-ups before video generation.
3. **Anti-photorealism & layered 2.5D motion:** Anchor stylized video prompts explicitly (*"preserve crisp 2D cel-shaded anime ink linework and painterly shading, zero photorealistic morphing"*), direct layered atmospheric motion (hair/cloak wind, embers, rain parallax, dolly-in/orbit), and add sibling A/B motion branches only on explicit user request.

## 4. Per-turn pure audio, staged QA & capability-aware post-edit SOP

### Audio granularity & clean soundtrack hierarchy

- **One audio node per shot or dialogue turn:** Split each shot's narration and each alternating dialogue turn into its own `voiceover` node so exchanges align cleanly and narration stays off silent climax beats.
- **Pure spoken text only:** Put strictly speakable words in TTS dialogue/prompt fields with zero speaker tags, tone cues, or acting directions. Assign distinct voices through structured fields exposed by live discovery (recheck voice IDs when switching models); if the default speech model exposes no voice controls, check alternative live speech capabilities or state the single-voice constraint honestly.
- **Native clip audio off by default:** When dedicated `voiceover` + `bgm` (+ `sfx` when live discovery reports SFX available) drive the mix, set `generateAudio: false` on video nodes whenever supported by the live model so competing auto-generated video music stays silent; keep raw video audio muted rather than compensating for unavailable SFX.
- **BGM, SFX & lip-sync:** Keep `bgm` active from `0–3s`, share a cohesive motif across episodes, duck cleanly under speech, and end with a smooth fade-out; offset `sfx` hits to physical impacts when available; chain close-up speaking video clips + single-turn dialogue into `lipsync` only where the speaker's face is clearly framed.

### Short-drama staged audiovisual QA checklist

Run live read-only media inspection at each gate when readable canvas outputs are returned (or list exact node IDs for user spot-check when canvas media inspection is unavailable in the active runtime):
- **Gate 1 (Anchors):** Single-subject turnaround or clean location framing, consistent views, zero stray caption text/watermarks, and zero transient single-shot props baked into core turnarounds.
- **Gate 2 (Keyframes & Voiceover):** Exact canvas aspect ratio, unobstructed top ~15% and bottom ~20–25% safe zones, anticipation-only opening pose, prop and 180-degree axis continuity; voiceover stems carry pure speech, accurate rare-character pronunciation, and distinct speakers.
- **Gate 3 (Video & Cut):** Clean physics, continuous motion without reversal or mid-clip jump cuts, intact subject/prop locks; separate trim-fixable clips from core defects requiring a targeted retake within the `<= 20%` retake cap.

### Capability-aware post-edit & packaging SOP

- **Active auto-stitch preparation (populate before final batch):** Wire primary video clips in exact shot order (`shotIndex` / left-to-right), connect separated `voiceover`/`bgm`/`sfx` stems, and populate aligned bottom-safe-zone structured subtitles on the `editor` node **before** dispatching the final confirmed media batch so cloud auto-stitch enqueues at zero extra credits.
- **Capability-gated packaging & re-render:** When live editor contracts expose structured timeline controls (clip trims, hard-cut/dissolve/fade-black/flash-white transitions, clip-audio mute toggles, dialogue ducking, loudness mastering, genre title/episode overlays, per-speaker subtitle styles, cliffhanger/credits end cards) or direct zero-credit re-rendering, orchestrate and verify them before delivery.
- **Honest delivery boundary:** Report only effects rendered by the active editor engine and direct any remaining styling transparently to the Studio timeline workbench.
