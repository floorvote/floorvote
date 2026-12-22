-- One immutable Markdown body per digest. Publications select a pair atomically.
CREATE TABLE legal_revisions (
  hash TEXT PRIMARY KEY NOT NULL CHECK(length(hash) = 64),
  content TEXT NOT NULL CHECK(length(content) > 0)
);
CREATE TABLE legal_publications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Empty for an instance with no acceptance requirement.
  terms_updated TEXT NOT NULL,
  terms_hash TEXT REFERENCES legal_revisions(hash),
  privacy_hash TEXT REFERENCES legal_revisions(hash),
  terms_public INTEGER NOT NULL DEFAULT 0,
  privacy_public INTEGER NOT NULL DEFAULT 0,
  published_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- Legacy acceptances identify only the material change date.
ALTER TABLE terms_acceptances ADD COLUMN terms_hash TEXT REFERENCES legal_revisions(hash);
ALTER TABLE terms_acceptances ADD COLUMN privacy_hash TEXT REFERENCES legal_revisions(hash);

CREATE TRIGGER legal_revisions_no_edit BEFORE UPDATE ON legal_revisions
BEGIN
  SELECT RAISE(ABORT, 'Publish a new legal revision instead');
END;
CREATE TRIGGER legal_publications_no_edit BEFORE UPDATE ON legal_publications
BEGIN
  SELECT RAISE(ABORT, 'Publish a new document pair instead');
END;
