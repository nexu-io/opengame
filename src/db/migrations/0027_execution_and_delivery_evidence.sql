-- Nullable operational evidence. A claim or turn start cannot backfill execution.
ALTER TABLE "tracking_turn_runs"
  ADD COLUMN "execution_observed_at" timestamptz,
  ADD COLUMN "delivered_project_versions" jsonb;
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "execution_observed_at" timestamptz;
--> statement-breakpoint
ALTER TABLE "work_usable_milestones"
  ADD COLUMN "verified_version_id" text,
  ADD COLUMN "verified_at" timestamptz;
