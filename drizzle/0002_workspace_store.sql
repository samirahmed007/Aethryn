CREATE TABLE "workspace_files" (
	"id" serial PRIMARY KEY NOT NULL,
	"root" text NOT NULL,
	"path" text NOT NULL,
	"content" text DEFAULT '' NOT NULL,
	"encoding" text DEFAULT 'utf8' NOT NULL,
	"size" integer DEFAULT 0 NOT NULL,
	"mtime" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_projects" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"kind" text DEFAULT 'chat' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"session_id" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_files_root_path_idx" ON "workspace_files" USING btree ("root","path");--> statement-breakpoint
CREATE INDEX "workspace_projects_updated_idx" ON "workspace_projects" USING btree ("updated_at");