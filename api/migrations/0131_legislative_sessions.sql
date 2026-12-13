-- The instance's copy of central's session order (#1207). Central says, for each
-- state the instance covers, its sessions in the state's order and which of them
-- are current (central/src/lib/sessionOrder.ts). The hourly job replaces a state's
-- rows with central's answer, so the bill list can sort a pre-filed next session
-- above an ended one and the priority warning can tell an ended session from a
-- current one, with no call to central at read time.
--
-- session_id is text because bills.session_id is, and it is the provider's id as
-- central names it. position is the session's place in its state's order, 0 for
-- the newest. current is 1 for a session that is current. refreshed_at is when the
-- job last wrote the row.
--
-- An instance with no rows here (central never reached) sorts the list as it did
-- before this table. A new table, so nothing already stored changes, and a build
-- that predates it never names it.
--
-- No semicolons in these comments. api/test/helpers.ts splits migration files
-- on the statement terminator before it strips comment lines.
CREATE TABLE legislative_sessions (
  state TEXT NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  year_start INTEGER NOT NULL,
  year_end INTEGER NOT NULL,
  special INTEGER NOT NULL DEFAULT 0,
  sequence INTEGER NOT NULL DEFAULT 0,
  sine_die INTEGER NOT NULL DEFAULT 0,
  current INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL,
  refreshed_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (state, session_id)
);
