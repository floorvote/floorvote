---
title: "Superadmin dashboard and observability"
description: "Optional central superadmin dashboard with cross-domain SSO, superadmin profiles, D1 anomaly watch, and email delivery observability panels."
---

# Superadmin dashboard & observability

Central works fine without any of this — skip this page unless you want a cross-team admin dashboard or operator observability panels.

## Superadmin dashboard

The LegiScan central can serve a superadmin dashboard with its own magic-link login and cross-domain single sign-on. To turn it on, first make sure your `central/wrangler.toml` has the `[env.legiscan.assets]` block from the example (it tells Cloudflare to serve the dashboard SPA). Also set `ADMIN_APP_URL` (the dashboard's base URL, used in its sign-in links) and `EMAIL_FROM` (the sender address, on a domain you have verified) in `[env.legiscan.vars]`. Without `EMAIL_FROM` the mail goes out as `notifications@example.com`, which you won't have verified. Then set these secrets on central (run from inside `central/`):

```bash
# Magic-link email for the dashboard: only if central sends through Resend.
# Skip it when central sends through Cloudflare Email: a bound EMAIL binding counts as a sender
# on its own, and EMAIL_PROVIDER only picks which one is tried first.
npx wrangler secret put RESEND_API_KEY --env legiscan

# ES256 private JWK (JSON string); central is the sole issuer
npx wrangler secret put SUPERADMIN_JWT_PRIVATE_KEY --env legiscan

# Comma-separated list of superadmin email addresses
npx wrangler secret put SUPERADMIN_EMAILS --env legiscan
```

Generate the keypair with `node scripts/gen-superadmin-keys.mjs` from the repository root, which prints both halves as JWK JSON. Central holds the private half; each tenant verifies with the matching **public** JWK, which is not a secret — it goes in each tenant's `[env.*.vars]` as `SUPERADMIN_JWT_PUBLIC_KEY` (see [Manual team setup](/setup/tenants-manual#step-3-add-a-config-block-to-api-wrangler-toml)).

> [!WARNING]
> The dashboard login needs an email sender and `ADMIN_APP_URL`. Either sender is enough: Cloudflare Email (the `EMAIL` binding, which counts as a sender on its own; `EMAIL_PROVIDER = "cloudflare"` only makes it the first one tried) or `RESEND_API_KEY`. With both configured, the sign-in link falls back to the second when the first is down. If there is no sender or `ADMIN_APP_URL` is unset, signing in as a listed superadmin still answers "ok" but sends no email (central logs a warning naming what's missing), so it looks like the link never arrives.

### Superadmin profile

Each superadmin has one profile — a name and a title — kept in central and edited once on the dashboard's **Your profile** page. Central includes both in the sign-in token it issues, and tenants refresh them in the background on direct magic-link sign-in as well. On a tenant's Account page, a superadmin's name and title are read-only and link back to the dashboard's **Your profile** page once central has shared `ADMIN_APP_URL`. The title doubles as the visible marker of operator staff (for example, *"Operator support"*).

## Observability panels

These power the operations dashboards and the Members "Login activity" panel. Each one quietly does nothing when its credentials are unset — no crash, the feature just stays dark.

`CF_ANALYTICS_TOKEN` covers two separate features and needs one permission for each (both can live on the same token):

- **D1 anomaly watch** — needs the `CF_ACCOUNT_ID` var in `[env.legiscan.vars]` plus a token with **Account → D1: Read**.
- **Login Activity delivery status** — a zone-level lookup, so it needs **Zone → Analytics: Read** on your app's zone, plus the zone's ID in `CF_FLOORVOTE_ZONE_ID` in `[env.legiscan.vars]` (from your domain's Overview page in Cloudflare). Skip this if you don't need delivery-status detail; the token still works for D1 anomaly watch with just the account permission.

```bash
# Cloudflare API token: Account "D1: Read" + Zone "Analytics: Read"
npx wrangler secret put CF_ANALYTICS_TOKEN --env legiscan

# Cloudflare API token, scoped: Email Sending: Read
npx wrangler secret put CF_EMAIL_TOKEN --env legiscan
```

`CF_EMAIL_TOKEN` lets central read Cloudflare's suppression list of bounced addresses (also requires `CF_ACCOUNT_ID`). The list feeds the suppression banner on Login activity and the previously-bounced check when an admin bulk-invites members or changes a member's email. Without it, those checks count only the bounces the instance itself recorded.
