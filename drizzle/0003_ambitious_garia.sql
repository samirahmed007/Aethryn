CREATE TABLE "agent_sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"epoch" integer DEFAULT 0 NOT NULL,
	"transcript" text DEFAULT '[]' NOT NULL,
	"plan" text DEFAULT '[]' NOT NULL,
	"todos" text DEFAULT '[]' NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"project_id" text DEFAULT '' NOT NULL,
	"steps" integer DEFAULT 0 NOT NULL,
	"compactions" integer DEFAULT 0 NOT NULL,
	"continuations" integer DEFAULT 0 NOT NULL,
	"workspace" text DEFAULT '' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "epoch" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "chats" ADD COLUMN "project_id" text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX "agent_sessions_updated_idx" ON "agent_sessions" USING btree ("updated_at");