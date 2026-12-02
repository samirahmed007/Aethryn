CREATE TABLE "turn_events" (
	"job_id" text NOT NULL,
	"seq" integer NOT NULL,
	"ev" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "turn_jobs" (
	"id" text PRIMARY KEY NOT NULL,
	"chat_id" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"req" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"token" text DEFAULT '' NOT NULL,
	"segments" integer DEFAULT 0 NOT NULL,
	"seq" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp,
	"finish" text DEFAULT '' NOT NULL,
	"error" text DEFAULT '' NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "turn_events_job_seq_idx" ON "turn_events" USING btree ("job_id","seq");--> statement-breakpoint
CREATE INDEX "turn_jobs_updated_idx" ON "turn_jobs" USING btree ("updated_at");