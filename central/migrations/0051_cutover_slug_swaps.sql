-- 0051_cutover_slug_swaps.sql
-- A cutover whose old session holds no bills afterwards gives the new session
-- the plain slug and renames the old one (#1084). This records each swap, as
-- JSON, so an undo can put both sessions' slugs back as they were.
ALTER TABLE cutovers ADD COLUMN slug_swaps_json TEXT NOT NULL DEFAULT '[]';
