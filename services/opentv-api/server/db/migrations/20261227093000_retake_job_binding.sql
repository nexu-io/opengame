-- Nullable for earlier reservations. No backfill or changes to the jobs table.
ALTER TABLE tv_retake_reservations
  ADD COLUMN IF NOT EXISTS retake_job_id text,
  ADD COLUMN IF NOT EXISTS binding_sha256 text;
