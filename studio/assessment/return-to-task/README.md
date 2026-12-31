# Return to the original task

This assessment is an opt-in, Chinese-language design fixture on the existing image creation page. From the repository root, run `node studio/assessment/return-to-task/make-preview.mjs` with the pinned Node version and npm. This installs missing dependencies, builds the preview and starts Studio. Open the localhost URL printed at the end. Use `--reuse-build` only when the last build was the assessment build and the source is unchanged. The standard `npm run build:studio` removes the fixture from the shipped module graph.

1. Select the offer above the composer. Compare all five plans and both billing cycles. Pay with the simulated card. No real credentials are needed.
2. Check that confirmation restores the same draft, reference image and settings. Approve generation, compare the art and inspect the debit beside the result.
3. Use the review toolbar to jump to the four return modes, low-balance paths, owner handoff or billing exceptions. Switch between dark and paper themes.
4. Select the return-to-workspace control in the preview header to exit. The first scenario uses the current prompt when available. Only an explicit transfer copies edits to the actual image draft, preserving existing text. No purchase, model selection, file upload or submission is transferred.

The reference and result images for *Tidal Letter* were created with Seedream 5.5. Comparing these local images and simulating checkout do not submit a model job.

## Isolation

The lazy fixture is compiled only in Vite mode `design-assessment`. It also requires a loopback host, a non-Cloud image dock and `?previewGate=journey`. It cannot replace a live checkout. The scenario editor, usage records, payment and illustrations are fixed local examples. The checkout receives only enumerated task context and a sandboxed reply is accepted only from the current frame. Review notes are browser-local. The mock never writes to the account, service or attribution pipeline.

The assessment uses Open Design UI components, shared Studio assets and the repository token source. Localized review content and the pricing snapshot live in `fixtures/`. They are isolated from the shipping locale bundles. The sandboxed pricing HTML is the local membership design with a host message adapter. Prices are the December 2026 exercise snapshot. A live implementation would keep the canonical plans route and the server's billing truth, check ownership and reconcile the original operation before allowing a retry. The browser-only duplicate guard does not replace a server idempotency key.

## Deterministic verification

Run `node --experimental-strip-types --test tests/return-to-task-assessment.test.ts`. Standard checks still apply, including Studio type checking, the design checks, affected Studio tests and a normal production build.
