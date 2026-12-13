-- 0053_session_sequence.sql
-- A session's number among its state's special sessions for its year (#1208),
-- so sessions that start in the same year have an order: newest year_start
-- first, then highest sequence. Regular sessions are 0. Each provider fills it
-- through its session refresh (SyncSession.sequence).
ALTER TABLE sessions ADD COLUMN sequence INTEGER NOT NULL DEFAULT 0;

-- Virginia (LIS): a special's session code ends in its number (20263 is 3).
UPDATE sessions SET sequence = CAST(substr(session_tag, 5) AS INTEGER)
WHERE provider = 'lis' AND special = 1 AND length(session_tag) = 5;

-- Maryland (MGA): the number after S (2026S2 is 2).
UPDATE sessions SET sequence = CAST(substr(session_tag, instr(session_tag, 'S') + 1) AS INTEGER)
WHERE provider = 'mga' AND special = 1 AND session_tag GLOB '[0-9][0-9][0-9][0-9]S[0-9]*';

-- LegiScan: the special's order by session_id among its state's specials for
-- the year. LegiScan's next session refresh reads the ordinal in each name,
-- which corrects a backfilled year whose ids run out of order.
UPDATE sessions SET sequence = (
  SELECT COUNT(*) FROM sessions o
  WHERE o.provider = sessions.provider AND o.state = sessions.state
    AND o.year_start = sessions.year_start AND o.special = 1
    AND o.session_id <= sessions.session_id
)
WHERE provider = 'legiscan' AND special = 1;
