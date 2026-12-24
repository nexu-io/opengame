import type * as React from "react";
import styles from "./CloseButton.module.css";

/**
 * Inline style plus the two CSS custom properties this component sets.
 * `CSSProperties` has no slot for custom properties, so this is the one
 * narrow, documented cast rather than a blanket `any`.
 */
type CloseButtonStyle = React.CSSProperties &
  Partial<Record<"--close-outline-color" | "--close-outline-offset", string>>;

/**
 * Single owning component for the viewer's "✕" dismiss control (V3). Every
 * call site previously drew its own plain `<button>` with its own size,
 * color and font-size; this component keeps those exact per-site values as
 * props instead of picking one shared look, so no call site's screenshot
 * changes. Positioning (absolute placement inside a card, flex layout
 * inside a pill, …) stays owned by the caller's own CSS module.
 */
export interface CloseButtonProps {
  onClick: () => void;
  ariaLabel: string;
  /** Omit for a non-square button that sizes to its glyph (CopyCurrentLink). */
  width?: number;
  height?: number;
  radius?: "circle" | "none";
  color?: string;
  /** Omit to keep `font: inherit` (CopyCurrentLink's close glyph). */
  fontSize?: number;
  focusOutlineColor?: string;
  focusOutlineOffset?: string;
  className?: string;
}

export function CloseButton({
  onClick,
  ariaLabel,
  width,
  height,
  radius = "circle",
  color,
  fontSize,
  focusOutlineColor,
  focusOutlineOffset,
  className,
}: CloseButtonProps) {
  return (
    <button
      type="button"
      className={className ? `${styles.close} ${className}` : styles.close}
      style={
        {
          width: width !== undefined ? `${width}px` : undefined,
          height: height !== undefined ? `${height}px` : undefined,
          borderRadius: radius === "circle" ? "50%" : undefined,
          color,
          fontSize: fontSize !== undefined ? `${fontSize}px` : undefined,
          "--close-outline-color": focusOutlineColor,
          "--close-outline-offset": focusOutlineOffset,
        } as CloseButtonStyle
      }
      onClick={onClick}
      aria-label={ariaLabel}
    >
      <span aria-hidden="true">✕</span>
    </button>
  );
}
