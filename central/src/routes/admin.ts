import { Hono, type Context } from 'hono'
import { drizzle } from 'drizzle-orm/d1'
import { eq, and, isNull, isNotNull, inArray, like } from 'drizzle-orm'
import * as schema from '../db/schema'
import { bills, billTenants, tenants, keywordRegistry, sessions } from '../db/schema'
import { matchesUnion, billMatchText } from '../lib/keywords'
import { DEFAULT_PROVIDER_ID, findProvider, getProvider, type SessionRef, type SyncEntry } from '../providers'
import { secretsMatch } from '../lib/auth'
import { isSuperadminEmail } from '../lib/superadminIssuer'
import { getSuperadminProfile } from '../lib/superadminProfile'
import { revokeSuperadminJti } from '../lib/superadminRevocation'
import { SUPERADMIN_TOKEN_TTL_SEC } from '../lib/superadminJwt'
import { runSync } from '../cron/sync'
import { importProviderMeasures, isSnapshotProvider, runSnapshotSync } from '../cron/sync-snapshots'
import { runBodyEventJob } from '../cron/body-events'
import { groupByIngestQueue, ingestQueueForBill, ingestQueueForId, providerConfigured } from '../lib/providerRouting'
import { claimState, listStateOwnership, loadStateOwners, ownerOf } from '../lib/stateProviders'
import { applyCutover, applyUndo, CutoverError, cutoverReport, planCutover, planUndo, queueMovedBillIngests, undoReport, type MovedIngests } from '../lib/cutover'
import { runAnomalyWatch } from '../lib/anomalyWatch'
import { nowDb } from '../lib/dbTime'
import { providerContext } from '../lib/providerContext'
import type { BillMessage, Env, IngestorMessage, NotificationMessage } from '../types'
import { getTenantQueue } from '../lib/tenantQueue'
import { deliverBatchToTenant } from '../lib/tenantDelivery'
import { queuesRestEnabled } from '../lib/queuesRest'
import { guardCallerTenantParam } from '../lib/callerTenant'
import { parseHandle, toHandle } from '../lib/billHandle'
import { errorText } from '../../../shared/errorText'

// Per-tenant cooldown for sync-keywords. Module-scoped Map is intentional —
// Worker instances are isolated, so this is effectively a per-instance cooldown.
// Good enough to prevent accidental hammering from a single admin clicking
// "Sync bill tracker" repeatedly; not a hard distributed guarantee.
const SYNC_KEYWORDS_COOLDOWN_MS = 60_000
const SYNC_KEYWORDS_CAP = 1000
const lastSyncKeywordsAt = new Map<string, number>()

export const adminRoutes = new Hono<{ Bindings: Env }>()

adminRoutes.use('*', async (c, next) => {
  if (!(await secretsMatch(c.req.header('x-admin-secret'), c.env.ADMIN_SECRET))) {
    return c.json({ error: 'unauthorized' }, 401)
  }
  await next()
})

adminRoutes.post('/trigger-sync', async (c) => {
  const db = drizzle(c.env.DB, { schema })
  await runSync(c.env, db)
  return c.json({ ok: true, message: 'sync triggered' })
})

// Run a snapshot provider's sync now (cron/sync-snapshots.ts) instead of waiting
// for its full-pass hours: the provider refreshes its sessions, then every
// synced session gets a full pass. /lims-sync is the original name for DC.
async function runSnapshotNow(c: Context<{ Bindings: Env }>, id: string) {
  const provider = findProvider(id)
  if (!isSnapshotProvider(provider)) return c.json({ error: `unknown provider "${id}"` }, 404)
  if (!providerConfigured(provider, c.env)) return c.json({ error: `provider "${id}" is not configured on this central` }, 400)
  const db = drizzle(c.env.DB, { schema })
  const passes = await runSnapshotSync(provider, c.env, db, { force: true })
  // The provider's own calendar too, when it publishes one, and for a state it doesn't own yet, its warmed cache
  // (`warmed`, listed only when it warmed or tried to): a failure there is the operator's to see, not an error.
  const job = provider.listBodyEvents ? await runBodyEventJob(provider, c.env, db) : undefined
  return c.json({ ok: true, passes, ...(job ? { bodyEvents: job.synced, ...(job.warmed.length > 0 ? { warmed: job.warmed } : {}) } : {}) })
}
adminRoutes.post('/providers/:id/sync', c => runSnapshotNow(c, c.req.param('id')))
adminRoutes.post('/lims-sync', c => runSnapshotNow(c, 'lims'))

// State ownership (lib/stateProviders.ts): which provider each state syncs
// from. A state with no row is the default provider's. Operator-only, so
// neither route is on the tenant surface allowlist.
adminRoutes.get('/state-providers', async (c) => {
  const db = drizzle(c.env.DB, { schema })
  return c.json({ defaultProvider: DEFAULT_PROVIDER_ID, states: await listStateOwnership(db) })
})

// Claim a state for a provider. Body: { "provider": "lims" }. Answers 409,
// naming the current owner, its tracked bill count, and the instances tracking
// them, and leaves the row as it is, while the owner has tracked bills there:
// only a cutover moves those.
adminRoutes.post('/state-providers/:state', async (c) => {
  const state = c.req.param('state').toUpperCase()
  if (!/^[A-Z]{2}$/.test(state)) return c.json({ error: 'state must be a two-letter code' }, 400)
  const body = await c.req.json<{ provider?: unknown } | null>().catch(() => null)
  if (!body || typeof body.provider !== 'string') return c.json({ error: 'provider is required' }, 400)
  const provider = findProvider(body.provider)
  if (!provider) return c.json({ error: `unknown provider "${body.provider}"` }, 400)
  // Only the default provider's sync and the snapshot sync read the table.
  if (provider.id !== DEFAULT_PROVIDER_ID && !isSnapshotProvider(provider)) {
    return c.json({ error: `nothing syncs provider "${provider.id}" by state` }, 400)
  }
  if (provider.states && !provider.states.includes(state)) {
    return c.json({ error: `provider "${provider.id}" serves ${provider.states.join(', ')}, not ${state}` }, 400)
  }
  if (!providerConfigured(provider, c.env)) {
    return c.json({ error: `provider "${provider.id}" is not configured on this central` }, 400)
  }
  const db = drizzle(c.env.DB, { schema })
  const result = await claimState(db, state, provider.id)
  if (!result.ok) {
    const { ok: _ok, ...refusal } = result
    return c.json({
      error: `${state} syncs from ${refusal.owner}, which has ${refusal.trackedBills} tracked bills there. ` +
        `A cutover has to move them before ${state} can change provider.`,
      ...refusal,
    }, 409)
  }
  return c.json({ ok: true, changed: result.changed, ownership: result.ownership })
})

