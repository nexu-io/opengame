# Interactive Branching Drama

Authoring, choice-pacing, and pre-publish graph verification methodology for interactive branching stories in TV Studio (active only when interactive story authoring is enabled for the session).

## 1. When to use interactive branching drama

Use this workflow when the user requests a choose-your-own-adventure drama, multi-ending suspense/romance episode, variable-driven branching narrative, or wants to convert an existing linear TV canvas into an interactive playable story without mutating the source canvas.

## 2. Branching story graph architecture

1. **Scene node roles:**
   - `main`: linear narrative spine advancing sequentially via `nextNodeId`.
   - `branch`: decision pivot presenting player choices or interactive triggers.
   - `converge`: rejoin beat controlling combinatorial explosion while reflecting earlier choices through state variables.
   - `ending`: terminal resolution carrying an explicit ending metadata block (`good`, `bad`, `true`, `hidden`, or `neutral`).
2. **State variables & guarded transitions:**
   - Declare typed variables (`number` with optional `min`/`max` bounds, or `boolean`, with optional HUD label when visible to players).
   - Mutate state via `effects` (`set`, `add`, `sub`, `toggle`) attached to choices or timed events.
   - Guard conditional choices or `condition_route` branches with `condition` clauses (`mode: "all" | "any"`, operators `eq`, `neq`, `gt`, `gte`, `lt`, `lte`). Always include a reachable fallback branch on every `condition_route` event so runtime state never stalls.
3. **Interactive mechanics & timing:**
   - **Choice prompts:** Trigger `at_end` or `at_time` (`triggerAtMs`), with optional `countdownMs` and an explicit `timeoutChoiceId` or `timeoutTargetNodeId` so passive viewers advance cleanly.
   - **Branch interaction modes:** Support `drama_buttons`, `character_walk`, `prop_drag`, and `scene_hotspots`. Keep all stage coordinates (`xPct`, `yPct`, `startX`, `startY`, `dropTarget`) strictly within `0..100`, zone radius strictly in `(0, 45]`, and ensure a walking actor's starting point does not overlap an immediate trigger zone.
   - **Timed in-clip events:** `variable_adjust`, `condition_route`, clickable `hotspot` (`xPct`, `yPct`, `widthPct`, `heightPct`), and `qte` (prompt, tap count, time window, explicit `successTargetNodeId` and `failTargetNodeId`).
   - Keep every `triggerAtMs` and `endAtMs` strictly inside `[0, durationMs]` of the scene's media duration.

## 3. Choice pacing & spend discipline

1. **Diamond / branch-and-converge discipline:** Structure stories so meaningful player decisions diverge for 1–2 payoff scenes, update relationship/clue/trust variables, and reconverge at shared structural hubs before splitting into distinct endings. This keeps emotional agency high without multiplying video generation costs exponentially.
2. **Readable, high-stakes choices:** Give each option a concrete action label (not vague mood words), distinct dramatic consequence, and an intentional timeout default.
3. **Zero-spend Stage 1 authoring:** Author the complete branching graph, state variables, dialogue/subtitles, choice timing, and storyboard placeholders in Stage 1 at **zero generation spend**. Importing a linear canvas into an interactive story leaves the source canvas untouched and generates zero media.
4. **Staged confirmation for scene media:** Generating visual keyframes or video clips for story nodes still follows TV Studio's staged human confirmation and credit-quote discipline (reusing locked cast references and optional parent last-frame continuity across connected branch clips).

## 4. Mandatory pre-publish structural & simulation audit

Before generating branch videos, exporting a playable bundle, or presenting a finished interactive story, run the deterministic read-only interactive story audit (and full path enumeration/simulation) and fix every blocking error:

1. **Valid entry (`missing_entry`):** `startNodeId` must exist in the story node set.
2. **Zero dead ends (`dead_end`):** Every non-`ending` node must have at least one valid, runtime-reachable outgoing transition (never leave a branch node with all choices locked by unsatisfiable conditions and no timeout path).
3. **Zero unreachable scenes or endings (`unreachable_node`, `unreachable_ending`):** Every scene node and every declared ending must be reachable from `startNodeId` under actual initial variable values and state transitions.
4. **Zero dangling targets (`dangling_target`):** Every `nextNodeId`, choice `targetNodeId`, timeout target, hotspot target, condition-route branch target, and QTE success/fail target must resolve to an existing scene node ID.
5. **Zero illegal cycles (`illegal_cycle`):** Eliminate closed loops that trap playback without a guaranteed exit path.
6. **Satisfiable conditions (`unsatisfiable_condition`):** Verify every guarded choice or condition route can actually fire along at least one simulated run; adjust variable bounds or upstream effects if any branch is permanently locked.
7. **In-bounds timing & stage geometry (`timing_out_of_bounds`, `invalid_interaction`):** Verify all choice/event timestamps sit within `[0, durationMs]`, every interactive zone references a valid `choiceId`, and all stage coordinates fit cleanly within `0..100%`.
8. **Media readiness (`missing_media`, `unconfirmed_placeholder`):** Confirm non-placeholder nodes have valid media references, and resolve or explicitly confirm placeholders before strict export.
