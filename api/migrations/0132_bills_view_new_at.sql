-- When a bill became new in a saved view's digest (#1222). Set once, the first
-- write winning, and never cleared, so a view announces a bill at most once:
-- when it is stored, for a bill with no keyword match (a manual add, a
-- companion, an untracked bill), and at its first analysis or first permanent
-- skip for a keyword match. A later keyword match of a bill already stamped
-- leaves the stamp alone.
--
-- Nullable with no default, so the Worker still live while deploy.sh applies
-- this keeps inserting as before. Its rows have no stamp until the new Worker
-- writes one, and a row with none is not new in any view.
--
-- The backfill keys each bill as the view news did before this column: a
-- keyword match on new_match_at (NULL while it has no analysis), any other
-- bill on created_at. A keyword match permanently skipped never gets
-- new_match_at, and the view news announced it when stored, so it takes
-- created_at, or a later text would announce it again. It writes only rows
-- with no stamp, so running it again changes nothing.
ALTER TABLE bills ADD COLUMN view_new_at TEXT;

UPDATE bills
   SET view_new_at = CASE WHEN match_type = 'keyword'
                          THEN COALESCE(new_match_at, CASE WHEN ai_skip_reason IS NOT NULL THEN created_at END)
                          ELSE created_at END
 WHERE view_new_at IS NULL
   AND (match_type IS NOT 'keyword' OR new_match_at IS NOT NULL OR ai_skip_reason IS NOT NULL);
