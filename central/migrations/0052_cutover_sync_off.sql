-- 0052_cutover_sync_off.sql
-- A cutover confirmed without its first sync (#1085) writes the new provider's
-- sessions with their sync switched off. This records which sessions it
-- switched off, as a JSON array of session ids, so an undo switches exactly
-- those back on and leaves a switch an operator set by hand alone.
ALTER TABLE cutovers ADD COLUMN sync_off_json TEXT NOT NULL DEFAULT '[]';
