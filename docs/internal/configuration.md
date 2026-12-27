# Configuration reference: secrets and vars

Every secret and var the tenant and central Workers read, and what each is for. The setup guide (`docs/content/setup/`) walks an operator through setting them. This page is the lookup table for maintainers and coding agents.

When you add, rename, or remove a secret or var, update this page, the matching `*.example.toml` or `.dev.vars.example`, and the setup guide in the same change.

## Tenant secrets

Set each with `wrangler secret put <NAME> --env <tenant>` from `api/`:

| Secret | Purpose |
|---|---|
| `CF_AIG_TOKEN` | Cloudflare AI Gateway auth token (required) |
| `CENTRAL_ADMIN_SECRET` | Must match central's `ADMIN_SECRET`; removable after adding a CentralApi service binding (central's engagement pull does not use it: it reads each tenant over that tenant's `TENANT_<ID>` service binding and skips a tenant that has none) |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile login protection (optional; unset → gate fails open) |
| `RESEND_API_KEY` | Optional second email provider. The `EMAIL` binding goes first only with `EMAIL_PROVIDER=cloudflare`; otherwise Resend goes first and needs `RESEND_API_KEY`, and a bound binding is the fallback. With both configured, the other is the fallback for sign-in, account, notification, and operator email. Digests and week-ahead mail never fall back |
| `GEMINI_API_KEY` | Optional fallback AI key (only when `AI_GATEWAY_ENABLED` is unset/false) |

## Tenant vars

Set in `[env.<tenant>.vars]` in `api/wrangler.toml`:

| Var | Purpose |
|---|---|
| `APP_URL` | Base URL for magic links and email links |
| `LEGAL_TERMS_UPDATED` | Material change date (YYYY-MM-DD). Unset or empty disables acceptance. Keep the original date when migrating to D1. See [Legal documents](../content/setup/legal.md). |
| `TENANT_ID` | Unique identifier for this org |
| `CENTRAL_API_URL` | URL of the central worker |
| `STATE` | Two-letter state abbreviation (empty for multi-state) |
| `AI_GATEWAY_ENABLED` | `"true"` to route Gemini through Cloudflare AI Gateway |
| `CF_ACCOUNT_ID` | Cloudflare account ID (required for AI Gateway) |
| `CF_AIG_GATEWAY` | AI Gateway slug (required for AI Gateway) |
| `TURNSTILE_SITE_KEY` | Public Turnstile sitekey (optional; unset → no widget) |
| `SUPERADMIN_JWT_PUBLIC_KEY` | ES256 public JWK for verifying central's operator sign-in tokens (optional; without it the instance offers no operator sign-in) |
| `DISCUSSION_FEATURES` | `"off"` (or `"false"`, `"0"`, `"no"`, in any case, quoted or not) turns team discussion off: comments, their reactions, attachments, and emails, and member votes are hidden and refused, and the engagement counts sent to central leave them out. Turning it off deletes nothing, so removing it brings them back (the ways stored discussion is deleted still apply: see "Turning off team discussion" in `docs/content/setup/optional.md`). Private notes stay on. `deploy.sh` stops on any other value except `"on"`, `"true"`, `"1"`, and `"yes"` (which, like an empty string or no line, leave discussion on), through `api/discussion-setting.mjs`, so a typo can't fail open. A demo ignores it (`api/src/discussion/setting.ts`, optional) |

## Central secrets (the `legiscan` env)

Set each with `wrangler secret put <NAME> --env legiscan` from `central/`:

| Secret | Purpose |
|---|---|
| `LEGISCAN_API_KEY` | LegiScan bill data |
| `ADMIN_SECRET` | Protects `/api/admin/*` and `/api/tenants/*` routes |
| `RESEND_API_KEY` | Admin dashboard magic-link email, unless central sends through Cloudflare Email (an `EMAIL` binding; `EMAIL_PROVIDER=cloudflare` makes it the first one tried, but the binding alone counts as a sender). Dashboard login needs at least one of those two senders plus `ADMIN_APP_URL`: `dash-auth.ts` sends nothing, logs a warning, and still answers ok if either is missing. With both configured, the sign-in link and ops alerts fall back to the second when the first is down |
| `CF_QUEUES_TOKEN` | Cloudflare API token (Queues: Edit) for dynamic per-tenant queue delivery |
| `SUPERADMIN_JWT_PRIVATE_KEY` | ES256 private JWK. Central signs operator sign-in tokens with it in `GET /admin/dash/handoff` (`central/src/routes/dash-handoff.ts`): each lives 60 seconds and names one instance's origin and the SHA-256 of the secret that instance put in the browser's cookie, and the instance accepts it once. Unset, the handoff answers 503 |
| `SUPERADMIN_EMAILS` | Comma-separated superadmin allowlist. Checked on every dashboard request: a dashboard session whose address is no longer listed is refused. Instances fetch it as SHA-256 hashes from `GET /api/admin/superadmin/emails` (at most every 5 minutes, trusted for up to 6 hours), with `notBefore`: per-hash sign-out cutoffs (epoch seconds) that `POST /api/admin/superadmin/revoke {email}` records in `settings` under `superadmin_not_before:<hash>`. An instance ends operator sessions started before an address's cutoff |
| `CF_ANALYTICS_TOKEN` | Cloudflare API token for three features: D1 anomaly watch (Account → D1: Read), Budget page AI usage (Account → Account Analytics: Read, with `CF_AIG_GATEWAY`), and Login Activity delivery status (Zone → Analytics: Read, scoped to `CF_FLOORVOTE_ZONE_ID`'s zone). All the permission groups can live on one token. (optional) |
| `CF_FLOORVOTE_ZONE_ID` | Cloudflare zone ID (not account ID — found on the domain's Overview page) for the Login Activity delivery-status GraphQL query. Required alongside `CF_ANALYTICS_TOKEN`'s zone permission for that feature; otherwise it silently no-ops. (optional) |
| `CF_EMAIL_TOKEN` | Cloudflare API token (Email Sending: Read) for reading the suppression list: the login-activity suppression banner, and the previously-bounced check in bulk invite and change-email. Without it, that check counts only bounces the instance recorded. (optional) |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile for dashboard login (optional) |

## Central vars

Set in `[env.legiscan.vars]` in `central/wrangler.toml`:

| Var | Purpose |
|---|---|
| `OPERATOR_NAME` | Display name for the operator |
| `ADMIN_APP_URL` | Base URL for the admin dashboard (for magic-link emails). Also sent to instances, with the body-events answer, for the superadmin Profile link |
| `CF_ACCOUNT_ID` | Cloudflare account ID (for analytics queries) |
| `CF_AIG_GATEWAY` | AI Gateway slug whose requests the Budget page AI usage panel counts. Unset → the panel shows "unavailable" (optional) |
| `TURNSTILE_SITE_KEY` | Public Turnstile sitekey for dashboard login (optional) |

## Local development

Run `cp api/.dev.vars.example api/.dev.vars` (and `central/.dev.vars.example` if working on central). Both are fully annotated and every key is optional for `npm run dev:local` — the file just needs to exist. Uncomment a key only to exercise that integration locally.
