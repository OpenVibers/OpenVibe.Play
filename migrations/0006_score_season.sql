-- phase: expand
-- A round's season and the world version it was played on, as the game posted them with its scores. Both are
-- optional: rows posted before this (and posts that name neither) stay null, keep counting on the all-scores boards,
-- and are in no season's board. A season board reads one season's rows of one board, in time order.
ALTER TABLE play_scores ADD COLUMN season text COLLATE "C" CHECK (season IS NULL OR season ~ '^[a-z0-9][a-z0-9._-]{0,39}$');
ALTER TABLE play_scores ADD COLUMN world_version text COLLATE "C" CHECK (world_version IS NULL OR world_version ~ '^[A-Za-z0-9][A-Za-z0-9._:+-]{0,127}$');
CREATE INDEX play_scores_season ON play_scores (title_id, board_id, season, at) WHERE season IS NOT NULL;
