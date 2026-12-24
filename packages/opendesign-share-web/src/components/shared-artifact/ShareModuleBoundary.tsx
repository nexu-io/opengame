import { useI18n } from "@/lib/i18n-context";
import { Component, type ReactNode } from "react";

export function ShareModuleFailure({ children }: { children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <section role="alert" data-share-module-error="">
      <p>{t("share.comment.loadFailed")}</p>
      {children}
      <button type="button" onClick={() => window.location.reload()}>
        {t("share.update.refresh")}
      </button>
    </section>
  );
}
/** A comment module failure must never tear down an independently authorized preview. */
export class ShareModuleBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed
      ? (this.props.fallback ?? <ShareModuleFailure />)
      : this.props.children;
  }
}
