/**
 * Shared icon set for the public shared-artifact viewer chrome (dock, sidebar
 * header, share popover). Paths are copied verbatim from the final design
 * source (`可交互版 - Viewer - 分享评论1.0.html`) so every place that shows
 * "share", "collapse sidebar", "browse", or "comment" draws the same glyph
 * instead of a mix of stroke icons and plain glyph characters.
 */
type IconProps = { className?: string };

/** Outline cursor/arrow used for the dock's 「浏览」 (browse) mode segment. */
export function BrowseIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="m3 3 18 7-8 3-3 8Z" />
    </svg>
  );
}

/**
 * Filled comment-bubble icon. Reused wherever the design reuses one comment
 * glyph: the dock's 「评论」 segment and the comments rail header title.
 */
export function CommentIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
    >
      <path d="M2 8.99374C2 5.68349 4.67654 3 8.00066 3H15.9993C19.3134 3 22 5.69478 22 8.99374V21H8.00066C4.68659 21 2 18.3052 2 15.0063V8.99374ZM20 19V8.99374C20 6.79539 18.2049 5 15.9993 5H8.00066C5.78458 5 4 6.78458 4 8.99374V15.0063C4 17.2046 5.79512 19 8.00066 19H20ZM14 11H16V13H14V11ZM8 11H10V13H8V11Z" />
    </svg>
  );
}

/** Outline forward-arrow used for the rail header's share control. */
export function ShareIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="m14 3 7 7-7 7v-5C8 12 5 14 3 19c0-8 4-13 11-13Z" />
    </svg>
  );
}

/**
 * Outline panel-divider icon used for the single collapse/expand sidebar
 * control. One glyph covers both directions; the pressed state is conveyed
 * through `aria-expanded`, not a mirrored chevron.
 */
export function PanelToggleIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M15 4v16" />
    </svg>
  );
}

/** Up-arrow used by the comment composer's idle send button. */
export function SendArrowIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d="M12 20V4m-6 6 6-6 6 6" />
    </svg>
  );
}

/** Open-arc spinner glyph used by the comment composer's sending state. */
export function SendingArcIcon({ className }: IconProps) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 24 24"
      className={className}
    >
      <path d="M20 12a8 8 0 1 1-8-8" />
    </svg>
  );
}

/** Broken-link glyph for the status screen's E1/E3 (stopped/invalid) states. */
export function BrokenLinkIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M9.5 14.5L14.5 9.5M7.25 16.75L5.5 18.5A3.536 3.536 0 0 1 .5 13.5l4-4a3.536 3.536 0 0 1 5 0M16.75 7.25l1.75-1.75a3.536 3.536 0 0 1 5 5l-4 4a3.536 3.536 0 0 1-5 0M3 3l18 18"
        transform="scale(.82) translate(2.6 2.6)"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Retry glyph for the status screen's E2 (unavailable) state. */
export function StatusRefreshIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M19.1 8.25A8.2 8.2 0 1 0 20.2 15M19.1 8.25V3.8M19.1 8.25h-4.45"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
