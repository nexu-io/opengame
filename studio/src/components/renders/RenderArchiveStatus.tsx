import { useEffect, useState } from "react";
import { Button } from "open-design-ui/button";
import { RemixIcon } from "../../icons/RemixIcons";
import { useI18n } from "../../i18n/I18n";
import { useCloudDisklessMode } from "../../utils/cloudRuntime";
import { useOptionalWorkspaceChrome } from "../../motion/WorkspaceChromeContext";
import { readRenderArchive, type RenderArchive } from "./renderQueueState";

const POLL_MS = 4_000;
/** Polls long enough for an unfinished save to become stale, so its retry action appears. */
const POLL_LIMIT = 180;
/** A save still queued or running after this long has likely lost its queue job, so the user may request it again. */
const STALE_SAVE_MS = 10 * 60_000;

/**
 * Whether a finished cloud export was saved to Assets (OPEND-6767). The server saves every completed export; this row
 * follows that save and lets the user retry a failed one or save an export that finished before saving existed.
 */
export function RenderArchiveStatus({ jobId, archive, onError }: {
  jobId: string;
  /** Undefined when not reported yet; null when the server reported the video was never saved. */
  archive?: RenderArchive | null;
  onError: (message: string) => void;
}) {
  const { t } = useI18n();
  const cloud = useCloudDisklessMode();
  const chrome = useOptionalWorkspaceChrome();
  const [current, setCurrent] = useState(archive ?? undefined);
  const [checked, setChecked] = useState(archive !== undefined);
  const [saving, setSaving] = useState(false);
  /** Bumped by each save request so polling restarts even when the state it reports is unchanged. */
  const [requests, setRequests] = useState(0);

  useEffect(() => {
    if (archive !== undefined) {
      setCurrent(archive ?? undefined);
      setChecked(true);
    }
  }, [archive]);

  const pending = current ? current.state === "queued" || current.state === "running" : !checked;
  useEffect(() => {
    if (!cloud || !pending) return;
    let cancelled = false;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      attempts += 1;
      try {
        const res = await fetch(`/motion-api/exports/${encodeURIComponent(jobId)}`, { credentials: "same-origin" });
        if (res.ok) {
          const body = await res.json() as { job?: { archive?: unknown } };
          if (cancelled) return;
          setCurrent(readRenderArchive(body.job?.archive));
          setChecked(true);
        }
      } catch {
        // The next poll tries again; the row keeps its last known state.
      }
      if (!cancelled && attempts < POLL_LIMIT) timer = setTimeout(() => void poll(), POLL_MS);
    };
    timer = setTimeout(() => void poll(), current ? POLL_MS : 1_500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [cloud, jobId, pending, requests]);

  if (!cloud || !checked) return null;

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`/motion-api/exports/${encodeURIComponent(jobId)}/archive`, {
        method: "POST",
        credentials: "same-origin",
      });
      const body = await res.json().catch(() => ({})) as { archive?: unknown };
      const next = res.ok ? readRenderArchive(body.archive) : undefined;
      if (!next) throw new Error("save failed");
      setCurrent(next);
      setRequests((count) => count + 1);
    } catch {
      onError("Could not save to Assets. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  const tooLarge = current?.state === "failed" && current.errorCode === "ASSET_TOO_LARGE";
  const stale = (current?.state === "queued" || current?.state === "running") && Date.now() - current.updatedAt > STALE_SAVE_MS;
  const canSave = !current || (current.state === "failed" && !tooLarge) || stale;
  const message = !current
    ? "Not saved to Assets"
    : current.state === "completed"
      ? "Saved to Assets"
      : current.state === "failed"
        ? tooLarge ? "Too large to save to Assets" : "Could not save to Assets"
        : "Saving to Assets…";

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-step-11 text-text-4">
      <RemixIcon
        name={current?.state === "completed" ? "checkbox-circle-line" : current?.state === "failed" ? "alert-line" : "film-line"}
        size={14}
      />
      <span>{t(message)}</span>
      {current?.state === "completed" && chrome && (
        <Button size="sm" variant="ghost" onClick={() => chrome.openAssets()}>{t("View in Assets")}</Button>
      )}
      {canSave && (
        <Button size="sm" variant="secondary" disabled={saving} onClick={() => void save()}>
          {t(saving ? "Saving…" : current ? "Try again" : "Save to Assets")}
        </Button>
      )}
    </div>
  );
}
