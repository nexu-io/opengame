-- Mutable links keep only their latest snapshot. Preserve the source revision
-- of each explicitly published version, including updates on the same URL.
CREATE TABLE web_publication_versions (
  publication_id uuid NOT NULL REFERENCES game_web_publications(id) ON DELETE CASCADE,
  publication_version integer NOT NULL,
  account_id text NOT NULL,
  external_workspace_id text NOT NULL,
  source_revision text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (publication_id, publication_version)
);
--> statement-breakpoint
CREATE INDEX idx_publication_versions_time ON web_publication_versions(published_at);
