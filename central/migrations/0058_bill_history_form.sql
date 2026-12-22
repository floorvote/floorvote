-- 0058_bill_history_form.sql
-- The form of the history the bill's last finished ingest stored, as its provider named
-- it (CentralMeasure.historyForm): 'lis-events' for a Virginia history merged from the LIS
-- event API (#1318). The ingest writes it in the same batch as the history, so the two
-- commit together. Core reports no action added for a reworded or filled-in history line
-- while the form changes (docs/internal/sync-pipeline.md, "History form change").
-- NULL is the plain form every provider wrote before this migration.
-- Additive: a Worker from before this migration never reads or writes it, so it applies
-- before or after the deploy.
ALTER TABLE bills ADD COLUMN history_form TEXT;
