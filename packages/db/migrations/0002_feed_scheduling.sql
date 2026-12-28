ALTER TABLE "feeds" ADD COLUMN "redirect_target" text;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "redirect_hits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "claim_token" uuid;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "claimed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "subscriber_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "readers_active_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "feeds" ADD CONSTRAINT "feeds_redirect_hits_check" CHECK ("feeds"."redirect_hits" >= 0);--> statement-breakpoint
ALTER TABLE "feeds" ADD CONSTRAINT "feeds_subscriber_count_check" CHECK ("feeds"."subscriber_count" >= 0);