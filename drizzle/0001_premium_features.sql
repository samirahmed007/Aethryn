CREATE TABLE "cache_entries" (
	"id" serial PRIMARY KEY NOT NULL,
	"hash" text NOT NULL,
	"provider_id" text DEFAULT '' NOT NULL,
	"model" text DEFAULT '' NOT NULL,
	"body" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "cache_entries_hash_unique" UNIQUE("hash")
);
--> statement-breakpoint
CREATE TABLE "key_usage" (
	"id" serial PRIMARY KEY NOT NULL,
	"key_id" integer NOT NULL,
	"day" text NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	"prompt_tokens" integer DEFAULT 0 NOT NULL,
	"completion_tokens" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_health" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"ok" integer DEFAULT 0 NOT NULL,
	"fail" integer DEFAULT 0 NOT NULL,
	"avg_latency_ms" integer DEFAULT 0 NOT NULL,
	"last_latency_ms" integer DEFAULT 0 NOT NULL,
	"open_until" integer DEFAULT 0 NOT NULL,
	"last_error" text DEFAULT '' NOT NULL,
	"last_ok_at" timestamp,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "allowed_models" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "blocked_models" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "rpm_limit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "daily_token_limit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "daily_request_limit" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "api_keys" ADD COLUMN "free_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "cache_expires_idx" ON "cache_entries" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "key_usage_idx" ON "key_usage" USING btree ("key_id","day");--> statement-breakpoint
CREATE UNIQUE INDEX "provider_health_idx" ON "provider_health" USING btree ("provider_id");