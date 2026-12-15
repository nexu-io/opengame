CREATE TABLE IF NOT EXISTS "design_project_comments" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"project_id" varchar(64) NOT NULL,
	"comment_id" varchar(64) NOT NULL,
	"source_revision" varchar(128) NOT NULL,
	"status" varchar(16) DEFAULT 'open' NOT NULL,
	"author" varchar(16) DEFAULT 'user' NOT NULL,
	"file_path" varchar(512) NOT NULL,
	"comment_revision" integer DEFAULT 1 NOT NULL,
	"preview_png" text,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pk_design_project_comments" PRIMARY KEY("workspace_id","user_id","project_id","comment_id")
);--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "design_project_comments" ADD CONSTRAINT "fk_design_project_comments_project" FOREIGN KEY ("workspace_id","user_id","project_id") REFERENCES "public"."design_projects"("workspace_id","user_id","project_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_design_project_comments_project_status" ON "design_project_comments" USING btree ("workspace_id","user_id","project_id","status","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_design_project_comments_revision" ON "design_project_comments" USING btree ("workspace_id","user_id","project_id","source_revision");--> statement-breakpoint
INSERT INTO "design_project_comments" (
	"workspace_id",
	"user_id",
	"project_id",
	"comment_id",
	"source_revision",
	"status",
	"author",
	"file_path",
	"comment_revision",
	"data",
	"created_at",
	"updated_at"
)
SELECT
	dp."workspace_id",
	dp."user_id",
	dp."project_id",
	elem->>'id',
	COALESCE(NULLIF(elem->>'sourceRevision', ''), '0'),
	COALESCE(NULLIF(elem->>'status', ''), 'open'),
	COALESCE(NULLIF(elem->>'author', ''), 'user'),
	COALESCE(NULLIF(elem->'anchor'->>'filePath', ''), 'index.html'),
	GREATEST(1, COALESCE((elem->>'commentRevision')::integer, 1)),
	elem,
	COALESCE(to_timestamp(((elem->>'createdAt')::double precision) / 1000.0), dp."created_at"),
	COALESCE(to_timestamp(((elem->>'updatedAt')::double precision) / 1000.0), dp."updated_at")
FROM "design_projects" dp
CROSS JOIN LATERAL jsonb_array_elements(
	CASE WHEN jsonb_typeof(dp."comments") = 'array' THEN dp."comments" ELSE '[]'::jsonb END
) AS elem
WHERE elem->>'id' IS NOT NULL AND elem->>'id' <> ''
ON CONFLICT ("workspace_id","user_id","project_id","comment_id") DO NOTHING;
