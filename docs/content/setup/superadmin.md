---
title: "Superadmin dashboard and observability"
description: "Optional central superadmin dashboard with operator sign-in to instances, superadmin profiles, D1 anomaly watch, AI usage, and email delivery observability panels."
---

# Superadmin dashboard & observability

Central works fine without any of this — skip this page unless you want a cross-team admin dashboard or operator observability panels.

## Superadmin dashboard

The LegiScan central can serve a superadmin dashboard with its own magic-link login, and from it superadmins can sign in to any instance as an operator. To turn it on, first make sure your `central/wrangler.toml` has the `[env.legiscan.assets]` block from the example (it tells Cloudflare to serve the dashboard SPA). Also set `ADMIN_APP_URL` (the dashboard's base URL, used in its sign-in links) and `EMAIL_FROM` (the sender address, on a domain you have verified) in `[env.legiscan.vars]`. Without `EMAIL_FROM` the mail goes out as `notifications@example.com`, which you won't have verified. Then set these secrets on central (run from inside `central/`):

```bash
# Magic-link email for the dashboard: only if central sends through Resend.
# Skip it when central sends through Cloudflare Email: a bound EMAIL binding counts as a sender
# on its own, and EMAIL_PROVIDER only picks which one is tried first.
npx wrangler secret put RESEND_API_KEY --env legiscan

# ES256 private JWK (JSON string); central signs operator sign-ins with it
npx wrangler secret put SUPERADMIN_JWT_PRIVATE_KEY --env legiscan

# Comma-separated list of superadmin email addresses
npx wrangler secret put SUPERADMIN_EMAILS --env legiscan
```

Generate the keypair with `node scripts/gen-superadmin-keys.mjs` from the repository root, which prints both halves as JWK JSON. Central holds the private half; each tenant verifies with the matching **public** JWK, which is not a secret — it goes in each tenant's `[env.*.vars]` as `SUPERADMIN_JWT_PUBLIC_KEY` (see [Manual team setup](/setup/tenants-manual#step-3-add-a-config-block-to-api-wrangler-toml)). Central itself doesn't need the public key.

> [!WARNING]
> The dashboard login needs an email sender and `ADMIN_APP_URL`. Either sender is enough: Cloudflare Email (the `EMAIL` binding, which counts as a sender on its own; `EMAIL_PROVIDER = "cloudflare"` only makes it the first one tried) or `RESEND_API_KEY`. With both configured, the sign-in link falls back to the second when the first is down. If there is no sender or `ADMIN_APP_URL` is unset, signing in as a listed superadmin still answers "ok" but sends no email (central logs a warning naming what's missing), so it looks like the link never arrives.

### How superadmins sign in

A superadmin signs in to the dashboard with an emailed link, as instance members do. That starts a dashboard session of 30 days, which is renewed while it's in use, so someone who opens the dashboard at least once a month stays signed in. The session ends when they sign out, when an operator ends it (see below), or as soon as their address is no longer on `SUPERADMIN_EMAILS`.

The dashboard session is for the dashboard only. A superadmin signs in to each instance separately, by following its link in the **Site** column on the dashboard's Overview page. The instance's own sign-in page offers no operator sign-in, because that page is for the instance's members.

The browser goes from the instance to the dashboard and back. If the browser has no dashboard session, the dashboard asks the superadmin to sign in first. Otherwise central checks that the instance is one registered with it, and sends the browser back with a short-lived token, signed with central's private key, that only that instance accepts and only in that browser. The instance checks the token with the public key and starts an operator session, which lasts and renews like a member's.

Following a **Site** link from the dashboard works only when the browser tells the instance which site the click came from (the `Referer` header). Browsers do this by default. If an operator sign-in from the dashboard lands on the instance's sign-in page instead, check for a browser setting or extension that strips it, or open `/api/auth/operator/start` at the instance's main address yourself, for example `https://team.example.org/api/auth/operator/start`. Typing that address or opening it from a bookmark works in any current browser, so a superadmin who wants a bookmark for an instance can save that address in place of the instance's home page.

#### How quickly a change reaches the instances

Each instance keeps a copy of the superadmin list, which it fetches from central at most every 5 minutes, and checks it on every request in an operator session. So:

- **Taking an address off `SUPERADMIN_EMAILS`** signs that person out of the dashboard at once, and out of every instance within 5 minutes.
- **If an instance can't reach central,** it keeps using its last copy of the list for up to 6 hours. After that it refuses operator sessions until it reaches central again, rather than trusting a list it can't check. Members' ordinary sessions are not affected.

#### Signing someone out everywhere

If a superadmin loses a laptop or phone, sign them out everywhere by calling central with the admin secret:

```bash
curl -X POST https://<your-central>/api/admin/superadmin/revoke \
  -H "x-admin-secret: $ADMIN_SECRET" -H "Content-Type: application/json" \
  -d '{"email": "person@example.org"}'
```

This ends their dashboard sessions at once, and, within 5 minutes, every operator session they have on any instance. They stay on the list and can sign in again the usual way, starting with a new emailed link to the dashboard.

#### Accounts that come from the list

The first time a superadmin signs in to an instance as an operator, the instance creates an admin account for them if it has none. Such an account exists only because the address is on the list, and stays tied to it: once the address is off the list, the account can't be used to sign in at all, neither through the dashboard nor with an emailed link from the instance's own sign-in page. If that person should keep using the instance, for example a staff member moving to a team, an owner or admin of the instance can take them on as an ordinary member by setting their role on its **Members** page. From then on the account works like any other member's. Only one of the instance's own members can do this: a superadmin can't do it for themselves or for another superadmin.

While a superadmin is signed in to an instance they are an admin there, and can do what any admin can, including inviting people. Those invitations create ordinary members that the list doesn't govern, and they appear on the instance's **Members** page like any other.

### Superadmin profile

Each superadmin has one profile — a name and a title — kept in central and edited once on the dashboard's **Your profile** page. Central includes both in the token it sends an instance when the superadmin signs in to it, and tenants refresh them in the background on direct magic-link sign-in as well. On a tenant's Account page, a superadmin's name and title are read-only and link back to the dashboard's **Your profile** page once central has shared `ADMIN_APP_URL`. The title doubles as the visible marker of operator staff (for example, *"Operator support"*).

## Observability panels

These power the operations dashboards and the Members "Login activity" panel. Each one quietly does nothing when its credentials are unset — no crash, the feature just stays dark.

`CF_ANALYTICS_TOKEN` covers three separate features and needs one permission for each (all can live on the same token):

- **D1 anomaly watch** — needs the `CF_ACCOUNT_ID` var in `[env.legiscan.vars]` plus a token with **Account → D1: Read**.
- **AI usage** on the Budget page — needs `CF_ACCOUNT_ID` plus your AI Gateway slug in `CF_AIG_GATEWAY` in `[env.legiscan.vars]` (the same gateway your instances route through), and a token with **Account → Account Analytics: Read**. Central counts only that gateway's requests, so traffic on any other gateway in the account stays out.
- **Login Activity delivery status** — a zone-level lookup, so it needs **Zone → Analytics: Read** on your app's zone, plus the zone's ID in `CF_FLOORVOTE_ZONE_ID` in `[env.legiscan.vars]` (from your domain's Overview page in Cloudflare). Skip this if you don't need delivery-status detail; the token still works for D1 anomaly watch with just the account permission.

```bash
# Cloudflare API token: Account "D1: Read" + Account "Account Analytics: Read" + Zone "Analytics: Read"
npx wrangler secret put CF_ANALYTICS_TOKEN --env legiscan

# Cloudflare API token, scoped: Email Sending: Read
npx wrangler secret put CF_EMAIL_TOKEN --env legiscan
```

`CF_EMAIL_TOKEN` lets central read Cloudflare's suppression list of bounced addresses (also requires `CF_ACCOUNT_ID`). The list feeds the suppression banner on Login activity and the previously-bounced check when an admin bulk-invites members or changes a member's email. Without it, those checks count only the bounces the instance itself recorded.
