# Short Drama & Motion Comic Playbook

Production discipline for vertical `9:16` live-action short dramas, 3-second retention hooks, auditable three-table storyboards, and stylized anime or motion-comic episodes.

## 1. Vertical 9:16 short-drama retention discipline

1. **Cold-open conflict (0–3s):**
   - Cut exposition ("three years ago...") and start *in media res* on a high-stakes visual contradiction paired with one razor-sharp opening line (up to 14 Mandarin characters or 9 English words).
   - When diagnosing a weak opening (zero spend), deliver:
     - **Diagnosis:** Why seconds 0–3 lose scroll attention.
     - **Three hook variants** (Suspense Reveal, Status Reversal, Emotional Confrontation), each specifying opening visual, spoken line, and SFX cue.
     - **Polished 4–6 shot beat sheet** preserving all mandatory plot points and character names.
2. **Escalation every 5–8 seconds:**
   - Every shot slot must flip status, reveal a prop/clue, or raise emotional stakes. Cut filler walking or idle waiting frames.
3. **Vertical safe zone:**
   - Frame faces, expressions, and hero props in the upper two-thirds (`70–75%`) of the `9:16` frame; leave the bottom `20–25%` clean and uncluttered for synced dialogue subtitles.
4. **Speakable, lip-sync-friendly dialogue:**
   - Write crisp, rhythmic lines sized to the shot duration and flag close-up speaking beats intended for lip-sync alignment (`video + voiceover audio -> lipsync`).
5. **Cliffhanger exit beat:**
   - End episodic cuts mid-revelation (a door swinging open, a masked face turning, a screen flashing) paired with a controlled dolly-in close-up hold. Do not force fake crises onto standalone stories meant to end cleanly.

## 2. Three-table storyboard & runtime audit

When breaking down a script, synopsis, or novel excerpt (zero spend by default until the user confirms canvas materialization or paid stages), produce three auditable tables:

1. **Table 1 — Global Bible & Retention Locks:**
   - Aspect ratio (`9:16`, `16:9`, or `1:1`), target total duration (seconds), locked visual style and color palette, and recurring entity roster (`character` with assigned speech voice from live discovery, `scene`, `prop`).
   - Preserve any dialogue, model choices, or reference assets already specified by the user; flag conflicts openly rather than silently rewriting them.
2. **Table 2 — Act Rhythm & Runtime Audit:**
   - Group shots into dramatic beats (`Hook`, `Escalation`, `Turn`, `Climax`, `Cliffhanger`).
   - Compute `sum(durationSec)` per act and across the primary cut, **excluding A/B comparison sibling branches** so runtime is never double-counted.
   - Verify `computedTotalSec` against `targetDurationSec`; if `|delta| > 2s`, rebalance shot durations before delivery.
3. **Table 3 — Shot-by-Shot Production Script:**
   - Columns: `Shot #`, `Beat`, `Duration (s)`, `Scale & Camera`, `Characters / Refs`, `Keyframe Prompt`, `Motion Prompt`, `Exact Dialogue / VO`, `SFX / BGM Cue`.
   - Tag every shot with required character, scene, and prop anchors (for example `[char-lead]`, `[scene-alley]`) so pre-spend canvas audits verify zero missing references.

### Runtime math & speaking-pace checks

- **Per-shot duration bounds:** Match each shot's duration to the live video capability's supported duration range (commonly 3–6s per single-shot I2V clip). Split longer beats into two cuts or chain a video-extend node.
- **Dialogue-to-duration fit:**
  - Mandarin Chinese pace: ~3.5–4.5 characters per second (a 20-character line needs at least 5s).
  - English pace: ~2.2–2.8 words per second (a 14-word line needs at least 5s).
  - When a line runs over budget, trim exposition rather than speeding up speech or clipping the ending beat.

## 3. Stylized anime & motion-comic direction

Apply these rules for illustrated 2D anime, guofeng cyber, or webtoon motion comics (`9:16` vertical or `16:9` horizontal):

1. **Lock art direction up front:**
   - Extract recurring characters, scenes, and signature props first, create character turnaround sheet nodes (`role: "character"`), and explicitly wire each panel's participating turnaround sheet(s) into `image-to-image` comic panel nodes via `ref_image` edges alongside one consistent art-style and color-palette prompt anchor before generating panels.
   - Keep multi-chapter series organized across separate canvas tabs: a **World & Cast Bible** canvas for entity sheets and palette calibration, plus dedicated **Episode Storyboard** canvases per chapter.
2. **Draft economically, upscale hero panels:**
   - Use live capability discovery to pick a fast low-cost image option for rough composition drafts when exploring layouts, then generate hero panels with a high-detail stylized image capability referencing locked character sheets.
   - Insert an image-upscale step before video generation on detailed hero close-ups so ink edges and eyes remain razor-sharp.
3. **Anti-photorealism & layered 2.5D motion:**
   - Anchor every stylized video prompt explicitly: *"preserve crisp 2D cel-shaded anime ink linework and painterly shading, zero photorealistic morphing."*
   - Direct layered atmospheric dynamics rather than realistic muscle morphing: wind in hair and cloaks, glowing embers/particles, rain or petal parallax, and controlled dolly-in or hero-orbit camera moves.
   - Only add sibling A/B motion comparison branches on pivotal hero panels when the user explicitly requests and budgets a comparison; rely on take history for single-track prompt iterations.

## 4. Multi-track audio, lip-sync & SRT assembly

- **Channel separation:** Structure audio nodes cleanly into three track roles:
  - `voiceover`: per-character dialogue/narration with distinct voices chosen from the live speech capability's voice catalog (recheck voice IDs whenever switching speech models), aligned sequentially per shot.
  - `bgm`: music underscore ducked under dialogue (default `0.25` gain) and looped cleanly across the cut.
  - `sfx`: crisp punctuation hits (door slams, sword clashes, UI pings, footsteps) offset to exact shot beats.
- **Close-up lip-sync:** Chain close-up speaking video clips together with their dialogue audio stem into a `lipsync` video node only where the speaker's face is clearly framed.
- **Final stitch verification:** Assemble all primary video clips, multi-track audio stems, and timed `.srt` subtitles through the timeline editor node, confirming non-zero duration, clean audio/video sync, and intact subtitle safe zones before presenting.
