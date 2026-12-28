ALTER TABLE "entries" ADD COLUMN "removal_report" jsonb;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "extraction_status" text;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "extracted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "entries" ADD COLUMN "snapshot_key" text;--> statement-breakpoint
ALTER TABLE "feeds" ADD COLUMN "full_text_mode" text DEFAULT 'auto' NOT NULL;--> statement-breakpoint
CREATE INDEX "entries_sanitizer_version_idx" ON "entries" USING btree ("sanitizer_version");--> statement-breakpoint
ALTER TABLE "entries" ADD CONSTRAINT "entries_extraction_status_check" CHECK ("entries"."extraction_status" in ('ok', 'empty', 'paywalled', 'failed', 'skipped'));--> statement-breakpoint
ALTER TABLE "feeds" ADD CONSTRAINT "feeds_full_text_mode_check" CHECK ("feeds"."full_text_mode" in ('auto', 'always', 'never'));