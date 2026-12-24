CREATE TABLE users (
  uid TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;

-- The id is also the invite code.
CREATE TABLE leagues (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE members (
  league_id TEXT NOT NULL REFERENCES leagues (id) ON DELETE CASCADE,
  uid TEXT NOT NULL REFERENCES users (uid),
  PRIMARY KEY (league_id, uid)
) WITHOUT ROWID;

CREATE INDEX members_by_uid ON members (uid);

-- One row per player, league and season, with picks as {"game id": "team"}. D1 bills by
-- rows read, and standings read every pick: a row per pick would cost hundreds of times more.
CREATE TABLE entries (
  league_id TEXT NOT NULL REFERENCES leagues (id) ON DELETE CASCADE,
  season TEXT NOT NULL,
  uid TEXT NOT NULL,
  picks TEXT NOT NULL,
  PRIMARY KEY (league_id, season, uid)
) WITHOUT ROWID;

-- A single row: the season's weekends and games as JSON, read by almost every request.
CREATE TABLE schedule (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  json TEXT NOT NULL
);
