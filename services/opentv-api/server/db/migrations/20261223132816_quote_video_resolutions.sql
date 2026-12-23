-- Deferred dispatch must use the catalog snapshot that was priced at confirmation.
ALTER TABLE tv_quote_confirmations
  ADD COLUMN IF NOT EXISTS video_resolutions jsonb NOT NULL DEFAULT '{}'::jsonb;
