-- Hand-written: drizzle-kit cannot create partitioned tables (ADR 0005).
-- Must stay in sync with src/schema/partitioned.ts; the schema snapshot test catches drift.
-- Both tables are range-partitioned by month so old months can be dropped instantly.

-- Creates monthly partitions of `parent` from the current month through `months_ahead`
-- months ahead. Idempotent. A maintenance job calls it regularly (Phase 3 / 10); the
-- DEFAULT partition guarantees an insert never fails if that job falls behind.
CREATE OR REPLACE FUNCTION ensure_monthly_partitions(parent regclass, months_ahead integer)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  month_start date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
  partition_start date;
  partition_name text;
BEGIN
  FOR i IN 0..months_ahead LOOP
    partition_start := (month_start + make_interval(months => i))::date;
    partition_name := format('%s_y%sm%s', parent::text, to_char(partition_start, 'YYYY'), to_char(partition_start, 'MM'));
    IF to_regclass(partition_name) IS NULL THEN
      EXECUTE format(
        'CREATE TABLE %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
        partition_name,
        parent,
        partition_start::timestamptz,
        (partition_start + interval '1 month')::timestamptz
      );
    END IF;
  END LOOP;
END;
$$;
--> statement-breakpoint

-- Hook 1: the event log. Append-only; undo appends compensating events.
CREATE TABLE "user_events" (
  "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  "user_id" uuid NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "group_id" uuid NOT NULL,
  "type" text NOT NULL,
  "payload" jsonb NOT NULL,
  "source" text NOT NULL,
  "undoes_group_id" uuid,
  "occurred_at" timestamptz NOT NULL,
  PRIMARY KEY ("id", "occurred_at")
) PARTITION BY RANGE ("occurred_at");
--> statement-breakpoint
CREATE INDEX "user_events_user_time_idx" ON "user_events" ("user_id", "occurred_at" DESC);
--> statement-breakpoint
CREATE INDEX "user_events_group_idx" ON "user_events" ("group_id");
--> statement-breakpoint
CREATE TABLE "user_events_default" PARTITION OF "user_events" DEFAULT;
--> statement-breakpoint
SELECT ensure_monthly_partitions('user_events', 2);
--> statement-breakpoint

-- One row per fetch attempt; the raw body lives in object storage (hook 3).
CREATE TABLE "fetch_log" (
  "id" bigint GENERATED ALWAYS AS IDENTITY NOT NULL,
  "feed_id" bigint NOT NULL REFERENCES "feeds"("id") ON DELETE CASCADE,
  "fetched_at" timestamptz NOT NULL,
  "result" text NOT NULL,
  "status_code" integer,
  "error_class" text,
  "duration_ms" integer,
  "bytes" integer,
  "etag" text,
  "last_modified" text,
  "raw_object_key" text,
  PRIMARY KEY ("id", "fetched_at"),
  CONSTRAINT "fetch_log_result_check" CHECK ("result" IN ('ok', 'not_modified', 'error'))
) PARTITION BY RANGE ("fetched_at");
--> statement-breakpoint
CREATE INDEX "fetch_log_feed_time_idx" ON "fetch_log" ("feed_id", "fetched_at" DESC);
--> statement-breakpoint
CREATE TABLE "fetch_log_default" PARTITION OF "fetch_log" DEFAULT;
--> statement-breakpoint
SELECT ensure_monthly_partitions('fetch_log', 2);
