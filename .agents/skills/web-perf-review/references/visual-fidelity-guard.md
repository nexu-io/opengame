# Visual, Product, and Regression-Test Fidelity Guard

Performance optimizations fail when they quietly break product intent, degrade visible craft, or ship tests that cannot catch a regression. Check every item below before finishing an optimization.

## 1. Artwork Provenance and Slot Rules
- **Keep original product artwork sources:** When replacing heavy external images with local/CDN derivatives or a sprite atlas, preserve the exact curated asset set intended by design/product. Do not substitute unrelated fallback images just to reduce bytes.
- **Verify indexing and stride math:** When reducing repeated visual items (for example, 3D corridor rings `8 -> 6` or gallery batches), recompute deck strides and pinned slot indices so special brand tiles or featured cards are never silently skipped.
- **Keep full-resolution paths where users zoom or download:** Resize thumbnails and cards to their rendered slot density (`1x`–`2x` physical pixels), while preserving full-resolution assets for lightbox/enlarge or download actions.

## 2. Image Quality Restraint
- **Inspect 1:1 visual detail before lowering resolution or quality:** High-frequency textures (painterly brushstrokes, subtle sky grain, crisp UI screenshots) soften visibly under aggressive downscaling or low WebP quality (`q < 75`). When a smaller variant visibly blurs, keep the higher-resolution/quality tier for Retina screens and use `srcset`/`sizes` so smaller/1x screens avoid downloading it.
- **Never hide visual tradeoffs:** If removing blur, grain overlays, shadows, or animation rings changes appearance, take Before/After screenshots (`--screenshot`) and mark the item **Needs Design/PM sign-off**.

## 3. Product Behavior, Tracking, and Accessibility
- **Attribution and analytics:** Confirm campaign/CTA links keep all attribution, UTM, and product-source query parameters and event names intact.
- **Deduplication and suppression:** Confirm cross-session cookies, preview query overrides, embedded-host suppression, and modal-to-background pause synchronization still work.
- **Accessibility and user preferences:** Keep dialog focus management, Tab trapping, `Escape` dismissal, keyboard navigation, `prefers-reduced-motion: reduce`, and `Save-Data` behavior intact.
- **Single source of truth when code-splitting:** When extracting lightweight metadata out of a heavy catalog module to slim an entry chunk, make the lightweight module the single source of truth and re-import/spread it in the heavy module—never copy fields into two files that can drift.

## 4. Regression-Test Sanity Check
- **Prove the test fails on unoptimized behavior:** Before trusting a new performance test, verify which branch it actually executes.
  - *Classic trap:* Testing "0 idle `rAF` calls" on a component gated by `IntersectionObserver` without stubbing `IntersectionObserver` to report `isIntersecting: true`. The test stays on the hidden early-return branch and passes even with an always-on `rAF` loop!
- **Watch React effect cleanup dependencies:** When adding media cleanup (`video.removeAttribute('src'); video.load()`), ensure the cleanup runs on **unmount** (or when hiding), not on every intermediate source resolution that immediately wipes a newly resolved blob/object URL.
- **Prefer structural/deterministic guards over flaky wall-clock assertions:** Guard static import graphs (`shellBoundary.test.ts`), image byte budgets, absence of hotlink hosts, absence of forbidden heavy CSS selectors, and zero idle `rAF` calls in unit tests rather than asserting fragile millisecond timers in CI.
