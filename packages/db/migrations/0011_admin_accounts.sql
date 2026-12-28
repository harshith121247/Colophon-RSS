ALTER TABLE "users" ADD COLUMN "is_admin" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "max_subscriptions" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "ai_tokens_per_month" integer;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_max_subscriptions_check" CHECK ("users"."max_subscriptions" >= 0);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_ai_tokens_check" CHECK ("users"."ai_tokens_per_month" >= 0);