// Cut a state that instances already track over to another provider
// (lib/cutover.ts). Body: { "provider": "lims" }. A dry run unless
// ?confirm=true: it reads the new provider's feed, reports matched and
// unmatched bills, calendar entries, and people, and writes nothing but the API call log. With
// confirm, every matched bill keeps its row id and handle, ownership flips
// last, and the new provider's sync runs at once, unless ?sync=false: then
// only the moved bills' first ingests are queued, so the central keeps
// exactly the bills it holds. Operator-only, like the
// claim, so it isn't on the tenant surface allowlist.
adminRoutes.post('/state-providers/:state/cutover', async (c) => {
  const state = c.req.param('state').toUpperCase()
  if (!/^[A-Z]{2}$/.test(state)) return c.json({ error: 'state must be a two-letter code' }, 400)
  const body = await c.req.json<{ provider?: unknown } | null>().catch(() => null)
  if (!body || typeof body.provider !== 'string') return c.json({ error: 'provider is required' }, 400)
  const db = drizzle(c.env.DB, { schema })
  const dryRun = c.req.query('confirm') !== 'true'
  try {
    // ?calendar=false skips the dry run's calendar preview, which costs LIMS a details call per bill with entries.
    const plan = await planCutover(c.env, db, state, body.provider, { dryRun, calendar: c.req.query('calendar') !== 'false' })
    if (dryRun) return c.json({ dryRun: true, ...cutoverReport(plan) })
    const skipSync = c.req.query('sync') === 'false'
    const { id, slugs, sessionsSyncOff } = await applyCutover(c.env, db, plan, { syncOff: skipSync })
    // The new provider's first pass stores its records under the kept ids and
    // queues the moved bills' first ingests. If it fails, the hourly sync runs it.
    // ?sync=false skips that pass and queues only the moved bills' first ingests, for a central that keeps just the bills it holds.
    let sync: { passes: Awaited<ReturnType<typeof runSnapshotSync>> } | MovedIngests | { skipped: true; error: string } | { error: string }
    if (skipSync) {
      try {
        sync = await queueMovedBillIngests(c.env, db, plan, id, sessionsSyncOff)
      } catch (err) {
        console.error(`[cutover] queueing ${plan.to.id}'s first ingests of ${state} failed; the moved bills wait for a sync:`, errorText(err), err)
        sync = { skipped: true, error: err instanceof Error ? err.message : String(err) }
      }
    } else {
      try {
        sync = { passes: await runSnapshotSync(plan.to, c.env, db, { force: true }) }
      } catch (err) {
        console.error(`[cutover] ${plan.to.id}'s first sync of ${state} failed; the hourly sync will retry:`, errorText(err), err)
        sync = { error: err instanceof Error ? err.message : String(err) }
      }
    }
    const report = cutoverReport(plan)
    return c.json({
      ok: true, cutover: id, state, from: plan.from.id, to: plan.to.id,
      bills: { matched: report.bills.matched, tracked: report.bills.tracked,
        unmatched: { old: report.bills.unmatched.old.length, new: report.bills.unmatched.new.length } },
      people: { matched: report.people.matched, weak: report.people.weak, bioguide: report.people.bioguide },
      slugs,
      sync,
    })
  } catch (err) {
    if (err instanceof CutoverError) return c.json({ error: err.message }, err.status)
    // A provider's feed failing closed, or the batch failing: nothing was written.
    console.error(`[cutover] ${state} stopped:`, errorText(err), err)
    return c.json({ error: `the cutover stopped, and nothing changed: ${err instanceof Error ? err.message : String(err)}` }, 502)
  }
})

// Undo a state's latest cutover: the state goes back to its previous
// provider, whose sync then rewrites the moved bills. A dry run unless
// ?confirm=true.
adminRoutes.post('/state-providers/:state/undo-cutover', async (c) => {
  const state = c.req.param('state').toUpperCase()
  if (!/^[A-Z]{2}$/.test(state)) return c.json({ error: 'state must be a two-letter code' }, 400)
  const db = drizzle(c.env.DB, { schema })
  try {
    const plan = await planUndo(c.env, db, state)
    if (c.req.query('confirm') !== 'true') return c.json({ dryRun: true, ...undoReport(plan) })
    await applyUndo(c.env, db, plan)
    // A snapshot provider syncs the state back now. LegiScan's hourly sync does it on its own schedule.
    let sync: { passes: Awaited<ReturnType<typeof runSnapshotSync>> } | { error: string } | undefined
    if (isSnapshotProvider(plan.from)) {
      try {
        sync = { passes: await runSnapshotSync(plan.from, c.env, db, { force: true }) }
      } catch (err) {
        sync = { error: err instanceof Error ? err.message : String(err) }
      }
    }
    return c.json({ ok: true, ...undoReport(plan), ...(sync ? { sync } : {}) })
  } catch (err) {
    if (err instanceof CutoverError) return c.json({ error: err.message }, err.status)
    console.error(`[cutover] undo of ${state} stopped:`, errorText(err), err)
    return c.json({ error: `the undo stopped, and nothing changed: ${err instanceof Error ? err.message : String(err)}` }, 502)
  }
})

