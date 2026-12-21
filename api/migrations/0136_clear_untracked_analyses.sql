-- Clear the analyses that forced analyses left on bills an instance never tracked (#1297).
-- Until #1095, central told every instance linked to a bill to analyze it whenever one
-- instance asked, so an instance could hold a summary, score, and tags on a bill with no
-- match type. This runs once the clearing that untracking does (#1296): the same columns
-- return to the state of an unanalyzed monitored bill, and the group tags follow by the
-- bills_group_tags triggers, which fire on the tags, ai_processed_at, and tenant_summary
-- changes below. Group subjects read the group's lead bill and need no change.
--
-- A bill is cleared when it has no match type, has an analysis or a permanent skip
-- (ai_processed_at, tenant_summary, ai_skip_reason, or a leftover relevance_score), and has no tracked bill in its companion group, so a
-- pulled companion of a tracked bill keeps its analysis. A bill with a priority, or with engagement (a vote, an
-- official position, a comment not deleted, or a note with text, as engagementCondition in
-- lib/staleKeywordMatch.ts reads it) is left as it is: a migration cannot tell central about a
-- match type change, so it neither promotes nor clears one, and an admin decides. Keyword and
-- manual bills are not touched. The WHERE clause matches nothing once a bill is cleared, so a second run changes
-- nothing. An operator can count what this clears first with the query in
-- docs/content/setup/operating.md, under Upgrading.
--
-- No semicolons in these comments, as in every migration (see docs/internal/database.md).
UPDATE bills SET
  tenant_summary = NULL,
  relevance_score = NULL,
  tags = '[]',
  affected_citations = '[]',
  claim_sources = NULL,
  claim_sources_doc_id = NULL,
  claim_sources_text_hash = NULL,
  ai_processed_at = NULL,
  last_ai_text_hash = NULL,
  last_ai_text_doc_id = NULL,
  ai_skip_reason = NULL,
  ai_attempted_at = NULL,
  ai_error = NULL,
  ai_heal_attempts = 0
WHERE match_type IS NULL
  AND (ai_processed_at IS NOT NULL OR tenant_summary IS NOT NULL OR ai_skip_reason IS NOT NULL OR relevance_score IS NOT NULL)
  AND NOT (group_key IS NOT NULL AND EXISTS (SELECT 1 FROM bills g WHERE g.group_key = bills.group_key AND g.match_type IS NOT NULL))
  AND priority IS NULL
  AND NOT EXISTS (SELECT 1 FROM member_votes v WHERE v.bill_id = bills.id)
  AND NOT EXISTS (SELECT 1 FROM official_positions o WHERE o.bill_id = bills.id)
  AND NOT EXISTS (SELECT 1 FROM comments c WHERE c.bill_id = bills.id AND c.deleted_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.bill_id = bills.id AND n.content <> '');
