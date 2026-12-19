-- When a member dismissed the sidebar's prompt to add a name and title (#1270).
-- Kept on the account, not the browser, so one dismissal holds on every device.
-- NULL means not dismissed. Nullable with no default, so the Worker still live
-- while deploy.sh applies this keeps working unchanged.
ALTER TABLE users ADD COLUMN profile_prompt_dismissed_at TEXT;