// Import specific LIMS measures from any Council Period and track them for one
// tenant as manual picks (full ingest + AI). Body: { "tenantId": "oca",
// "numbers": ["B25-0345", "B25-0291"] }. See importProviderMeasures in
// cron/sync-snapshots.ts and importMeasures in providers/lims.
adminRoutes.post('/lims-import', async (c) => {
  if (!c.env.LIMS_API_KEY) return c.json({ error: 'LIMS is not configured (LIMS_API_KEY unset)' }, 400)
  const body = await c.req.json<{ tenantId?: string; numbers?: unknown }>().catch(() => ({} as { tenantId?: string; numbers?: unknown }))
  const numbers = Array.isArray(body.numbers) ? body.numbers.filter((n): n is string => typeof n === 'string') : []
  if (!body.tenantId || numbers.length === 0) return c.json({ error: 'tenantId and a non-empty numbers array are required' }, 400)
  if (numbers.length > 200) return c.json({ error: 'at most 200 numbers per request' }, 400)
  const db = drizzle(c.env.DB, { schema })
  // The sync links bills only in states their provider owns, so an import
  // into a state LIMS doesn't own would leave its bills half linked.
  const owners = await loadStateOwners(db)
  const unowned = (getProvider('lims').states ?? []).filter(state => ownerOf(owners, state) !== 'lims')
  if (unowned.length > 0) {
    return c.json({ error: `lims doesn't own ${unowned.join(', ')}. Claim it first (POST /api/admin/state-providers/:state).` }, 409)
  }
  try {
    const result = await importProviderMeasures(getProvider('lims'), c.env, db, body.tenantId, numbers)
    return c.json({ ok: true, ...result })
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 404)
  }
})

// Superadmin email check (login-request path). Central is the SOLE issuer of the
// cross-tenant `superadmin_jwt` cookie and mints it INTERNALLY on dashboard
// magic-link verify (see `routes/dash-auth.ts`). There is deliberately NO mint
// route reachable by tenants: a tenant calling a mint endpoint could forge a
// superadmin session for any allowlisted email without a real login (finding H2).
// Tenants only ask whether an email is a superadmin so they can auto-provision a
// local admin when that person magic-links into the tenant directly.
adminRoutes.get('/superadmin/check', (c) => {
  const email = c.req.query('email') ?? ''
  return c.json({ isSuperadmin: isSuperadminEmail(c.env, email) })
})

// SHA-256 hashes of the superadmin allowlist so a tenant can cache them and test
// membership LOCALLY (finding D3) instead of an RPC to `check` per magic-link
// request — a flood of random unknown emails otherwise amplifies into one
// central call each. Hashes (not plaintext) so a compromised tenant gains no
// more than the existing per-email `check` oracle: it can confirm a *guessed*
// address but isn't handed a clean reversible list.
adminRoutes.get('/superadmin/emails', async (c) => {
  const emails = (c.env.SUPERADMIN_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const hashes = await Promise.all(emails.map(sha256Hex))
  return c.json({ hashes })
})

// One superadmin's profile, for an instance refreshing its copy when that person
// signs in by emailed link. Behind the x-admin-secret middleware above, so only
// an authenticated instance gets an answer. The email travels in the body to
// keep it out of request logs.
//
// It answers `{ profile: null }` for anyone who isn't a superadmin, exactly as
// for a superadmin with no saved profile, and does the same database read either
// way, so a caller learns nothing more than the `check` route already tells it.
// A row left behind by someone taken off the list is never returned.
adminRoutes.post('/superadmin/profile', async (c) => {
  const body = await c.req.json<{ email?: unknown }>().catch(() => ({} as { email?: unknown }))
  const email = typeof body?.email === 'string' ? body.email : ''
  const profile = await getSuperadminProfile(drizzle(c.env.DB, { schema }), email)
  const answer = isSuperadminEmail(c.env, email) ? profile : null
  return c.json({ profile: answer })
})

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

// Decode a JWT payload WITHOUT verifying its signature — used only to extract
// `jti`/`exp` from an operator-supplied token for revocation. The operator is
// already authenticated by `x-admin-secret`; worst case they revoke a jti that
// was never issued, which is harmless.
function decodeJwtPayload(token: string): { jti?: unknown; exp?: unknown } | null {
  const seg = token.split('.')[1]
  if (!seg) return null
  try {
    const p = seg.replace(/-/g, '+').replace(/_/g, '/')
    return JSON.parse(atob(p + '==='.slice((p.length + 3) % 4)))
  } catch {
    return null
  }
}

// Operator-only (NOT on the tenant surface allowlist): revoke a single superadmin
// SSO token by its `jti` (finding M3). Accepts `{ jti }` directly or `{ token }`
// (the leaked cookie value) which we decode for its jti/exp. `exp` (epoch seconds)
// is stored so the revocation row self-prunes once the token would expire anyway;
// it defaults to now + the max token TTL. Takes effect immediately on central;
// tenants honor it only within the token's remaining TTL (they have no link to
// this store). See docs/superadmin-revocation.md (Case A0).
adminRoutes.post('/superadmin/revoke', async (c) => {
  const body = await c.req.json<{ jti?: string; token?: string; exp?: number }>().catch(() => ({} as { jti?: string; token?: string; exp?: number }))
  let jti = typeof body.jti === 'string' ? body.jti.trim() : ''
  let exp = typeof body.exp === 'number' && Number.isFinite(body.exp) ? Math.floor(body.exp) : 0
  if (!jti && typeof body.token === 'string') {
    const decoded = decodeJwtPayload(body.token)
    if (decoded && typeof decoded.jti === 'string') jti = decoded.jti.trim()
    if (!exp && decoded && typeof decoded.exp === 'number' && Number.isFinite(decoded.exp)) exp = Math.floor(decoded.exp)
  }
  if (!jti) return c.json({ error: 'jti or token required' }, 400)
  // Any missing / non-future exp falls back to the conservative now + max-TTL, so
  // a bogus past/negative exp can't make the revocation row self-prune (and thus
  // un-revoke) before the token would actually expire.
  const nowSec = Math.floor(Date.now() / 1000)
  if (!exp || exp <= nowSec) exp = nowSec + SUPERADMIN_TOKEN_TTL_SEC
  const db = drizzle(c.env.DB, { schema })
  await revokeSuperadminJti(db, jti, exp)
  return c.json({ ok: true, jti, exp })
})

// Manual trigger / dry-run for the D1 read-spike anomaly watch. The cron runs it
// once daily at 06:00 UTC with no HTTP trigger; this lets an operator confirm the
// CF-analytics query returns real per-DB numbers, check D1 read health on demand,
// and verify the alert logic both ways. Dry-run by default (no email):
//   ?factor=N&floor=N  override the thresholds (e.g. factor=1&floor=0 to confirm a
//                       lowered threshold WOULD fire on otherwise-normal traffic)
//   ?send=1            actually send the ops-alert email when something is flagged
adminRoutes.post('/anomaly-watch', async (c) => {
  const factorRaw = c.req.query('factor')
  const floorRaw = c.req.query('floor')
  const factor = factorRaw !== undefined && factorRaw !== '' ? Number(factorRaw) : undefined
  const floor = floorRaw !== undefined && floorRaw !== '' ? Number(floorRaw) : undefined
  if ((factor !== undefined && !Number.isFinite(factor)) || (floor !== undefined && !Number.isFinite(floor))) {
    return c.json({ error: 'factor and floor must be numbers' }, 400)
  }
  const send = c.req.query('send') === '1'
  const result = await runAnomalyWatch(c.env, { factor, floor, send })
  return c.json(result)
})

adminRoutes.post('/backfill-match-types', async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const allTenants = await db.select({ tenantId: tenants.tenantId }).from(tenants).all()

  const results: { tenantId: string; matched: number; checked: number }[] = []
  const FLUSH_BATCH = 500

  for (const t of allTenants) {
    const kwRows = await db.select({ keyword: keywordRegistry.keyword })
      .from(keywordRegistry)
      .where(eq(keywordRegistry.tenantId, t.tenantId))
      .all()
    const keywords = kwRows.map(r => r.keyword.toLowerCase())

    if (keywords.length === 0) {
      results.push({ tenantId: t.tenantId, matched: 0, checked: 0 })
      continue
    }

    const unlinkedRows = await db.select({
      billId: billTenants.billId,
      title: bills.title,
      description: bills.description,
      billNumber: bills.billNumber,
    })
      .from(billTenants)
      .innerJoin(bills, eq(billTenants.billId, bills.billId))
      .where(and(
        eq(billTenants.tenantId, t.tenantId),
        isNull(billTenants.matchType),
      ))
      .all()

    const matchedIds: number[] = []
    for (const r of unlinkedRows) {
      const haystack = billMatchText(r)
      if (matchesUnion(haystack, keywords).matched) {
        matchedIds.push(r.billId)
      }
    }

    // Promote matched rows in batches
    const updateStmts = matchedIds.map(billId =>
      db.update(billTenants)
        .set({ matchType: 'keyword' })
        .where(and(
          eq(billTenants.billId, billId),
          eq(billTenants.tenantId, t.tenantId),
          isNull(billTenants.matchType),  // guard: never overwrite manual or already-keyword
        ))
    )

    for (let i = 0; i < updateStmts.length; i += FLUSH_BATCH) {
      const chunk = updateStmts.slice(i, i + FLUSH_BATCH) as [any, ...any[]]
      if (chunk.length > 0) await db.batch(chunk)
    }

    results.push({ tenantId: t.tenantId, matched: matchedIds.length, checked: unlinkedRows.length })
  }

  return c.json({ ok: true, results })
})

