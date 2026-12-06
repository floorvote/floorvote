---
title: "Deploying with GitHub Actions"
description: "Optionally trigger FloorVote central and team deploys manually from GitHub Actions instead of from a local machine."
---

# Deploying with GitHub Actions

The repo ships a manual deploy workflow at `.github/workflows/deploy.yml` (`workflow_dispatch` — it never fires on push). It wraps the same `npm run deploy:*` scripts used locally, so deploys run in CI instead of from your laptop: auditable, and independent of any one machine. Local `wrangler` still works and stays the fallback.

## One-time setup

1. Create a Cloudflare API token scoped to your account with **Workers Scripts: Edit**, **D1: Edit**, and **Queues: Edit** (add **Workers Routes: Edit** only if your deploys change routes). Add it as the repository secret `CLOUDFLARE_API_TOKEN` (**Settings → Secrets and variables → Actions**).
2. Create a GitHub **Environment** named `production` (**Settings → Environments**) and scope the token to it. Restrict its deployment branches to your default branch; on GitHub Team or Pro you can also require reviewer approval. Then uncomment the `environment: production` line in `.github/workflows/deploy.yml` (it ships commented out, and until it is on, the environment's restrictions and approvals don't apply).

## Deploying

```bash
# From your default branch — deploy one tenant, or central:
gh workflow run deploy.yml --ref main -f target=tenant -f tenant=<slug>
gh workflow run deploy.yml --ref main -f target=central-legiscan
gh run watch
```

Triggering with `gh` (or **Actions → Deploy (manual) → Run workflow**) starts the run with your GitHub token; the Cloudflare token stays inside the Actions runner and never touches your laptop.
