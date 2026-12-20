-- Virginia (LIS) text ids are keyed by session from here on: text:<session>:<id>
-- in place of text:<id> (providers/lis/map.ts, lisTextDocKey). A bill continued
-- to the next session is a new central bill there, and the LIS lists its
-- earlier versions under both sessions with the same text ids. Central lets one
-- bill hold a doc id, so with the old key whichever copy was ingested second got
-- none of those texts.
--
-- Each stored text keeps its doc id, now keyed under the session of the bill
-- that holds it (the session code that starts its provider record's key, as in
-- 20261/HB1), so the next ingest of that bill finds it and instances see no
-- change. A key no bill holds stays as it was. Nothing looks it up again, and a
-- new ingest mints a fresh id under the new key. The other copy mints ids of its
-- own when it is next ingested.
UPDATE provider_ids
SET native_key = 'text:' || (
  SELECT substr(r.native_key, 1, instr(r.native_key, '/') - 1)
  FROM bill_texts t JOIN provider_records r ON r.bill_id = t.bill_id AND r.provider = 'lis'
  WHERE t.doc_id = provider_ids.id
) || ':' || substr(native_key, 6)
WHERE provider = 'lis' AND kind = 'doc' AND native_key GLOB 'text:[0-9]*' AND native_key NOT GLOB 'text:*:*'
  AND EXISTS (
    SELECT 1 FROM bill_texts t JOIN provider_records r ON r.bill_id = t.bill_id AND r.provider = 'lis'
    WHERE t.doc_id = provider_ids.id AND instr(r.native_key, '/') > 1
  );