// POST /admin/sync-keywords/:tenantId — re-evaluate a tenant's current keywords
// against bills already linked to that tenant (match_type IS NULL only — already-matched
// bills and manually-added bills are untouched). For each newly-matching bill, promote
// match_type='keyword' and queue through the ingestor with forceAI:true so it gets
// text fetched and full-text AI run on the tenant side.
//
// Rate-limited per tenant (60s cooldown) and capped at 1000 newly-matched bills per call.
adminRoutes.post('/sync-keywords/:tenantId', guardCallerTenantParam(), async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  // Rate limit
  const now = Date.now()
  const lastRun = lastSyncKeywordsAt.get(tenantId)
  if (lastRun && now - lastRun < SYNC_KEYWORDS_COOLDOWN_MS) {
    const retryInSec = Math.ceil((SYNC_KEYWORDS_COOLDOWN_MS - (now - lastRun)) / 1000)
    return c.json({ error: `rate limited; retry in ${retryInSec}s` }, 429)
  }
  lastSyncKeywordsAt.set(tenantId, now)

  // Load tenant keywords from central's keyword_registry
  const kwRows = await db.select({ keyword: keywordRegistry.keyword })
    .from(keywordRegistry)
    .where(eq(keywordRegistry.tenantId, tenantId))
    .all()
  const keywords = kwRows.map(r => r.keyword.toLowerCase())
  if (keywords.length === 0) {
    return c.json({ ok: true, newlyMatched: 0, candidates: 0, truncated: false, note: 'no keywords configured' })
  }

  // Find unmatched bill_tenants rows joined with bills metadata.
  // Only consider bills currently match_type=null — already-matched bills are untouched.
  const candidates = await db.select({
    billId: billTenants.billId,
    title: bills.title,
    description: bills.description,
    billNumber: bills.billNumber,
  })
    .from(billTenants)
    .innerJoin(bills, eq(billTenants.billId, bills.billId))
    .where(and(
      eq(billTenants.tenantId, tenantId),
      isNull(billTenants.matchType),
    ))
    .all()

  // Evaluate keyword match. Stop once we hit the cap.
  const newlyMatched: number[] = []
  for (const row of candidates) {
    const hay = billMatchText(row)
    if (matchesUnion(hay, keywords).matched) {
      newlyMatched.push(row.billId)
      if (newlyMatched.length >= SYNC_KEYWORDS_CAP) break
    }
  }
  const truncated = newlyMatched.length >= SYNC_KEYWORDS_CAP

  // Promote match_type='keyword' in batches. Guard against overwriting manual rows.
  const FLUSH_BATCH = 500
  const updateStmts = newlyMatched.map(billId =>
    db.update(billTenants)
      .set({ matchType: 'keyword' })
      .where(and(
        eq(billTenants.billId, billId),
        eq(billTenants.tenantId, tenantId),
        isNull(billTenants.matchType),
      ))
  )
  for (let i = 0; i < updateStmts.length; i += FLUSH_BATCH) {
    const chunk = updateStmts.slice(i, i + FLUSH_BATCH) as [any, ...any[]]
    if (chunk.length > 0) await db.batch(chunk)
  }

  // Queue each newly-matched bill to the ingestor with forceAI:true.
  // The ingestor will call getBill() once per message (1 LegiScan API call per bill),
  // download text, then notify the tenant with forceAI so the tenant runs AI on full text.
  // A keyword re-run's matches are bulk: bills the tenant already had, newly
  // matched by a configuration change, stay out of its feed and digest.
  for (const group of await groupByIngestQueue(newlyMatched, c.env, db)) {
    for (let i = 0; i < group.billIds.length; i += 100) {
      const batch = group.billIds.slice(i, i + 100).map(billId => ({
        body: { billId, forceAI: true, matchProvenance: { [tenantId]: 'bulk' } } satisfies BillMessage,
      }))
      await group.queue.sendBatch(batch)
    }
  }

  return c.json({
    ok: true,
    tenantId,
    candidates: candidates.length,
    newlyMatched: newlyMatched.length,
    truncated,
  })
})

