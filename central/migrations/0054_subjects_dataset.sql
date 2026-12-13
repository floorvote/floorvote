-- 0054_subjects_dataset.sql
-- The weekly subject refresh from each session's bulk dataset (#1201). LegiScan
-- adds subjects to a bill without moving its change_hash, so the dataset is
-- read for every synced session, roll calls or not, and its hash is kept apart
-- from the vote load's: a session can be due for one and not the other.
ALTER TABLE sessions ADD COLUMN subjects_dataset_hash TEXT;
ALTER TABLE sessions ADD COLUMN subjects_checked_at TEXT;
