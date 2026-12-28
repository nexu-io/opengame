-- Existing retakes have no reliable per-run amount and intentionally have no row.
CREATE TABLE IF NOT EXISTS tv_retake_reservations (
  workspace_id text NOT NULL,
  run_id text NOT NULL,
  quote_id text NOT NULL,
  amount bigint NOT NULL CHECK (amount >= 0),
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','committed','released')),
  release_reason text,
  PRIMARY KEY (workspace_id, run_id),
  FOREIGN KEY (workspace_id, run_id) REFERENCES tv_dag_runs ON DELETE CASCADE,
  FOREIGN KEY (workspace_id, quote_id) REFERENCES tv_quote_confirmations ON DELETE CASCADE,
  CHECK ((state = 'released') = (release_reason IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS tv_retake_reserved ON tv_retake_reservations(workspace_id, quote_id)
  WHERE state = 'reserved';