// POST /admin/fetch-missing-texts/:tenantId
// Finds all keyword-matched bills for a tenant that have no R2 text yet and
// queues each to the ingestor. A bill whose stored detail is current goes with
// skipFetch: its texts download from their state_links with no getBill() call,
// so this works on a central with no provider key. The rest fetch the bill
// first, ~1 provider call each. Uses forceMetadata:true so the post-download
// tenant notification passes through DEMO_MODE queue gates.
adminRoutes.post('/fetch-missing-texts/:tenantId', async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  // By default only queue keyword-matched/manual bills. Pass ?allBills=true to
  // include non-keyword bills (matchType IS NULL) — useful for demo catch-ups.
  const allBills = c.req.query('allBills') === 'true'

  // Bills for this tenant that have no bill_texts row with a non-null r2_key
  const rows = await db.select({
    billId: schema.billTenants.billId, changeHash: bills.changeHash, detailHash: bills.detailHash,
  })
    .from(schema.billTenants)
    .leftJoin(bills, eq(bills.billId, schema.billTenants.billId))
    .leftJoin(
      schema.billTexts,
      and(eq(schema.billTexts.billId, schema.billTenants.billId), isNotNull(schema.billTexts.r2Key)),
    )
    .where(and(
      eq(schema.billTenants.tenantId, tenantId),
      allBills ? undefined : isNotNull(schema.billTenants.matchType),  // optional matchType filter
      isNull(schema.billTexts.billId),           // LEFT JOIN miss → no R2 text found
    ))
    .all()

  // Detail fetched at the bill's current change: its texts rows are current too.
  const textOnlyIds = new Set(rows.filter(r => r.detailHash !== null && r.detailHash === r.changeHash).map(r => r.billId))

  let queued = 0
  for (const { queue, billIds } of await groupByIngestQueue(rows.map(r => r.billId), c.env, db)) {
    for (let i = 0; i < billIds.length; i += 100) {
      await queue.sendBatch(
        billIds.slice(i, i + 100).map(billId => ({
          body: (textOnlyIds.has(billId) ? { billId, forceMetadata: true, skipFetch: true } : { billId, forceMetadata: true }) as IngestorMessage,
        }))
      )
      queued += Math.min(100, billIds.length - i)
      if (i + 100 < billIds.length) await new Promise(res => setTimeout(res, 200))
    }
  }

  return c.json({ ok: true, tenantId, queued, total: rows.length, textOnly: textOnlyIds.size })
})

// POST /admin/refetch-fragment-texts — re-download every stored document whose
// state_link selects its version with a URL fragment.
//
// A fragment never reaches the server, so those documents hold whatever version
// was current when we fetched them rather than the version their doc_id names.
// Selecting on the fragment rather than on a state keeps the endpoint a
// description of the defect: 544 rows today, all California.
//
// skipFetch suppresses the getBill metadata call, so the spend is one
// getBillText per document and nothing more.
adminRoutes.post('/refetch-fragment-texts', async (c) => {
  const dryRun = c.req.query('dryRun') === 'true'
  const db = drizzle(c.env.DB, { schema })

  const rows = await db.select({ billId: schema.billTexts.billId })
    .from(schema.billTexts)
    .where(and(
      isNotNull(schema.billTexts.r2Key),
      like(schema.billTexts.stateLink, '%#%'),
    ))
    .all()

  const billIds = [...new Set(rows.map(r => r.billId))]
  if (dryRun) return c.json({ ok: true, rows: rows.length, bills: billIds.length, queued: 0, dryRun: true })

  let queued = 0
  for (const group of await groupByIngestQueue(billIds, c.env, db)) {
    for (let i = 0; i < group.billIds.length; i += 100) {
      await group.queue.sendBatch(
        group.billIds.slice(i, i + 100).map(billId => ({
          body: { billId, forceTextRefetch: true, skipFetch: true } as IngestorMessage,
        }))
      )
      queued += Math.min(100, group.billIds.length - i)
      if (i + 100 < group.billIds.length) await new Promise(res => setTimeout(res, 200))
    }
  }

  return c.json({ ok: true, rows: rows.length, bills: billIds.length, queued, dryRun: false })
})

