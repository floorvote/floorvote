-- The instance's copy of central's session order gains the order of past sessions
-- across states (#1329). past_rank is NULL for a current session. For a past one it
-- is the end year's place among the past end years, most recent first, times 100,
-- plus the session's place among that state's past sessions of the same end year in
-- the state's own order. Past sessions from different states that ended in the same
-- year and sit at the same place tie, as current sessions do. The hourly refresh
-- writes it with the rest of the row. This backfills the rows already stored, so a
-- bill list sorts right before the next refresh. The backfill touches only rows with
-- no rank, so running it again changes nothing.
--
-- No semicolons in these comments. api/test/helpers.ts splits migration files
-- on the statement terminator before it strips comment lines.
ALTER TABLE legislative_sessions ADD COLUMN past_rank INTEGER;

UPDATE legislative_sessions
   SET past_rank = (
     SELECT r.band * 100 + MIN(r.place, 99)
       FROM (
         SELECT state, session_id,
                DENSE_RANK() OVER (ORDER BY year_end DESC) - 1 AS band,
                ROW_NUMBER() OVER (PARTITION BY state, year_end ORDER BY position) - 1 AS place
           FROM legislative_sessions
          WHERE current = 0
       ) r
      WHERE r.state = legislative_sessions.state AND r.session_id = legislative_sessions.session_id
   )
 WHERE current = 0 AND past_rank IS NULL;
