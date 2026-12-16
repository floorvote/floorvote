-- An operator handoff token signs in once. The callback records each token's id
-- here and refuses a token whose id is already present, so a copy of the
-- callback URL cannot be used a second time within the token's 60 seconds.
-- Rows are cleared by the callback once they are past expires_at, which is set
-- well after the token itself has expired.
CREATE TABLE operator_handoffs_used (
  jti TEXT PRIMARY KEY,
  expires_at TEXT NOT NULL
);