// Shared body for /refresh-stubs and /refresh-metadata: both queue a batch of
// LegiScan-free notification messages for a tenant's bill_tenants rows, scoped
// by match_type (stub vs. matched) and optionally by state, differing only in
// which notification flag they set. No LegiScan calls, no AI runs either way.
async function refreshTenantLinks(
  c: Context<{ Bindings: Env }>,
  // tenantId is passed in rather than read from `c` here: this helper takes a
  // generic Context, so Hono cannot narrow `c.req.param('tenantId')` to string
  // the way it does inside a route handler that declares the path.
  opts: { tenantId: string; matched: boolean; flag: 'stubOnly' | 'metadataOnly' },
) {
  const db = drizzle(c.env.DB, { schema })
  const { tenantId } = opts
  const state = c.req.query('state')?.toUpperCase()

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  const matchTypeCond = opts.matched ? isNotNull(billTenants.matchType) : isNull(billTenants.matchType)

  // bill_tenants has no state column, so only join to bills when a state filter
  // is requested — the unscoped query stays identical to the pre-filter query.
  const links = state
    ? await db.select({ billId: billTenants.billId })
      .from(billTenants)
      .innerJoin(bills, eq(bills.billId, billTenants.billId))
      .where(and(eq(billTenants.tenantId, tenantId), matchTypeCond, eq(bills.state, state)))
      .all()
    : await db.select({ billId: billTenants.billId })
      .from(billTenants)
      .where(and(eq(billTenants.tenantId, tenantId), matchTypeCond))
      .all()

  const bodies = links.map(l => ({
    tenantId,
    billId: toHandle(l.billId),
    [opts.flag]: true,
  } as NotificationMessage))

  // Binding-first, HTTP fallback by queue_id for tenants without a static binding.
  const outcome = await deliverBatchToTenant(c.env, tenantId, tenant.queueId ?? null, bodies)
  if (outcome === 'dropped' && bodies.length > 0) {
    return c.json({ error: `no delivery path for tenant ${tenantId} (no binding, no queue_id)` }, 400)
  }

  return c.json({ ok: true, tenantId, queued: bodies.length, via: outcome, state: state ?? null })
}

// One-time catch-up for stale stub data. For every bill_tenants row with
// match_type IS NULL for the given tenant, send a stubOnly queue message
// so the tenant refreshes its metadata from central's bills table.
// No LegiScan calls, no AI runs. Optional ?state=<two-letter state> scopes
// the sweep to one state instead of all of the tenant's unmatched bills.
adminRoutes.post('/refresh-stubs/:tenantId', async (c) => {
  return refreshTenantLinks(c, { tenantId: c.req.param('tenantId'), matched: false, flag: 'stubOnly' })
})

// Sibling of /refresh-stubs for already-matched bills: sends metadataOnly
// (refresh from central, skip text fetch + AI) instead of stubOnly. Same
// LegiScan-free guarantee, same optional ?state= filter.
adminRoutes.post('/refresh-metadata/:tenantId', async (c) => {
  return refreshTenantLinks(c, { tenantId: c.req.param('tenantId'), matched: true, flag: 'metadataOnly' })
})

// POST /admin/resend-bills
// Body: { billIds: number[] }. Sends metadataOnly for exactly those bills to every
// tenant linked to them in bill_tenants, whatever the link's match type (a stub, a
// bill analyzed and no longer matched, a matched bill). The tenant re-reads central's
// copy of each, so history, sponsors, and the other fields follow a repair of central's
// rows (scripts/dedupe-seed-child-rows.ts). The message carries no match type, so the
// tenant keeps the one it has. No provider calls, no AI runs. Bills no tenant links are
// skipped. A tenant with no delivery path is named in `dropped`; the others still get theirs.
const RESEND_BILLS_MAX = 5000
adminRoutes.post('/resend-bills', async (c) => {
  const raw = (await c.req.json().catch(() => null)) as { billIds?: unknown } | null
  const ids = raw?.billIds
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > RESEND_BILLS_MAX
      || !ids.every(n => Number.isInteger(n) && n > 0)) {
    return c.json({ error: `billIds must be 1 to ${RESEND_BILLS_MAX} positive integers` }, 400)
  }
  const billIds = [...new Set(ids as number[])]
  const db = drizzle(c.env.DB, { schema })

  const byTenant = new Map<string, { queueId: string | null; billIds: number[] }>()
  for (let i = 0; i < billIds.length; i += 90) {
    const rows = await db.select({ billId: billTenants.billId, tenantId: billTenants.tenantId, queueId: tenants.queueId })
      .from(billTenants)
      .innerJoin(tenants, eq(tenants.tenantId, billTenants.tenantId))
      .where(inArray(billTenants.billId, billIds.slice(i, i + 90)))
      .all()
    for (const r of rows) {
      const t = byTenant.get(r.tenantId) ?? { queueId: r.queueId ?? null, billIds: [] }
      t.billIds.push(r.billId)
      byTenant.set(r.tenantId, t)
    }
  }

  const queued: Record<string, number> = {}
  const dropped: string[] = []
  for (const [tenantId, t] of [...byTenant].sort(([a], [b]) => a.localeCompare(b))) {
    const bodies = t.billIds.map(id => ({ tenantId, billId: toHandle(id), metadataOnly: true } as NotificationMessage))
    const outcome = await deliverBatchToTenant(c.env, tenantId, t.queueId, bodies)
    if (outcome === 'dropped') dropped.push(tenantId)
    else queued[tenantId] = bodies.length
  }
  return c.json({ ok: true, bills: billIds.length, queued, ...(dropped.length > 0 ? { dropped } : {}) })
})

