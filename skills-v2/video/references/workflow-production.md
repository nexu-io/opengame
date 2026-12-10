# OpenMotion Production

## Scope and Objective

Execute project operations and agreed deliverables under confirmed creative decisions, restore existing project state and locked elements, and inspect affected regions and actual outputs. Detailed procedures live in the shared references; this entry handles routing for general production tasks.

Select the entry workflow based on the current turn's intent; specialized tasks can jump straight into their corresponding workflow. Whether a project originated from a template or recreation does not lock the entry route for subsequent turns—the same agent reuses the project and prior decisions to continue.

## 1. Restore the Current Turn's Scope

Read the shared context and reuse existing briefs, assets, projects, permissions, and still-valid reference content already in context. Restore the active stage, locked elements, and completed operations, then load only the missing dependencies for this turn. Continuation state comes from the conversation, existing records, and the actual project—reading an entry guide alone does not restore state.

Use this entry for concrete modifications on an existing editable project: updating copy, colors, or local timing; swapping selected media/music or adjusting volume; opening previews; running technical checks; troubleshooting project issues; or export-only runs. When only a rendered video file or URL exists without an editable project, route to `openmotion-recreate`—never treat an MP4 as an editable project. When new narrative, motion choreography, or audio-visual design is needed, use the specialist routing below; scoped creative changes expand only the affected sections.

## 2. Project Execution and Delivery

1. When modifying existing content, read the [Shared Editing Workflow](edit.md) to identify changes, preserved elements, and ripple effects; for read-only queries, previews, reviews, or exports, execute within the turn's scope.
2. When modifying an existing project (including scoped engineering edits), open the preview according to the continuing-edit preview rules once the final video is ready. Read the [Production Runtime Guide](workflow-production.md) before mutating a project; before writing native motion content, also read the Native Authoring guide and the pinned engine guide returned by tooling. Confirm `projectId`, the latest `revision`, and `currentVersionId`, and reuse completed operations.
3. When selecting, sourcing, or replacing assets, read [Shared Materials Guidelines](../../media/references/materials.md). Generated or swapped assets replace the originals in place while preserving approved motion, holds, and cuts—add new motion or re-edit only if requested; load any additional affected quality guides per shared context. Swapping existing music or adjusting volume still requires checking audio-visual anchors and existing SFX; keep visuals untouched under picture lock.
4. Inspect affected intervals, transitions, and preserved items. For exports requiring a fresh render or final-video delivery, read [Verification](verification.md), export against the reviewed `revision`/`versionId`, and query/reuse any existing matching job first. Verify template renders in the editor per the template workflow, and inspect the actual MP4 whenever exporting. Record technical pass status separately from creative quality, normal-speed playback, and audio auditioning.
5. Stop at the milestone requested by the user (plan, preview, project, or rendered video). Deliver concrete outputs, verification findings, and any caveats. Presenting the final video once in conversation follows [Final Video Preview Selection](#choose-one-final-video-preview); provide extra file copies or downloadable attachments only when requested.

## Final video delivery

- **Delivery scope**: Match the requested delivery stage—explicit draft, editor-only, unchanged template opening, review-only, or existing-link requests do **not** start an unwanted MP4 export. For actual video creation or content edits, keep intermediate saves out of the right-hand editor until the final revision is verified, run one final MP4 export for that verified revision/version, and complete technical + playback verification under [verification scope](verification.md#verification-scope) before presenting.
- **Work-round continuity**: In hosts that track inline work rounds, start a silent `create` or `modify` work round before authoring, carry its `workId` across saves and the final export, record generation completion against the exact `expectedRevision` and `expectedVersionId`, and keep the editable Studio preview handoff synchronized with that same revision.

### Choose one final-video preview

- **Single mutually exclusive player**: Prefer the host's native inline video preview (for example one Markdown video embed pointing to the verified version-specific MP4, never overwriting a path embedded for an earlier version) whenever supported. Use an optional host video-presentation UI action **only** when native inline playback is unavailable—never emit both a Markdown video embed and a presentation plugin player for the same export.
- **Bounded fallback & honest evidence**: If an optional presentation action does not complete within ~60 seconds, fall back once to a plain verified file/download link and note that inline chat playback is pending (never build custom wrapper pages or loop retries). Keep editable Studio display evidence separate from exported-file playback checks.

## Specialist Routing and Legacy Entry Compatibility

Use the routing table below when no entry workflow has been chosen yet or for legacy `production/start` invocations; clear specialist tasks should enter their dedicated workflow directly. General engineering tasks do not need to restart a specialist creative workflow just to load quality guides.

| Current-Turn Task | Route / Scope |
| --- | --- |
| Original film, motion graphics, creative concept, or major narrative rework | `openmotion-director` |
| Redesigning local motion, pacing, or sound narrative, or evaluating creative quality | Scoped creative / review path in `openmotion-director`; sound can be designed alone even under picture lock |
| Adapting content into a selected editable template or source | `openmotion-template-to-video`, preserving as-is delivery and content-adaptation workflows |
| Explicitly rebuilding a reference video into a reusable template folder or ZIP | `video-to-template` |
| Rebuilding a video from real footage, or only a rendered file/URL exists with no editable project (even for small copy edits) | [`openmotion-recreate`](workflow-recreate.md), keeping existing recreation methods and digital measurements |
| Reference video provides style inspiration only | `openmotion-director` |
| Accepting the post-install first-experience invitation | `openmotion-template-to-video`; preserve the exact accepted template ID, native duration, standalone project, and editable preview; decide whether clarification is needed via [Accepted template selection](templates.md#accepted-template-selection) |

Resolve ambiguous requests using the user's goal and available assets; ask only about critical gaps that affect routing or factual accuracy. URLs and files are input formats, not an automatic signal to recreate. Verify template sources and exact IDs against [Templates Reference](templates.md); when an original film needs brief completion, use the intake and records workflow.

## Shared Source Across Local and MCP

Resolve relative links from this file's location. External hosts discover the same source documents via `resources/list` and load them via `resources/read`: this entry corresponds to the `production/start` workflow guide; shared pages use `production`'s `context`, `edit`, `production`, `native`, `verification`, `templates`, `intake`, and `portable`; specialist entry short IDs are `director`, `template`, `recreate`, and `video-to-template` (each reading `start`). The pinned engine reference is the pinned motion engine guide.

Existing workflow short IDs and shared document paths remain compatible, and legacy default `production/start` still routes to specialist entries; Phase 1 does not expose a standalone workflow-reading tool. Returned `references` provide exact addresses; track versions via `documentId`/`contentHash`, and reuse only full documents that were actually read and remain in context. Reading a guide starts no services, mutates no project, and does not prove execution compliance.
