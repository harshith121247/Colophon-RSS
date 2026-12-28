CREATE TABLE "subscription_stats" (
	"subscription_id" uuid PRIMARY KEY NOT NULL,
	"received" integer NOT NULL,
	"opened" integer NOT NULL,
	"starred" integer NOT NULL,
	"last_opened_at" timestamp with time zone,
	"computed_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "tidy_snoozed_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscription_stats" ADD CONSTRAINT "subscription_stats_subscription_id_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Hand-written: articles opened before openings were recorded. Until now an article was marked
-- read one at a time almost only by opening it, so nobody's favourite feeds start from zero.
INSERT INTO "user_events" ("user_id", "group_id", "type", "payload", "source", "occurred_at")
SELECT "user_id", gen_random_uuid(), 'entry.opened',
	jsonb_build_object('entryId', "payload"->'entryId', 'subscriptionId', "payload"->'subscriptionId'),
	'view', "occurred_at"
FROM "user_events" WHERE "type" = 'entry.read' AND "source" = 'user';
