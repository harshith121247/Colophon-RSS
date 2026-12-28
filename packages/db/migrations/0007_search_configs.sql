-- Search (Phase 7, ADR 0012). The extensions already exist where the stack's init script
-- ran; creating them here (both are trusted extensions) keeps fresh databases working.
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
-- Accent-insensitive, no word endings: for articles not in English.
CREATE TEXT SEARCH CONFIGURATION colophon_simple (COPY = simple);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION colophon_simple
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, simple;--> statement-breakpoint
-- Accent-insensitive with English stems ("running" finds "run").
CREATE TEXT SEARCH CONFIGURATION colophon_en (COPY = english);--> statement-breakpoint
ALTER TEXT SEARCH CONFIGURATION colophon_en
  ALTER MAPPING FOR hword, hword_part, word WITH unaccent, english_stem;
