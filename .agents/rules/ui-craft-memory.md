# UI Craft, Alignment & Product Copy Memory

Applies to all Studio UI, stylesheets, suggestion rails, Cloud/Code viewers, and user-facing Agent prompts in this repository. Keep these rules in lockstep with [AGENTS.md](../../AGENTS.md) and [docs/design-system.md](../../docs/design-system.md#ui-craft-and-anti-patterns-checklist).

## 1. Layout & Container Alignment
- **Match centered sibling container widths:** Companion bars above or below a centered input (`.om-sa-composer` inside `.om-sa-composer-wrap`) MUST share `width: 100%; max-width: var(--sa-composer-max-width); margin: 0 auto;` so left/right edges align flush with the composer box—never flush left against the viewport. Rely on parent flex `gap` instead of stacking redundant `margin-bottom`.
- **Single-row horizontal overflow rails:** Pill strips MUST use `flex-wrap: nowrap; overflow-x: auto; scrollbar-width: none; scroll-behavior: smooth;` with `ResizeObserver` overflow detection, circular scroll arrows (`IconButton`), vertical-wheel (`deltaY`) to horizontal `scrollLeft` conversion, `prefers-reduced-motion: reduce`, and theme-agnostic `mask-image` edge fades built strictly from `transparent` and `currentColor` (zero literal `#hex`/`rgb()`/`rgba()`).
- **Wrap long Tooltip text:** Shared `<Tooltip>` defaults to `whitespace-nowrap`. For any full-sentence explanation or prompt preview, always pass `label` + `description` (or `wrap` / `lines`) so the tooltip wraps cleanly within `max-w-[min(300px,calc(100vw-16px))]` instead of forming a wide single-line bar.
- **Never let `.om-card-stack` shrink-wrap cards/forms:** Override `justify-items: start` with `justify-items: stretch; width: 100%; min-width: 0;`.
- **Control height & flex-column parity:** Paired inputs (`.om-field`), `Select` triggers, and buttons MUST share `--motion-control` (`32px`) via `.om-control-row` or matching `height: var(--motion-control)` and keep buttons single-row (`white-space: nowrap; flex-shrink: 0;`). Direct children of scrollable `flex-direction: column` lists MUST set `flex-shrink: 0`, uniform height, and `text-align: left`. Use CSS `@container` queries inside nested side-by-side panes.

## 2. Surfaces, Borders, Hover & Focus
- **Borderless tonal fills over stroked boxes:** Use borderless (`border: 0`), rounded (`--motion-radius-xl`) tonal fills (`--motion-inset`, `color-mix(...)`) across stream notices, approvals, pills, and action cards. Use `Button variant="plain"` (never bordered `.om-button` / `variant="secondary"`) inside cards/banners. Never nest bordered boxes inside bordered boxes or nest `menuClasses.panel` inside `<Popover>`.
- **Zero inner input outlines:** Bare `<input>` / `<textarea>` elements inside rounded search, URL, or pill wrappers MUST set `data-panel-search-input` and suppress `:is(:focus, :focus-visible)` outlines at `:root[data-motion-ui][data-motion-studio]` specificity so only the outer wrapper owns `:focus-within`.
- **Single hover layer & quiet resting chrome:** Only the outer interactive container owns hover fill (`overflow: hidden`; inner icon buttons stay `background: transparent` on hover/active). Scrollbars use `data-scroll-reveal` (hidden at rest). Inline title edits stay transparent with only a subtle bottom hairline on focus.

## 3. Product-Grade Data, Code & Cloud Views
- **No raw JSON/text dumps:** Present Cloud/Backend views as structured sidebar-navigated modules (`Analytics`, `Database`, `Users`, `Storage`, `AI`, `Security`, `Usage`, `Settings`) with opt-in enable/init onboarding, column-aligned data tables, and compact KPI grids.
- **Full-featured Code viewer:** Provide in-file and workspace search, directional folder expand/collapse (`expand-up-down-line` / `contract-up-down-line`), multi-tab viewing, download, and `@file` reference back to Agent chat.
- **Global status lives in global chrome:** Surface runtime health once in global chrome (sidebar pill/dot) rather than repeating banners or raw CLI instructions across sub-tabs; tuck setup commands inside `<details>`.

## 4. Plain Product Language for Non-Coders
- **Zero developer jargon in primary UI or suggested queries:** Write every visible label, button, status badge, and follow-up suggestion in everyday consumer-product terms (e.g., *Turn on online data & cloud*, *Add user login & profiles*, *Save player progress*, *Add global leaderboard*, *Check data privacy & safety*, *Publish & share*). Never expose `RLS`, `CLI/MCP`, `BYOK`, `SFX`, `CTA`, `Supabase`, `Edge Function`, `optimistic locking`, or `Wire ...` in primary copy.

## 5. Tokens, Icons, Controls & i18n Gates
- **Verified tokens & colors only:** Verify every `--motion-*` token exists in `packages/design-system/tokens.json` (use `--motion-warning`, not `--motion-warn`). Never emit `#hex`, `rgb()`, `rgba()`, `hsl()`, or `backdrop-filter`.
- **Verified icons & shared controls:** Verify icon names against `packages/design-system/icons.svg` and reuse `open-design-ui` (`Button`, `IconButton`, `Slider`) instead of native `<button>` / `<input type="range">`.
- **10-locale parity & live check:** Update all 10 non-English locales in `studio/src/i18n/*-ui.json` without conflicting with `zh-CN.json`, run `npm run check`, and verify both light/dark themes and wide/narrow widths in a real browser.
