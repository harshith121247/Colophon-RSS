ALTER TABLE "entries" ADD COLUMN "source_summary_html" text;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "source_content_html" text;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "published_at_estimated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "update_period_seconds" integer;