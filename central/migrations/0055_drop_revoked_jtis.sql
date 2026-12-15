-- Central no longer keeps a list of revoked sign-in tokens (it accepts no token
-- as proof of anything), so drop the rows that list left in settings.
DELETE FROM settings WHERE key LIKE 'revoked_jti:%';
