ALTER TABLE tv_jobs ADD COLUMN IF NOT EXISTS error_code text;
ALTER TABLE tv_jobs ADD COLUMN IF NOT EXISTS error_message text;
