-- Existing sessions start at zero. Older servers ignore the additive column.
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "workspace_revision" integer NOT NULL DEFAULT 0;
