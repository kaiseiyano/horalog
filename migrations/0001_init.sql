-- All instants are unix seconds (UTC) floored to the minute.

-- Latest known display name per Discord user, for card titles (embed titles cannot render mentions).
CREATE TABLE users (
	user_id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
	id INTEGER PRIMARY KEY AUTOINCREMENT, -- the session id users type, shown as #42
	user_id TEXT NOT NULL,
	started_at INTEGER NOT NULL,
	ended_at INTEGER, -- NULL while live
	channel_id TEXT, -- where the card was posted
	message_id TEXT, -- the card
	card_claimed_at INTEGER, -- claim taken before the first post, so two requests cannot both post
	rev INTEGER NOT NULL DEFAULT 0, -- bumped by every change, lets card sync notice it rendered stale state
	created_by TEXT NOT NULL,
	updated_by TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL,
	deleted_at INTEGER, -- soft delete
	CHECK (ended_at IS NULL OR ended_at >= started_at)
) STRICT;

CREATE UNIQUE INDEX sessions_one_live_per_user ON sessions (user_id) WHERE ended_at IS NULL AND deleted_at IS NULL;
CREATE INDEX sessions_user_started ON sessions (user_id, started_at);

CREATE TABLE breaks (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	session_id INTEGER NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
	started_at INTEGER NOT NULL,
	ended_at INTEGER, -- NULL while live
	CHECK (ended_at IS NULL OR ended_at >= started_at)
) STRICT;

CREATE UNIQUE INDEX breaks_one_live_per_session ON breaks (session_id) WHERE ended_at IS NULL;
CREATE INDEX breaks_session ON breaks (session_id, started_at);
