---
title: "Cost to run FloorVote on Cloudflare"
description: "FloorVote is free, open source software. You pay only for Cloudflare hosting (starting at $5/month), AI summary usage, a domain for email, and LegiScan if you exceed its free tier."
---

# How much does it cost?

FloorVote itself is free and open source — there are no license fees or per-seat charges. You run it on your own Cloudflare account and pay only for the underlying cloud services and bill data you use.

## Cloudflare — starts at $5/month

Cloudflare provides hosting (Workers, D1, R2, Queues), email delivery, and AI routing. You need the [Cloudflare Workers Paid](https://developers.cloudflare.com/workers/platform/pricing/) plan ($5/month), which includes generous usage allowances that cover most small-to-medium deployments.

Cloudflare also has a free plan, but FloorVote can't run on it. The free plan sends email only to addresses you've verified in your own Cloudflare account, and FloorVote has to email your members their sign-in links. Its [usage limits](https://developers.cloudflare.com/workers/platform/limits/#account-plan-limits) also allow only very low activity.

### Emails

Your Cloudflare Workers Paid account includes [3,000 emails per month](https://developers.cloudflare.com/email-service/platform/pricing/), and then $0.35 per 1,000 additional emails. You also need a domain you control to verify as your email sender (your organization's existing domain works; otherwise a domain costs around $10/year).

### AI bill summaries

When a tracked bill gets new text, FloorVote sends it to an AI model for summarizing, scoring, and tagging according to your team's instructions. Cloudflare's [AI Gateway](https://developers.cloudflare.com/ai-gateway/) routes those requests — either billed against prepaid Cloudflare credits (which carry a 5% purchase fee) or directly to your own Google AI Studio key.

AI cost scales with how many bills match your keywords, how many states you track, and how often bill text changes. With Google Gemini 3.5 Flash-Lite (the default), $10 summarizes roughly 2,000 bills. Google retired Gemini 2.5 Flash, FloorVote's earlier default, on December 1, 2026, and now answers its requests with 3.5 Flash-Lite at the same price per token, so this estimate is unchanged. Both handle the bill formats FloorVote sends (HTML and long PDFs).

Summary citations add a modest amount to each analysis — about 490 output tokens per analysis (measured in October 2026). Citations are on by default so each statement in a summary links straight to the supporting passage in the bill text, but an admin can turn them off under **Settings → Config → AI instructions**.

You can override the model per team with `GEMINI_MODEL` and `GEMINI_THINKING_BUDGET` — see [Choosing the analysis model](/setup/operating#choosing-the-analysis-model).

## LegiScan — free for most, paid for heavy users {#legiscan-free-for-most-paid-for-heavy-users}

By default, bill data comes from LegiScan's API. Its free "Public" tier allows 10,000 calls a month. That is typically enough for a team tracking a handful of states; broader or 50-state deployments may need [LegiScan's "Pull API"](https://legiscan.com/pricing), which runs $1,000/year (one state) to $6,000/year (all states; Congress counts as one state).

A growing set of jurisdictions also have opt-in free direct providers that read the legislature's own data and use zero LegiScan calls. See [Data directly from legislatures](/setup/legislature-data).

> [!IMPORTANT]
> LegiScan provides bill data via their API but is not involved with FloorVote. If you sign up for LegiScan, please **do not** reach out to them for support with FloorVote.