// POST /admin/backfill-stub-actions/:tenantId
// One-off heal for monitoring-only (match_type=null) bills whose latest action went stale
// because a raw pass advanced their change_hash before a full pass could refresh last_action
// (the pre-fix "swallow" bug). Unlike /refresh-stubs — which only re-sends stubOnly and would
// just re-deliver central's already-stale row — this re-pulls getMasterList for the tenant's
// covered sessions (1 LegiScan call per session), refreshes central's bills row for any stub
// whose action actually differs, then sends stubOnly so the tenant re-fetches fresh metadata.
// Zero getBill calls.
//
// Scope with ?sessionId=<id> to limit to one session (cheapest, 1 call). Without it, every
// session in the tenant's stateCoverage is checked; wildcard ('*') coverage REQUIRES an
// explicit ?sessionId to avoid an unbounded masterlist sweep.
adminRoutes.post('/backfill-stub-actions/:tenantId', async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const tenantId = c.req.param('tenantId')
  const sessionIdParam = c.req.query('sessionId')

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  // Fail fast if there's no delivery path — this route makes LegiScan calls
  // (quota) before notifying, so don't burn them on an undeliverable tenant.
  const hasDeliveryPath = !!getTenantQueue(c.env, tenantId) || (!!tenant.queueId && queuesRestEnabled(c.env))
  if (!hasDeliveryPath) return c.json({ error: `no delivery path for tenant ${tenantId} (no binding, no queue_id)` }, 400)

  // Resolve which sessions to check, as their provider needs them.
  const sessionRef = {
    sessionId: sessions.sessionId, state: sessions.state, sessionTag: sessions.sessionTag,
    yearStart: sessions.yearStart, yearEnd: sessions.yearEnd, provider: sessions.provider,
  }
  let sessionRefs: (SessionRef & { provider: string })[]
  if (sessionIdParam) {
    const sid = parseInt(sessionIdParam, 10)
    if (isNaN(sid)) return c.json({ error: 'invalid sessionId' }, 400)
    // A session central has no row for has no synced bills, so no stubs to heal.
    const row = await db.select(sessionRef).from(sessions).where(eq(sessions.sessionId, sid)).get()
    if (!row) return c.json({ error: 'session not found' }, 404)
    sessionRefs = [row]
  } else {
    let coverage: string[]
    try { coverage = JSON.parse(tenant.stateCoverage) } catch { coverage = [] }
    if (coverage.includes('*')) {
      return c.json({ error: 'wildcard tenant: pass ?sessionId=<id> to scope the backfill' }, 400)
    }
    if (coverage.length === 0) {
      return c.json({ ok: true, tenantId, sessionsChecked: 0, refreshed: 0, notified: 0 })
    }
    sessionRefs = await db.select(sessionRef)
      .from(sessions).where(inArray(sessions.state, coverage)).all()
  }
  const sessionIds = sessionRefs.map(s => s.sessionId)

  const now = nowDb()
  // notifyIds accumulates all in-scope stub bill IDs (regardless of staleness) so
  // we always notify the tenant — even when central is already fresh for a session
  // (second-tenant scenario where another tenant's earlier run refreshed central).
  const notifyIds = new Set<number>()
  let refreshed = 0

  for (const session of sessionRefs) {
    const { sessionId } = session
    // Each session's list comes from its own provider, by the row's `provider`
    // column. A snapshot provider has no list to call here: its stubs refresh
    // on its own sync.
    const provider = findProvider(session.provider)
    if (!provider?.listMeasures) continue
    // The provider logs each call as it goes out, so the row records the outbound
    // attempt, not the intent to make one; these params say why it was spent.
    const ctx = providerContext(provider, c.env, db, { reason: 'backfill-stub-actions', tenantId })
    // 1 LegiScan call per LegiScan session.
    let list: SyncEntry[]
    try {
      list = await provider.listMeasures(session, ctx)
    } catch (err) {
      console.error('[backfill-stub-actions] master list fetch failed for session', sessionId, errorText(err), err)
      return c.json({ ok: false, error: 'masterlist_fetch_failed', sessionId }, 500)
    }
    if (list.length === 0) continue

    // This tenant's stub (match_type=null) links within this session.
    const billIds = list.map(b => b.bill_id)
    const stubBillIds = new Set<number>()
    for (let i = 0; i < billIds.length; i += 80) {
      const chunk = billIds.slice(i, i + 80)
      const links = await db.select({ billId: billTenants.billId })
        .from(billTenants)
        .where(and(
          eq(billTenants.tenantId, tenantId),
          isNull(billTenants.matchType),
          inArray(billTenants.billId, chunk),
        ))
        .all()
      for (const l of links) {
        stubBillIds.add(l.billId)
        notifyIds.add(l.billId)  // always notify, independent of central staleness
      }
    }
    if (stubBillIds.size === 0) continue

    // Stored rows for those stubs, to detect staleness against the live masterlist.
    const stored = new Map<number, { lastAction: string | null; lastActionDate: string | null; status: number }>()
    const stubIds = [...stubBillIds]
    for (let i = 0; i < stubIds.length; i += 80) {
      const chunk = stubIds.slice(i, i + 80)
      const rows = await db.select({
        billId: bills.billId,
        lastAction: bills.lastAction,
        lastActionDate: bills.lastActionDate,
        status: bills.status,
      }).from(bills).where(inArray(bills.billId, chunk)).all()
      for (const r of rows) {
        stored.set(r.billId, { lastAction: r.lastAction, lastActionDate: r.lastActionDate, status: r.status })
      }
    }

    const updates: any[] = []
    for (const entry of list) {
      if (!stubBillIds.has(entry.bill_id)) continue
      const s = stored.get(entry.bill_id)
      if (!s) continue
      // Compare actual action fields, NOT change_hash — the swallowed bills already have a
      // matching hash (that's the bug); their last_action is what's stale.
      const stale =
        s.lastAction !== (entry.last_action ?? null) ||
        s.lastActionDate !== (entry.last_action_date ?? null) ||
        s.status !== (entry.status ?? s.status)
      if (!stale) continue

      updates.push(
        db.update(bills).set({
          changeHash: entry.change_hash,
          title: entry.title ?? entry.number,
          description: entry.description ?? null,
          status: entry.status ?? s.status,
          statusDate: entry.status_date ?? null,
          lastAction: entry.last_action ?? null,
          lastActionDate: entry.last_action_date ?? null,
          url: entry.url ?? null,
          updatedAt: now,
        }).where(eq(bills.billId, entry.bill_id))
      )
    }

    for (let i = 0; i < updates.length; i += 500) {
      const chunk = updates.slice(i, i + 500) as [any, ...any[]]
      if (chunk.length > 0) await db.batch(chunk)
    }
    refreshed += updates.length
  }

  // Notify the tenant for ALL in-scope stubs — regardless of whether central was
  // stale. Decoupling refresh from notify fixes the second-tenant scenario: once
  // one tenant's run freshens central, a subsequent run for a different tenant
  // still notifies that tenant's stubs even though refreshed === 0.
  const notifyBodies = [...notifyIds].map(billId => (
    { tenantId, billId: toHandle(billId), stubOnly: true } as NotificationMessage
  ))

  let notified = 0
  try {
    // Binding-first, HTTP fallback by queue_id.
    await deliverBatchToTenant(c.env, tenantId, tenant.queueId ?? null, notifyBodies)
    notified = notifyBodies.length
  } catch (err) {
    console.error('[backfill-stub-actions] delivery failed after', notified, 'sent:', errorText(err), err)
    return c.json(
      { ok: false, error: 'queue_backpressure', sessionId: sessionIds[0] ?? null, refreshed, sent: notified },
      429,
      { 'Retry-After': '30' },
    )
  }

  return c.json({ ok: true, tenantId, sessionsChecked: sessionIds.length, refreshed, notified })
})

