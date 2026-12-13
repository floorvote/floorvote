-- Rename the tenant login table so it can't be misread beside legislative sessions (#1211).
-- RENAME keeps every row and the idx_sessions_user_id index, so nobody is signed out.
-- Central's own sessions table (legislative sessions) is a different database and keeps its name.
ALTER TABLE sessions RENAME TO user_sessions;
