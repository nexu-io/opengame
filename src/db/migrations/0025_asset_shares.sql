-- OPEND-6768: read-only share links pinned to a single library asset version.
CREATE TABLE IF NOT EXISTS "asset_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"created_by_user_id" uuid,
	"slug" uuid NOT NULL,
	"status" varchar(16) DEFAULT 'active' NOT NULL,
	"rotation_version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	CONSTRAINT "asset_shares_slug_unique" UNIQUE("slug"),
	CONSTRAINT "chk_asset_shares_status" CHECK ("asset_shares"."status" IN ('active', 'stopped')),
	CONSTRAINT "chk_asset_shares_rotation_pos" CHECK ("asset_shares"."rotation_version" >= 1)
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "asset_shares" ADD CONSTRAINT "asset_shares_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "asset_shares" ADD CONSTRAINT "asset_shares_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "asset_shares" ADD CONSTRAINT "asset_shares_version_id_asset_versions_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."asset_versions"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "asset_shares" ADD CONSTRAINT "asset_shares_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "uq_asset_shares_workspace_asset_version" ON "asset_shares" USING btree ("workspace_id","asset_id","version_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_asset_shares_asset" ON "asset_shares" USING btree ("asset_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_asset_shares_version" ON "asset_shares" USING btree ("version_id");
