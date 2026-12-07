-- pseudo_events DDL for the openmusic-analytics D1 database (quick-261122-pseudo).
-- GENERATED COPY of PSEUDO_EVENTS_DDL + PSEUDO_EVENTS_INDEXES in
-- src/lib/services/pseudo-events.ts — pinned equal by
-- src/lib/services/pseudo-events-sql.test.ts. Idempotent (IF NOT EXISTS).
-- Applied by scripts/pseudo-analytics/launch.sh before the flag flips.
CREATE TABLE IF NOT EXISTS pseudo_events (
	pseudo_id TEXT NOT NULL,
	action TEXT NOT NULL,
	day TEXT NOT NULL,
	ts INTEGER NOT NULL,
	song_id TEXT NOT NULL DEFAULT '',
	title TEXT NOT NULL DEFAULT '',
	artist TEXT NOT NULL DEFAULT '',
	source TEXT NOT NULL DEFAULT '',
	query TEXT NOT NULL DEFAULT '',
	stage TEXT NOT NULL DEFAULT '',
	app_version TEXT NOT NULL DEFAULT '',
	platform TEXT NOT NULL DEFAULT '',
	country TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS pseudo_events_day_pid ON pseudo_events (day, pseudo_id);
CREATE INDEX IF NOT EXISTS pseudo_events_action_day ON pseudo_events (action, day);
