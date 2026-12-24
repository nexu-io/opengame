# Interactive Branching Drama

Authoring, dramatic pacing, pre-present structural auditing, and right-pane workbench handoff methodology for video-driven interactive branching dramas in TV Studio (active only when interactive story authoring is enabled for the session).

## 1. When to use interactive branching drama

Use this workflow when the user requests a video-driven choose-your-own-adventure drama, interactive film-game, multi-ending suspense/romance episode, variable-driven branching narrative, or wants to convert an existing linear TV canvas into an interactive playable story without mutating the source canvas.

- **Boundary with H5 browser games:** Use this workflow for video-scene interactive dramas built on a branching film graph (scene clips, timed choices, state variables, and playable video/storyboard scenes). Route code-rendered H5 visual novels, sprite-based text adventures, or interactive browser games to browser game production instead.

## 2. 0-to-1 creative blueprint & dramatic craft

When turning a short premise or rough idea into a playable Stage 1 interactive story:

1. **Compact, replayable scope:** Aim for **6–12 scenes** with a punchy opening hook (first 3 seconds establish stakes and dilemma), **2–3 high-stakes decision pivots**, diamond reconvergence hubs, **1–3 tracked state variables** (such as trust, clue count, suspicion, or affection), and **2–4 distinct endings** (`good`, `bad`, `true`, `hidden`, or `neutral`).
2. **Production-ready scene cards:** Populate every scene node with a concise title, concrete spoken dialogue or narration (`dialogue`), and an explicit visual direction prompt (`visualPrompt` covering setting, framing, character appearance, and mood) so the user can immediately preview/playtest in the right pane and trigger per-scene media generation without rewriting blanks.
3. **Diamond / branch-and-converge discipline:** Structure decisions to diverge for 1–2 payoff scenes, mutate state variables, and reconverge at shared structural beats before splitting into distinct endings. This keeps emotional agency high without multiplying video generation costs exponentially.
4. **Readable, high-stakes choices:** Give each option a concrete action verb (not vague mood words), distinct dramatic consequence, and an intentional timeout default.

## 3. Branching story graph architecture

1. **Scene node roles:**
   - `main`: linear narrative spine advancing sequentially via `nextNodeId`.
   - `branch`: decision pivot presenting player choices or interactive triggers.
   - `converge`: rejoin beat controlling combinatorial explosion while reflecting earlier choices through state variables.
   - `ending`: terminal resolution carrying an explicit ending metadata block (`good`, `bad`, `true`, `hidden`, or `neutral`).
2. **State variables & guarded transitions:**
   - Declare typed variables (`number` with optional `min`/`max` bounds, or `boolean`, with optional HUD label when visible to players).
   - Mutate state via `effects` (`set`, `add`, `sub`, `toggle`) attached to choices or timed events.
   - Guard conditional choices or `condition_route` branches with `condition` clauses (`mode: "all" | "any"`, operators `eq`, `neq`, `gt`, `gte`, `lt`, `lte`). Always include an unguarded fallback branch on every `condition_route` event so runtime playback never stalls.
3. **Interactive mechanics & timing:**
   - **Choice prompts:** Trigger `at_end` or `at_time` (`triggerAtMs`), with optional `countdownMs` and an explicit `timeoutChoiceId` or `timeoutTargetNodeId` so passive viewers advance cleanly.
   - **Branch interaction modes:** Support `drama_buttons`, `character_walk`, `prop_drag`, and `scene_hotspots`. Keep all stage coordinates (`xPct`, `yPct`, `startX`, `startY`, `dropTarget`) strictly within `0..100`, zone radius strictly in `(0, 45]`, and ensure a walking actor's starting point does not overlap an immediate trigger zone.
   - **Timed in-clip events:** `variable_adjust`, `condition_route`, clickable `hotspot` (`xPct`, `yPct`, `widthPct`, `heightPct` in `0..100`, positive dimensions), and `qte` (prompt, tap count, time window, explicit `successTargetNodeId` and `failTargetNodeId`).
   - Keep every `triggerAtMs` and `endAtMs` strictly inside `[0, durationMs]` of the scene's media duration (`triggerAtMs <= endAtMs`).

## 4. Zero-spend Stage 1 authoring, live presentation & honest handoff

1. **Zero-spend Stage 1 build:** Create the TV project (with interactive drama scenario) and author the complete branching story graph, state variables, dialogue, choice timing, and visual prompts at **zero generation spend**. Importing a linear canvas into an interactive story leaves the source canvas untouched and generates zero media.
2. **Audit before presenting:** Always run the deterministic read-only interactive story audit after authoring or updating the story graph and fix every blocking error before presenting.
3. **Present the interactive workbench directly:** Present the audited story with its story identifier so Studio opens the right-pane **Interactive Studio** (`Edit` / `Split` / `Play` views) live beside the conversation. On subsequent turns, update the existing story graph, re-run the audit, and present again so the right pane refreshes in place.
4. **Honest next-step guidance (chat vs. right-pane Interactive Studio):**
   - Never claim storyboard placeholder scenes already have generated videos.
   - Tell the user clearly that they can click **Play** in the right pane to playtest all branches immediately, continue chatting to revise plot beats, choices, variables, or endings, and use the right-pane Interactive Studio controls for per-scene media generation, visual/hotspot fine-tuning, deep path simulation, and export/publishing.

## 5. Mandatory pre-present deterministic audit & authoring checks

Run the deterministic read-only interactive story audit before presenting or iterating downstream and fix every blocking error:

1. **Valid entry & unique scene IDs (`missing_start_scene`, `invalid_scene_id`, `duplicate_scene_id`):** `startNodeId` must resolve to a unique existing scene.
2. **Zero broken transitions (`broken_choice_target`):** Every `nextNodeId`, choice `targetNodeId`, timeout target, hotspot target, condition-route branch target, and QTE success/fail target must resolve to an existing scene ID.
3. **Reachable endings & zero dead ends (`missing_endings`, `dead_end_branch`, `no_reachable_ending`):** Declare at least one `ending` scene, ensure every non-ending scene has at least one valid outgoing transition, and guarantee at least one path from `startNodeId` to an ending.
4. **Zero orphan scenes or inescapable cycles (`orphan_scene`, `unreachable_ending`, `inescapable_cycle`):** Every scene and ending must be reachable from `startNodeId`, and no reachable non-ending scene may be trapped in a loop with no path to an ending.
5. **In-bounds timing & stage geometry (`timing_out_of_bounds`, `invalid_interaction`):** Every choice/event timestamp must sit within `[0, durationMs]`, every interaction zone must reference an existing `choiceId`, stage coordinates must stay in `0..100`, and zone radii in `(0, 45]`.
6. **Guarded condition fallback (`missing_condition_fallback`):** Every `condition_route` event should include an unguarded fallback branch so variable states never stall.
7. **Deep playback simulation & export readiness (in Interactive Studio):** Before final export or public sharing inside the right-pane Interactive Studio, remind the user to run the studio's full variable-path simulator and verify every non-placeholder scene has ready media (or explicitly confirm placeholders).
