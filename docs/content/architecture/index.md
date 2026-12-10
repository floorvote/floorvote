---
description: "How FloorVote works inside: one central Worker holds the LegiScan account and every bill's text, and fans changes out to self-contained per-team tenant Workers."
---

# Architecture

FloorVote uses a central-and-tenant design. One **central** Cloudflare Worker talks to the legislative data provider (LegiScan unless you opt a state into another), stores every bill and its text, and fans changes out to per-tenant queues. Each **tenant** is a self-contained Worker with its own database, users, votes, and positions, and it never calls a provider directly. That way all legislative-API traffic comes from one place, on a schedule you control, however many tenants you run.

```mermaid
flowchart TB
    LS[(LegiScan API)]
    subgraph CENTRAL [Central Worker]
        Cron[Cron<br/>0 * * * *]
        Ingestor[Ingestor<br/>processBill]
    end
    CentralDB[("Central D1<br/>bills + children")]
    CentralR2[("Central R2<br/>bill text files")]
    IQ{{"Ingestor Queue"}}
    TQ{{"Per-tenant Queues"}}
    subgraph TENANT [Per-tenant Worker]
        TenantProc[Tenant Consumer<br/>processCentralNotification]
    end
    TenantDB[("Tenant D1<br/>denormalized bill<br/>+ engagement")]
    UI[Bill UI]
    Admin[/Admin routes/]

    LS -->|"getMasterList<br/>getMasterListRaw"| Cron
    Cron -->|"writes change_hash<br/>+ masterlist fields"| CentralDB
    Cron -->|"matched bills"| IQ
    Cron -->|"stubOnly for<br/>monitoring-only changes"| TQ
    IQ --> Ingestor
    Ingestor -->|"getBill"| LS
    Ingestor -->|"writes everything"| CentralDB
    Ingestor -->|"downloads bill text"| CentralR2
    Ingestor -->|"notifyTenants"| TQ
    TQ --> TenantProc
    TenantProc -->|"GET /bills/:id<br/>(no API call)"| CentralDB
    TenantProc -->|"upserts row + AI"| TenantDB
    TenantDB --> UI
    Admin -.->|"reprocess, refresh-stubs,<br/>refresh-metadata"| TQ
    Admin -.->|"reingest-bill,<br/>reingest-tenant, etc."| IQ
```

The diagram shows LegiScan, the default. Where central reads a legislature's own data and a full bill costs nothing, it ingests every changed bill, matched or not, in place of the status-only update. The [provider table](/setup/legislature-data#providers-and-their-keys) says which providers do.

For the full, code-grounded pipeline — the cron passes, the ingestor, deduplication, and queue boundaries — see [`docs/internal/sync-pipeline.md`](https://github.com/floorvote/floorvote/blob/main/docs/internal/sync-pipeline.md) in the repository.

## Why it's built this way

The central-and-tenant split isn't just a diagram — each piece answers a real constraint.

**One cache, one caller.** Legislative APIs meter and rate-limit per account, and the same bill is usually of interest to more than one tenant. Central holds the provider account and the only copy of the bill text, so a bill is fetched once and read many times, and every request to the provider comes from a single hourly sync rather than from N tenants calling independently and racing each other's rate limits. Quota is then something you can see and plan for in one place — which is also why the seeding tools prefer the provider's bulk datasets over the API. Size your provider plan to the coverage and volume you actually need; see [How much does it cost?](/overview/how-much-does-it-cost#legiscan-free-for-most-paid-for-heavy-users).

**One place that knows the provider.** Central is the only part of FloorVote that talks to a legislative data provider, which is LegiScan unless an admin has given a state to another provider (see [Data directly from legislatures](/setup/legislature-data)). Everything downstream of central—storage, fan-out, tenants, AI—reads central's bill API rather than the provider's, so a change of data source is a change to central alone.

**Full tenant isolation.** Each tenant is a separate Worker with its own database, users, votes, and positions. One organization's members, comments, and official positions never mix with another's, even though they're both fed by the same central pipeline. A tenant can be added, removed, or reconfigured without touching anyone else's deployment.

**AI runs tenant-side.** Summarization and relevance scoring happen inside each tenant, not centrally, because "relevant" means something different to every organization. Each tenant tunes its own keywords, context, and relevance question, so the same bill can be summarized and scored differently for two different teams.

**Bills are deduplicated before any real work happens.** The central service tracks whether a bill has actually changed before fanning it out, so tenants only do work — downloading text, running AI, notifying members — when there's something genuinely new to react to, not on every routine poll of the legislative API.

## Interactive diagrams

Two standalone, explorable versions of the diagrams above, for when you want to trace a path rather than read prose. They are maintainer-oriented companions to [`docs/internal/sync-pipeline.md`](https://github.com/floorvote/floorvote/blob/main/docs/internal/sync-pipeline.md), which is the code-grounded source of truth.

<!-- Raw anchors with target="_self", not markdown links: these two files are static
     assets in public/, not VitePress pages. A markdown link compiles to an SPA router
     link, and the router finds no page route for them and renders its own 404 — which
     is why they used to work on cmd-click (real navigation) but not on a plain click.
     Raw anchors skip the router. They also skip `base`, hence the explicit /docs/. -->

- <a href="/docs/internal/architecture.html" target="_self"><strong>Architecture dossier</strong></a> — the full component map, expandable section by section.
- <a href="/docs/internal/sync-flow.html" target="_self"><strong>Sync flow</strong></a> — the LegiScan-to-tenant pipeline, step by step.
