-- A turn receipt and its latest committed display snapshot outlive the replay window.
CREATE TABLE game_tasks (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  chat_id varchar(200) NOT NULL,
  task_id varchar(200) NOT NULL,
  input_hash text NOT NULL,
  chat_version integer NOT NULL,
  seq integer NOT NULL CHECK (seq > 0),
  terminal boolean NOT NULL,
  snapshot jsonb NOT NULL,
  PRIMARY KEY (workspace_id, user_id, chat_id, task_id),
  FOREIGN KEY (workspace_id, user_id, chat_id)
    REFERENCES agent_chats(workspace_id, user_id, chat_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE game_task_events (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  chat_id varchar(200) NOT NULL,
  task_id varchar(200) NOT NULL,
  seq integer NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id, user_id, chat_id, task_id, seq),
  FOREIGN KEY (workspace_id, user_id, chat_id, task_id)
    REFERENCES game_tasks(workspace_id, user_id, chat_id, task_id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE INDEX game_task_events_created ON game_task_events(created_at);
