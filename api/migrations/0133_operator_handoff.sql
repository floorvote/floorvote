-- Operator sign-in moves to a handoff: a superadmin opens an instance from the
-- dashboard and the instance starts a session for them itself.
--
-- users.superadmin_provisioned marks an account that exists only because its
-- address is on central's superadmin list. While the address stays listed it
-- signs in as any member does. Once it is not, the account gets no sign-in link.
--
-- user_sessions.superadmin marks a session started by an operator handoff. It
-- carries operator authority, and every request re-checks the address against
-- central's list, ending the session once the address is not on it.
--
-- Both default to 0, so the Worker still live while deploy.sh applies this
-- keeps inserting rows as before.
ALTER TABLE users ADD COLUMN superadmin_provisioned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE user_sessions ADD COLUMN superadmin INTEGER NOT NULL DEFAULT 0;

-- When the session began. A column added later cannot default to the current
-- time, so sessions from before this are NULL and the Worker stamps each new one.
-- A sign-out everywhere from central ends any re-checked session that began
-- before its cutoff, a NULL one included.
ALTER TABLE user_sessions ADD COLUMN created_at TEXT;

-- The earlier operator sign-in made sessions only for admins nobody invited, and
-- nothing re-checked them. Mark every existing session in that group as an
-- operator session so the per-request check applies to it too. A listed
-- superadmin keeps theirs. Anyone else in the group is signed out once and signs
-- in again by emailed link, which starts an ordinary session. Accounts are not
-- marked here: the instance marks the listed ones the next time it reads
-- central's list, which a migration cannot do. The demo's
-- shared visitor account is left out: it is an admin nobody invited, but no
-- operator signed in as it, and marking it would sign every demo visitor out.
UPDATE user_sessions SET superadmin = 1
WHERE user_id IN (SELECT id FROM users WHERE role = 'admin' AND invited_by IS NULL AND id <> 'demo-user');
