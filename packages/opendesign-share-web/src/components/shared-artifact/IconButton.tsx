import * as React from "react";

/**
 * Single owning component for the viewer's 24/26px icon-only chrome
 * controls (V3: rail header collapse toggle, floating collapse toggle,
 * share trigger). Deliberately unstyled — every call site keeps supplying
 * its own class (`styles.iconControl`, responsive via the 1024px rail vs.
 * floating breakpoint in `shared-artifact.module.css`), so this component
 * only removes the repeated `<button type="button">` boilerplate, not the
 * pixel values.
 */
export type IconButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement>;

export const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ type = "button", children, ...props }, ref) => (
    <button ref={ref} type={type} {...props}>
      {children}
    </button>
  ),
);
IconButton.displayName = "IconButton";
