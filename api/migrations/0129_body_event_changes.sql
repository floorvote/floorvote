-- Short-notice alerts for body events (#1076). A body event (the legislature's
-- own calendar) writes no feed event when it is posted, moved, or cancelled,
-- and a move's old date and time are not kept anywhere, so the hourly alert
-- job could not tell news from a row it had already seen. The hourly body
-- event sync now writes one row here per change the alert job cares about.
--
-- type: 'added' (a new event, or one that came back after a cancellation),
-- 'moved' (its date or time changed), 'cancelled', or 'agenda' (bills joined the
-- agenda of an event already posted, named in bill_ids as a JSON list). date and time are the
-- event's as the change left it, except for 'cancelled', where they are the
-- ones it had. prev_date and prev_time are set for 'moved' only.
--
-- The sync deletes rows older than 30 days, since only the last few days'
-- changes are ever read. event_uid names calendar_events.uid and has no
-- foreign key, since a change row outlives nothing it needs.
--
-- A new table, so nothing already stored changes, and a build that predates
-- it never names it.
--
-- No semicolons in these comments. api/test/helpers.ts splits migration files
-- on the statement terminator before it strips comment lines.
CREATE TABLE body_event_changes (
  id TEXT PRIMARY KEY,
  event_uid TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('added', 'moved', 'cancelled', 'agenda')),
  date TEXT,
  time TEXT,
  prev_date TEXT,
  prev_time TEXT,
  bill_ids TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX idx_body_event_changes_created ON body_event_changes (datetime(created_at));
