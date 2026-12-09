ALTER TABLE "game_web_publications" DROP CONSTRAINT IF EXISTS "game_web_publications_game_id_target_kind_unique";
--> statement-breakpoint
ALTER TABLE "game_web_publications" ADD CONSTRAINT "game_web_publications_workspace_owner_game_target_unique" UNIQUE("workspace_id", "owner_id", "game_id", "target_kind");
--> statement-breakpoint
ALTER TABLE "wechat_publish_states" DROP CONSTRAINT IF EXISTS "wechat_publish_states_workspace_id_game_id_key";
--> statement-breakpoint
ALTER TABLE "wechat_publish_states" DROP CONSTRAINT IF EXISTS "wechat_publish_states_workspace_id_game_id_unique";
--> statement-breakpoint
ALTER TABLE "wechat_publish_states" ADD CONSTRAINT "wechat_publish_states_workspace_owner_game_unique" UNIQUE("workspace_id", "owner_id", "game_id");
