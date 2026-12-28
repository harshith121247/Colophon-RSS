-- Hand-written: user_events is partitioned (ADR 0005), which drizzle-kit cannot manage.
-- Undo asks "was this group already undone?"; this partial index keeps that lookup cheap.
-- Created on the parent, so every monthly partition (present and future) gets it.
CREATE INDEX IF NOT EXISTS "user_events_undoes_idx" ON "user_events" ("undoes_group_id") WHERE "undoes_group_id" IS NOT NULL;
