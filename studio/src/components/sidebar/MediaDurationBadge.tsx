import { formatDuration } from "./assetHelpers";

/** Shared duration treatment for project assets and catalog cards. */
export function MediaDurationBadge({ duration, className = "" }: {
  duration?: number | null;
  className?: string;
}) {
  const label = formatDuration(duration ?? 0);
  if (!label) return null;
  return (
    <span className={`text-[9px] font-medium leading-none px-1.5 py-[3px] rounded-sm bg-(--od-neutral-n11) text-(--od-neutral-n0) tabular-nums ${className}`}>
      {label}
    </span>
  );
}
