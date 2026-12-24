import { Button } from "@/components/ui/button";
import { useI18n } from "@/lib/i18n-context";
import { useShareAuthSession } from "@/lib/share-auth-client";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import cardShellStyles from "./CardShell.module.css";
import { CloseButton } from "./CloseButton";
import styles from "./CopyCurrentLink.module.css";
import { IconButton } from "./IconButton";
import { ShareIcon } from "./icons";

/** V5 only: copies the host page address, never creates or republishes a share. */
export function CopyCurrentLink({
  iconClassName,
  floating = false,
}: { iconClassName?: string; floating?: boolean }) {
  const { t } = useI18n();
  const session = useShareAuthSession();
  // Only a settled, explicitly anonymous server session warrants this hint.
  const showSignInHint =
    session.isSuccess &&
    !session.isFetching &&
    session.data.authenticated === false;
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const pending = useRef(false);
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "copying" | "copied" | "failed">(
    "idle",
  );

  useEffect(() => {
    if (state !== "copied" && state !== "failed") return;
    if (
      document.activeElement === document.body &&
      panel.current?.matches(":popover-open")
    ) {
      copyButton.current?.focus();
    }
  }, [state]);

  useEffect(() => {
    if (!open) return;
    const close = () => panel.current?.hidePopover();
    // Native light-dismiss cannot observe clicks inside the opaque artifact.
    // Focus entering its browsing context blurs the host; no frame access needed.
    const frameFocus = () => {
      if (document.activeElement instanceof HTMLIFrameElement) close();
    };
    window.addEventListener("blur", frameFocus);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("blur", frameFocus);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  function position() {
    const button = trigger.current;
    const popover = panel.current;
    if (!button || !popover) return;
    const anchor = button.getBoundingClientRect();
    const rail = button
      .closest("[data-share-comments-rail]")
      ?.getBoundingClientRect();
    // Chain-2 V5: rail top60/right12. VS2 has no specified open-panel
    // position; anchor the same card below its existing 24px share control.
    popover.style.left = `${Math.max(12, (rail && !floating ? rail.right - 12 : anchor.right) - 280)}px`;
    popover.style.top = `${rail && !floating ? rail.top + 60 : anchor.bottom + 8}px`;
  }

  async function copy() {
    if (pending.current) return;
    pending.current = true;
    setState("copying");
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState("copied");
    } catch {
      setState("failed");
    } finally {
      pending.current = false;
    }
  }

  return (
    <>
      <IconButton
        ref={trigger}
        className={iconClassName}
        aria-label={t("share.page.share")}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        popoverTarget={id}
        onClick={position}
      >
        <ShareIcon />
      </IconButton>
      {createPortal(
        <dialog
          ref={panel}
          id={id}
          popover="auto"
          aria-label={t("share.page.shareLink")}
          className={`${cardShellStyles.shell} ${styles.panel}`}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            panel.current?.hidePopover();
            queueMicrotask(() => trigger.current?.focus());
          }}
          onToggle={(event) => {
            const expanded = event.newState === "open";
            setOpen(expanded);
            if (expanded) {
              position();
              address.current?.focus();
              address.current?.select();
            } else {
              // Native light-dismiss only closes; restore its keyboard entry point.
              trigger.current?.focus();
            }
          }}
        >
          <div className={styles.heading}>
            <span>{t("share.page.shareLink")}</span>
            <CloseButton
              ariaLabel={t("share.page.closeShare")}
              color="#a0a0a0"
              onClick={() => {
                panel.current?.hidePopover();
                trigger.current?.focus();
              }}
            />
          </div>
          <input
            ref={address}
            className={styles.address}
            aria-label={t("share.page.shareLink")}
            readOnly
            value={window.location.href}
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            ref={copyButton}
            type="button"
            variant="dark-pill"
            className={styles.button}
            disabled={state === "copying"}
            onClick={copy}
          >
            {t(
              state === "copying"
                ? "share.page.copyingLink"
                : "share.page.copyLink",
            )}
          </Button>
          {showSignInHint ? (
            <p className={styles.description}>
              {t("share.page.shareDescription")}
            </p>
          ) : null}
          <output className={styles.feedback}>
            {state === "copied"
              ? t("share.page.copiedLink")
              : state === "failed"
                ? t("share.page.copyFailed")
                : null}
          </output>
        </dialog>,
        document.body,
      )}
    </>
  );
}