// POST /admin/update-bill-match-types/:tenantId
// Batch-update bill_tenants.match_type for a tenant. Accepts only 'manual' or null —
// 'keyword' promotion is handled by sync-keywords. Never downgrades 'manual' rows.
adminRoutes.post('/update-bill-match-types/:tenantId', guardCallerTenantParam(), async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  const body = await c.req.json() as { updates: { externalId: string; matchType: 'manual' | null }[] }
  if (!Array.isArray(body?.updates) || body.updates.length === 0) {
    return c.json({ ok: true, updated: 0 })
  }

  const BATCH = 200
  let updated = 0

  for (let i = 0; i < body.updates.length; i += BATCH) {
    const chunk = body.updates.slice(i, i + BATCH)
    const stmts = chunk.flatMap(({ externalId, matchType }) => {
      const billId = parseHandle(externalId)
      if (billId === null) return []
      if (matchType === null) {
        // Only demote from 'keyword' — never touch 'manual' rows
        return [db.update(schema.billTenants)
          .set({ matchType: null })
          .where(and(
            eq(schema.billTenants.billId, billId),
            eq(schema.billTenants.tenantId, tenantId),
            eq(schema.billTenants.matchType, 'keyword'),
          ))]
      } else {
        // Promoting to 'manual' — always allowed
        return [db.update(schema.billTenants)
          .set({ matchType: 'manual' })
          .where(and(
            eq(schema.billTenants.billId, billId),
            eq(schema.billTenants.tenantId, tenantId),
          ))]
      }
    })
    if (stmts.length > 0) {
      await db.batch(stmts as [any, ...any[]])
      updated += stmts.length
    }
  }

  return c.json({ ok: true, updated })
})

// Re-ingest a single bill by LegiScan bill_id. Triggers a fresh getBill call
// and refreshes all child rows. Used to backfill data for individual bills.
adminRoutes.post('/reingest-bill/:billId', async (c) => {
  const billId = parseInt(c.req.param('billId'), 10)
  if (isNaN(billId)) return c.json({ error: 'invalid billId' }, 400)

  const queue = await ingestQueueForBill(billId, c.env, drizzle(c.env.DB, { schema }))
  await queue.send({ billId } as IngestorMessage)
  return c.json({ ok: true, billId, queued: true })
})

// Refetch one bill's stored texts, past the retry cap on a changed text hash.
// Unlike /refetch-fragment-texts this does not set skipFetch: the ingest reads
// the bill's current hashes from its provider, so a document that gave up on a
// new hash takes that hash and its bytes together, or keeps the old pair if the
// fetch fails again. One provider call plus one download per stored document.
adminRoutes.post('/refetch-bill-text/:billId', async (c) => {
  const billId = parseInt(c.req.param('billId'), 10)
  if (isNaN(billId)) return c.json({ error: 'invalid billId' }, 400)

  const queue = await ingestQueueForBill(billId, c.env, drizzle(c.env.DB, { schema }))
  await queue.send({ billId, forceTextRefetch: true } as IngestorMessage)
  return c.json({ ok: true, billId, queued: true })
})

// Re-ingest every fully-tracked bill for a tenant. Triggers a fresh getBill call
// for each bill, refreshing all child tables (supplements, amendments, history,
// sponsors, etc.).
//
// Filter: bill_tenants.match_type IN ('keyword','manual'). Monitoring-only stubs
// (match_type = null) are intentionally excluded — re-fetching them would burn
// API quota for data the UI doesn't surface.
//
// SAFETY: defaults to dry run. Pass ?confirm=true to actually queue. Each queued
// message triggers one getBill() LegiScan call — be mindful of the monthly quota (10k on the free tier).
//
// ?provider=<id> limits it to that provider's bills, on that provider's ingest
// queue. `?provider=lims` re-ingests a tenant's DC bills with one LIMS details
// call each and no LegiScan calls (after a LIMS mapping change, say).
adminRoutes.post('/reingest-tenant/:tenantId', async (c) => {
  const tenantId = c.req.param('tenantId')
  const confirm = c.req.query('confirm') === 'true'
  const providerId = c.req.query('provider')
  const provider = providerId ? findProvider(providerId) : undefined
  if (providerId && !provider) return c.json({ error: `unknown provider ${providerId}` }, 400)
  // Every message would fail at fetchMeasure (LIMS without LIMS_API_KEY, say).
  if (provider && !providerConfigured(provider, c.env)) return c.json({ error: `${provider.id} isn't configured on this central` }, 409)
  const db = drizzle(c.env.DB, { schema })

  const tenant = await db.select().from(tenants).where(eq(tenants.tenantId, tenantId)).get()
  if (!tenant) return c.json({ error: 'tenant not found' }, 404)

  const tracked = and(eq(billTenants.tenantId, tenantId), isNotNull(billTenants.matchType))
  const rows = provider
    ? await db.select({ billId: billTenants.billId }).from(billTenants)
      .innerJoin(bills, eq(bills.billId, billTenants.billId))
      .where(and(tracked, eq(bills.provider, provider.id))).all()
    : await db.select({ billId: billTenants.billId }).from(billTenants).where(tracked).all()

  if (!confirm) {
    return c.json({
      tenantId,
      ...(provider ? { provider: provider.id } : {}),
      matched: rows.length,
      wouldQueue: rows.length,
      dryRun: true,
      note: provider && provider.id !== DEFAULT_PROVIDER_ID
        ? `Pass ?confirm=true to actually queue. Each queued message makes ${provider.id}'s per-bill calls, and no LegiScan call.`
        : 'Pass ?confirm=true to actually queue. Each queued message triggers one getBill() LegiScan call.',
    })
  }

  const queue = ingestQueueForId(providerId, c.env)
  let queued = 0
  const BATCH = 100
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH).map(r => ({
      body: { billId: r.billId } as IngestorMessage,
    }))
    if (batch.length > 0) {
      await queue.sendBatch(batch)
      queued += batch.length
    }
  }

  return c.json({ tenantId, ...(provider ? { provider: provider.id } : {}), matched: rows.length, queued, dryRun: false })
})
