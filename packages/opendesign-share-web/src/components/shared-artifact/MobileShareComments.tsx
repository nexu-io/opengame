import { useI18n } from "@/lib/i18n-context";
import { type ReactNode, useEffect, useRef } from "react";
import styles from "./MobileShareComments.module.css";
import { CommentIcon } from "./icons";

/** Read-only presentation; transport and selection remain owned by the route. */
export function MobileShareComments({
  open,
  count,
  detail,
  children,
  onOpen,
  onClose,
}: {
  open: boolean;
  count?: number;
  detail: boolean;
  children: ReactNode;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const entry = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const closeCurrent = useRef(onClose);
  closeCurrent.current = onClose;
  useEffect(() => {
    if (!open) return;
    close.current?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeCurrent.current();
      entry.current?.focus();
    };
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [open]);
  const title = t("share.page.commentsCount")
    .replace(/\s*\{count\}/, "")
    .trim();
  return (
    <>
      <button
        ref={entry}
        type="button"
        className={styles.entry}
        data-share-mobile-entry=""
        aria-expanded={open}
        aria-controls="share-mobile-comments"
        onClick={onOpen}
      >
        <CommentIcon />
        {title}
        {count ? <span data-share-mobile-count="">{count}</span> : null}
      </button>
      {open ? (
        <dialog
          open
          id="share-mobile-comments"
          aria-label={detail ? t("share.comment.details") : title}
          className={styles.sheet}
          data-share-mobile-sheet={
            detail ? "detail" : count === 0 ? "empty" : "list"
          }
        >
          <div className={styles.grab} />
          <header className={styles.header}>
            <span>
              <CommentIcon />
              {detail ? t("share.comment.details") : title}
              {!detail && count ? <small>{count}</small> : null}
            </span>
            <button
              ref={close}
              type="button"
              aria-label={t("share.page.collapseComments")}
              onClick={() => {
                onClose();
                entry.current?.focus();
              }}
            >
              ×
            </button>
          </header>
          <div className={styles.body}>{children}</div>
          <p className={styles.note} data-share-mobile-instruction="">
            {t("share.mobile.readOnlyInstruction")}
          </p>
        </dialog>
      ) : null}
    </>
  );
}
