-- Runs once when the Postgres data volume is first created.
-- Extensions the app relies on (CLAUDE.md §3): fuzzy search, accent-insensitive search,
-- and vector embeddings (used from Phase 11).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE EXTENSION IF NOT EXISTS vector;
