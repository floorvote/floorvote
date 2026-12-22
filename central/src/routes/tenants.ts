import { coversSession, deliverableLink } from '../lib/sessionCoverage'
import { Hono, type Context } from 'hono'
import { drizzle } from 'drizzle-orm/d1'
import { groupByIngestQueue, ingestQueueForBill } from '../lib/providerRouting'
import { eq, and, isNull, isNotNull, inArray, asc, desc, count, exists, sql } from 'drizzle-orm'
import { matchesUnion, billMatchText, MAX_KEYWORDS, MAX_REGISTERED_KEYWORD_LENGTH } from '../lib/keywords'
import * as schema from '../db/schema'
import { secretsMatch } from '../lib/auth'
import { dbTimeAgo, nowDb } from '../lib/dbTime'
import type { BillMessage, Db, Env } from '../types'
import { calendarBlockEvents, calendarKind, type CalendarRow } from '../lib/billCalendar'
import { bodyEventDetails, bodyEventOptions, calendarCoverage, type BodyEventDetail, type BodyEventOptions } from '../lib/bodyEvents'
import { coverageCapabilities } from '../lib/capabilities'
import { coverageAttribution } from '../lib/attribution'
import { httpUrl } from '../../../shared/httpUrl'
import { listStateOwnership } from '../lib/stateProviders'
import { DEFAULT_PROVIDER_ID, findProvider, getProvider } from '../providers'
import { ownerOfState } from '../lib/stateProviders'
import { getTenantQueue, tenantQueueBindingName } from '../lib/tenantQueue'
import { deliverBatchToTenant, deliverToTenant } from '../lib/tenantDelivery'
import { ensureQueue, resolveQueueId, queuesRestEnabled } from '../lib/queuesRest'
import { resolveTenantRpc } from '../lib/tenantRpc'
import { isKnownCoverage, knownCoverage, mergeCoverage, storedCoverage } from '../lib/coverage'
import { isSafeTenantApiUrl } from '../lib/safeUrl'
import { guardCallerTenantParam, guardCallerTenantBody, CALLER_TENANT_HEADER } from '../lib/callerTenant'
import { HANDLE_FORM_HEADER, readsNeutralHandles, toHandle, toTenantHandle } from '../lib/billHandle'
import { sendsNeutralHandles } from '../lib/tenantHandles'
import { refreshRequestedBills } from '../lib/fetchRequests'
import { orderedSessions } from '../lib/sessionOrder'
import { errorText } from '../../../shared/errorText'

const REPROCESS_LIMIT = 1000
// Rows per bill_tenants upsert in promote-bills: 3 bound parameters each, under D1's limit of 100.
const PROMOTE_UPSERT_CHUNK = 30

export const tenantsRoutes = new Hono<{ Bindings: Env }>()

tenantsRoutes.use('*', async (c, next) => {
  if (!(await secretsMatch(c.req.header('x-admin-secret'), c.env.ADMIN_SECRET))) {
    return c.json({ error: 'unauthorized' }, 401)
  }
  return next()
})

// GET /tenants/current-session/:state — the state's newest regular session.
// Used by a tenant's GET /bills/draft-defaults to pick a default year for a new
// draft bill. It is the state's current regular session (lib/sessionOrder.ts);
// sineDie tells the caller whether that session has already adjourned, which is
// when a draft belongs to the NEXT one.
tenantsRoutes.get('/current-session/:state', async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const state = c.req.param('state').toUpperCase()
  // "*" is coverage of every state, never one state: refuse it rather than read them all.
  if (state === '*') return c.json({ error: 'not a state' }, 400)
  const row = ((await orderedSessions(db, [state]))[state] ?? []).find(s => s.current && !s.special)
  if (!row) return c.json({ error: 'no session for state' }, 404)
  return c.json({ yearStart: row.yearStart, yearEnd: row.yearEnd, sineDie: row.sineDie })
})

// GET /tenants/:tenantId/sessions — each state the tenant covers, with its
// sessions in the state's order and which are current (lib/sessionOrder.ts).
// Instances keep a copy to order a bill list across sessions.
tenantsRoutes.get('/:tenantId/sessions', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const { coverage } = await tenantCapabilities(db, c.req.param('tenantId'))
  return c.json({ states: await orderedSessions(db, coverage) })
})

tenantsRoutes.post('/register', guardCallerTenantBody(), async (c) => {
  const body = await c.req.json<{
    tenantId: string
    name: string
    apiUrl: string
    stateCoverage: string[]
    keywords?: string[]
    aiContextPersonalized?: boolean
  }>()

  // H3: validate apiUrl before any DB write, as defense in depth against SSRF.
  // Central sends no shared secret to a registered apiUrl. The operator sign-in handoff sends a
  // token there that only that instance accepts.
  if (!body.apiUrl || !isSafeTenantApiUrl(body.apiUrl)) {
    return c.json(
      { error: 'apiUrl must be a valid https:// URL with a public DNS hostname (no IPs, localhost, or .local)' },
      400,
    )
  }

  const db = drizzle(c.env.DB, { schema })
  const now = nowDb()

  // H4: cross-tenant re-homing mitigation (auto-heal variant).
  // If a row already exists and the incoming apiUrl origin differs from the stored one,
  // this is almost always a legitimate operator action (e.g. migrating a tenant to a new
  // domain). register is already gated by ADMIN_SECRET / the same-account TenantApi
  // binding, so a changed origin is not an open re-homing vector. This previously
  // hard-rejected (400), which silently froze a tenant's config/keyword sync to central
  // after a domain migration until someone noticed. Instead, accept the new origin (the
  // upsert below updates the stored apiUrl) and log loudly so an *unexpected* change is
  // still visible.
  const existingForRehome = await db
    .select({ apiUrl: schema.tenants.apiUrl })
    .from(schema.tenants)
    .where(eq(schema.tenants.tenantId, body.tenantId))
    .get()
  if (existingForRehome?.apiUrl) {
    try {
      const storedOrigin = new URL(existingForRehome.apiUrl).origin
      const incomingOrigin = new URL(body.apiUrl).origin
      if (storedOrigin !== incomingOrigin) {
        console.warn(
          `[register] tenant "${body.tenantId}" apiUrl origin changed ` +
          `${storedOrigin} -> ${incomingOrigin}; accepting and updating the stored apiUrl. ` +
          `If this was not an intended migration, investigate.`,
        )
      }
    } catch {
      // Unparseable URL shouldn't happen after isSafeTenantApiUrl; ignore and let the
      // upsert proceed with the already-validated incoming apiUrl.
    }
  }

  // Merge (don't overwrite) state_coverage. A tenant can accrue states from
  // seed-session that aren't in its association_config; overwriting here would
  // drop them on the next register and stop the cron polling them.
  const existingTenant = await db.select({ stateCoverage: schema.tenants.stateCoverage })
    .from(schema.tenants).where(eq(schema.tenants.tenantId, body.tenantId)).get()
  const existingCoverage = existingTenant ? storedCoverage(existingTenant.stateCoverage) : null
  // Only known state codes (or the wildcard) are kept, since this joins the set of
  // states central syncs for every instance. Anything else is ignored and the rest kept.
  const sentCoverage = knownCoverage(body.stateCoverage)
  const ignored = Array.isArray(body.stateCoverage)
    ? body.stateCoverage.filter((s) => !isKnownCoverage(s)).length
    : (body.stateCoverage == null ? 0 : 1)
  if (ignored > 0) {
    console.warn(`[register] tenant "${body.tenantId}": ignored ${ignored} stateCoverage entries that are not known state codes`)
  }
  const mergedCoverage = JSON.stringify(mergeCoverage(knownCoverage(existingCoverage), sentCoverage))

  await db.insert(schema.tenants).values({
    tenantId:              body.tenantId,
    name:                  body.name,
    apiUrl:                body.apiUrl,
    stateCoverage:         mergedCoverage,
    active:                true,
    lastSeenAt:            now,
    aiContextPersonalized: body.aiContextPersonalized ?? false,
  }).onConflictDoUpdate({
    target: schema.tenants.tenantId,
    set: {
      name:                  body.name,
      apiUrl:                body.apiUrl,
      lastSeenAt:            now,
      stateCoverage:         mergedCoverage,
      aiContextPersonalized: body.aiContextPersonalized ?? false,
    },
  })

  if (Array.isArray(body.keywords) && body.keywords.length > 0) {
    // Keep any keyword the instance has saved, whatever its wildcards, so an upgrade never stops
    // one from matching. The instance caps keywords an admin adds. Only the list's size and a
    // keyword's hard length bound are enforced here.
    const sent = body.keywords.slice(0, MAX_KEYWORDS)
    if (sent.length < body.keywords.length) {
      console.warn(`[register] tenant "${body.tenantId}": dropped ${body.keywords.length - sent.length} keywords past the first ${MAX_KEYWORDS}`)
    }
    const usable = sent.filter((kw): kw is string => typeof kw === 'string' && kw.length <= MAX_REGISTERED_KEYWORD_LENGTH)
    if (usable.length < sent.length) {
      console.warn(`[register] tenant "${body.tenantId}": ignored ${sent.length - usable.length} keywords that are not text or are over ${MAX_REGISTERED_KEYWORD_LENGTH} characters`)
    }
    await db.delete(schema.keywordRegistry)
      .where(eq(schema.keywordRegistry.tenantId, body.tenantId))
    for (const kw of usable) {
      await db.insert(schema.keywordRegistry)
        .values({ tenantId: body.tenantId, keyword: kw })
        .onConflictDoNothing()
    }
  }

  // Delivery is binding-first (see lib/tenantDelivery.ts): a static TENANT_QUEUE_<ID>
  // producer binding, when present, is used and the stored queue_id is ignored. So if a
  // binding exists we must NOT run the dynamic resolver — resolving a guessed queue name
  // could create a phantom queue and clobber a known-good queue_id.
  const queueBindingPresent = !!getTenantQueue(c.env, body.tenantId)

  // Dynamic delivery (unbound tenants): resolve this tenant's Cloudflare queue and store
  // its id, so central can HTTP-publish bills without a hand-added TENANT_QUEUE_<ID>
  // binding + redeploy. The queue-name prefix is operator-configurable via
  // TENANT_QUEUE_PREFIX (default "floorvote"); a deployment that renames its tenant queues
  // (e.g. "acme-<id>-queue") sets it so the resolver finds the REAL queue. The tenant's own
  // consumer creates this queue at deploy time, so it normally already exists here — a
  // MISSING queue almost always means a naming mismatch (prefix not set), and creating one
  // then yields a phantom queue with no consumer while the tenant silently receives no
  // bills. So warn loudly on create rather than failing silently.
  let queueId: string | null = null
  if (!queueBindingPresent && queuesRestEnabled(c.env)) {
    const prefix = c.env.TENANT_QUEUE_PREFIX || 'floorvote'
    const queueName = `${prefix}-${body.tenantId}-queue`
    try {
      queueId = await resolveQueueId(c.env, queueName)
      if (!queueId) {
        console.warn(
          `[register] no existing queue named "${queueName}" for tenant "${body.tenantId}" — ` +
          `creating it, but if this tenant's worker consumes a differently-named queue it will ` +
          `receive NO bills. Set TENANT_QUEUE_PREFIX on central to match your queue naming, or add ` +
          `a static ${tenantQueueBindingName(body.tenantId)} producer binding.`,
        )
        queueId = await ensureQueue(c.env, queueName)
      }
      if (queueId) {
        await db.update(schema.tenants)
          .set({ queueId })
          .where(eq(schema.tenants.tenantId, body.tenantId))
      }
    } catch (err) {
      console.error(`[register] failed to provision queue for "${body.tenantId}":`, errorText(err), err)
    }
  }

  // Surface a tenant with NO delivery path at all (no static binding and no
  // dynamic queue id) — its bills would be silently dropped at fan-out time.
  if (!queueBindingPresent && !queueId) {
    console.warn(
      `[register] tenant "${body.tenantId}" has no queue binding ` +
      `(${tenantQueueBindingName(body.tenantId)}) and no dynamic queue id ` +
      `(set CF_QUEUES_TOKEN on central, or add a static binding) — its bills ` +
      `will be dropped until one is configured`,
    )
  }

  return c.json({ ok: true, queueBindingPresent, queueId })
})

// seed-session supports optional pagination via ?offset=N&limit=N (default limit=500).
// For large sessions (e.g. NJ with 10k bills) call repeatedly until done:true is returned.
// Each page inserts bill_tenants and queues the page's bills — safe to re-run (idempotent).
//
// ?skipQueue=true  — only create bill_tenants, skip all queue sends. Use when queues are
//                    rate-limited; follow up with reprocess once queues are clear.
tenantsRoutes.post('/seed-session/:tenantId', async (c) => {
  const tenantId  = c.req.param('tenantId')
  const sessionId = parseInt(c.req.query('sessionId')  ?? '0',     10)
  const offset    = parseInt(c.req.query('offset')     ?? '0',     10)
  const limit     = parseInt(c.req.query('limit')      ?? '500',   10)
  const skipQueue = c.req.query('skipQueue') === 'true'
  if (!sessionId) return c.json({ error: 'sessionId query param required' }, 400)

  const db = drizzle(c.env.DB, { schema })

  // Only the provider that owns the session's state (state_providers) links
  // its bills. Another provider's session there (such as the LegiScan session
  // a cutover moved DC off) would hand the tenant copies of bills it already
  // holds from the owner, which nothing syncs any more.
  const sessRow = await db.select({ yearEnd: schema.sessions.yearEnd, state: schema.sessions.state, provider: schema.sessions.provider })
    .from(schema.sessions).where(eq(schema.sessions.sessionId, sessionId)).get()
  if (!sessRow) return c.json({ error: `session ${sessionId} not found` }, 404)
  const owner = await ownerOfState(db, sessRow.state)
  if (owner !== sessRow.provider) {
    return c.json({
      error: `${sessRow.state} syncs from ${owner}, and session ${sessionId} is ${sessRow.provider}'s. Seed one of ${owner}'s sessions instead.`,
      owner,
    }, 409)
  }

  const tenantRow = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
  if (!tenantRow) return c.json({ error: 'tenant not found' }, 404)
  if (!coversSession(tenantRow.coverageStartYear, sessRow)) {
    return c.json({ error: `session ${sessionId} ends before coverage starts in ${tenantRow.coverageStartYear}` }, 409)
  }

  // Load keyword union for this tenant
  const kwRows = await db.select({ keyword: schema.keywordRegistry.keyword })
    .from(schema.keywordRegistry)
    .where(eq(schema.keywordRegistry.tenantId, tenantId))
    .all()
  const keywords = kwRows.map(r => r.keyword.toLowerCase())

  // Load one page of bills for the session
  const sessionBills = await db.select({
    billId:      schema.bills.billId,
    title:       schema.bills.title,
    description: schema.bills.description,
    billNumber:  schema.bills.billNumber,
  })
    .from(schema.bills)
    .where(eq(schema.bills.sessionId, sessionId))
    .limit(limit)
    .offset(offset)
    .all()

  if (sessionBills.length === 0) {
    return c.json({ ok: true, done: true, offset, processed: 0, keywordMatches: 0, nonKeyword: 0 })
  }

  const keywordMatchIds: number[] = []
  const nonKeywordIds: number[] = []
  for (const b of sessionBills) {
    const haystack = billMatchText(b)
    const matched = keywords.length > 0 ? matchesUnion(haystack, keywords).matched : false
    if (matched) keywordMatchIds.push(b.billId)
    else nonKeywordIds.push(b.billId)
  }
  const keywordMatchIdSet = new Set(keywordMatchIds)

  // Bulk-insert bill_tenants — INSERT OR IGNORE so existing rows ('keyword', 'manual')
  // are never overwritten. D1 does not support WHERE in ON CONFLICT DO UPDATE.
  // One statement for the page, with the ids as one JSON parameter (D1 binds at
  // most 100 parameters), written only while the session's provider still owns
  // its state, as the sync's links are (insertLinkWhileOwner).
  await c.env.DB.prepare(`
    INSERT INTO bill_tenants (bill_id, tenant_id, notified_at, match_type)
    SELECT value, ?1, NULL, NULL FROM json_each(?2)
    WHERE COALESCE((SELECT provider FROM state_providers WHERE state = ?3), ?4) = ?5
    ON CONFLICT DO NOTHING`)
    .bind(tenantId, JSON.stringify(sessionBills.map(b => b.billId)), sessRow.state, DEFAULT_PROVIDER_ID, sessRow.provider)
    .run()
  // The state changed provider during the request: link and send nothing more.
  if (await ownerOfState(db, sessRow.state) !== sessRow.provider) {
    return c.json({ error: `${sessRow.state} changed provider during the seed; nothing was sent`, offset }, 409)
  }

  // Promote null rows to 'keyword' for keyword-matching bills.
  // Does not touch 'manual' rows (WHERE matchType IS NULL ensures that).
  // promote: 2 params per row (tenant_id + bill_id) + 1 for match_type check = ~31 per chunk, fine.
  const PROMOTE_CHUNK = 50
  if (keywordMatchIds.length > 0) {
    for (let i = 0; i < keywordMatchIds.length; i += PROMOTE_CHUNK) {
      const chunk = keywordMatchIds.slice(i, i + PROMOTE_CHUNK)
      await db.update(schema.billTenants)
        .set({ matchType: 'keyword' })
        .where(and(
          eq(schema.billTenants.tenantId, tenantId),
          inArray(schema.billTenants.billId, chunk),
          isNull(schema.billTenants.matchType),
        ))
    }
  }

  // Demote previously-keyword-matched bills (for this tenant) that no longer match.
  // Only touch matchType='keyword' rows — never demote 'manual'. Scoped to bills in
  // the page just processed so a partial seed-session pass doesn't demote bills from
  // other pages we haven't visited yet.
  const pageBillIds = sessionBills.map(b => b.billId)
  const DEMOTE_CHUNK = 50  // inArray(billId, staleIds) + 2 WHERE params = ~52 max, under D1 limit
  for (let i = 0; i < pageBillIds.length; i += DEMOTE_CHUNK) {
    const chunk = pageBillIds.slice(i, i + DEMOTE_CHUNK)
    const staleIds = chunk.filter(id => !keywordMatchIdSet.has(id))
    if (staleIds.length === 0) continue
    await db.update(schema.billTenants)
      .set({ matchType: null })
      .where(and(
        eq(schema.billTenants.tenantId, tenantId),
        inArray(schema.billTenants.billId, staleIds),
        eq(schema.billTenants.matchType, 'keyword'),
      ))
  }

  // Ensure the tenant covers this session's state (once, on the first page).
  // seed-session previously linked bills without touching coverage, so the cron
  // never polled the state and the bills sat static. mergeCoverage is additive,
  // and /register also merges, so this isn't reverted by the tenant's next register.
  if (offset === 0) {
    const covRow = await db.select({ stateCoverage: schema.tenants.stateCoverage })
      .from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
    if (covRow) {
      const merged = JSON.stringify(mergeCoverage(storedCoverage(covRow.stateCoverage), [sessRow.state]))
      if (merged !== covRow.stateCoverage) {
        await db.update(schema.tenants).set({ stateCoverage: merged })
          .where(eq(schema.tenants.tenantId, tenantId))
      }
    }
  }

  const done = sessionBills.length < limit
  const nextOffset = done ? null : offset + sessionBills.length

  if (skipQueue) {
    return c.json({
      ok: true, done, offset, nextOffset,
      processed: sessionBills.length,
      keywordMatches: keywordMatchIds.length,
      nonKeyword: nonKeywordIds.length,
      queued: false,
    })
  }

  // Keyword-matching bills → ingestor with skipFetch (downloads text to R2, then notifies tenant). A moved bill
  // whose first ingest hasn't run takes that ingest instead, which fetches it from its new provider (a snapshot
  // provider's, so no metered call) and notifies the same way.
  // Sequential sends to avoid queue rate limits. A seed's matches are bulk, so
  // they stay out of the instance's feed and digest (MatchProvenance).
  const seedGroups = await groupByIngestQueue(keywordMatchIds, c.env, db)
  try {
    for (const { queue, billIds } of seedGroups) {
      for (let i = 0; i < billIds.length; i += 100) {
        await queue.sendBatch(
          billIds.slice(i, i + 100).map(billId => ({
            body: { billId, skipFetch: true, forceMetadata: true, matchProvenance: { [tenantId]: 'bulk' } } satisfies BillMessage,
          }))
        )
      }
    }
  } catch (err: any) {
    console.error('Error queuing to ingestor:', errorText(err), err)
    return c.json({ ok: false, error: String(err), offset, nextOffset, processed: sessionBills.length }, 429)
  }

  // Non-keyword bills → directly to tenant queue (metadata only, AI skipped by tenant).
  // Binding-first, HTTP fallback by queue_id for tenants onboarded without a binding.
  const nonKeywordBodies = nonKeywordIds.map(billId => ({
    tenantId, billId: toHandle(billId), forceMetadata: true,
  }))
  try {
    const outcome = await deliverBatchToTenant(c.env, tenantId, tenantRow.queueId, nonKeywordBodies)
    if (outcome === 'dropped' && nonKeywordBodies.length > 0) {
      console.error(`[seed-session] no delivery path for tenant ${tenantId} — ${nonKeywordBodies.length} stub bills dropped`)
    }
  } catch (err: any) {
    console.error('Error queuing to tenant queue:', errorText(err), err)
    return c.json({ ok: false, error: String(err), offset, nextOffset, processed: sessionBills.length }, 429)
  }

  return c.json({
    ok: true, done, offset, nextOffset,
    processed:      sessionBills.length,
    keywordMatches: keywordMatchIds.length,
    nonKeyword:     nonKeywordIds.length,
  })
})

// Re-download HTML/PDF texts to R2 for bills that lost their r2_key.
// Uses skipFetch=true (zero LegiScan API calls, except that a moved bill awaiting its first ingest from its new
// provider runs that ingest instead, which reads the provider's stored record). forceMetadata=false so
// DEMO_MODE tenants drop the notification and don't re-run AI.
// Only downloads text for keyword-matching bills — consistent with normal ingest.
//
// "Keyword-matching" means the STORED bill_tenants.match_type, not a fresh
// keyword match. This used to re-derive the match from `title + bill_number`,
// which silently disagreed with how the classification was made: seed-session
// matches on `title + description + bill_number`. Any bill that qualified on its
// description alone was therefore marked match_type='keyword' but was invisible
// to this endpoint, so its text could never be re-downloaded — the endpoint just
// reported `total: 0` and looked like it had nothing to do. (Indiana: 16 of 40
// keyword bills, with titles like "Gaming matters." carrying the subject only in
// the description.) match_type is the canonical classification; re-deriving it
// anywhere is how the two drift apart. The tenant processor learned the same
// lesson — see the match_type gate in api/src/queue/processor.ts.
tenantsRoutes.post('/redownload-texts/:tenantId', async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })

  const matching = await db.selectDistinct({
    billId: schema.billTexts.billId,
  })
    .from(schema.billTexts)
    .innerJoin(schema.billTenants, eq(schema.billTexts.billId, schema.billTenants.billId))
    .where(and(
      eq(schema.billTenants.tenantId, tenantId),
      eq(schema.billTenants.matchType, 'keyword'),
      isNull(schema.billTexts.r2Key),
    ))
    .all()

  let queued = 0
  for (const { queue, billIds } of await groupByIngestQueue(matching.map(r => r.billId), c.env, db)) {
    for (let i = 0; i < billIds.length; i += 100) {
      if (i > 0) await new Promise(r => setTimeout(r, 500))
      try {
        await queue.sendBatch(
          billIds.slice(i, i + 100).map(billId => ({
            body: { billId, skipFetch: true, forceMetadata: false },
          }))
        )
        queued += Math.min(100, billIds.length - i)
      } catch (err) {
        console.error(`[redownload-texts] sendBatch failed after ${queued} bills:`, errorText(err), err)
        return c.json({ ok: false, queued, total: matching.length, error: String(err) }, 500)
      }
    }
  }

  return c.json({ ok: true, queued, total: matching.length })
})

// POST /tenants/promote-bill/:tenantId/:billId — promote a stub bill to full tracking
// Sets bill_tenants.match_type='manual' (insert-or-update) and queues the ingestor
// with forceAI:true so the tenant re-runs the full AI pipeline on next process.
tenantsRoutes.post('/promote-bill/:tenantId/:billId', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const tenantId = c.req.param('tenantId')
  const billIdStr = c.req.param('billId')
  const billId = parseInt(billIdStr, 10)
  if (!Number.isInteger(billId) || billId <= 0) {
    return c.json({ error: 'invalid billId' }, 400)
  }

  const body = await c.req.json<{ interactive?: boolean }>().catch(() => ({} as { interactive?: boolean }))
  const interactive = body.interactive === true

  await db.insert(schema.billTenants)
    .values({ billId, tenantId, matchType: 'manual' })
    .onConflictDoUpdate({
      target: [schema.billTenants.billId, schema.billTenants.tenantId],
      set: { matchType: 'manual' },
    })

  const queue = await ingestQueueForBill(billId, c.env, db)
  await queue.send({ billId, forceAI: true, requester: tenantId, ...(interactive ? { interactive } : {}) })

  return c.json({ ok: true, tenantId, billId, matchType: 'manual' })
})

// POST /tenants/promote-bills/:tenantId — bulk-promote stub bills to full tracking.
// Body: { billIds: number[] }. Upserts bill_tenants.match_type='manual' for each and
// queues the ingestor with forceAI:true. Zero LegiScan API calls here, but the
// ingestor makes one getBill() per bill against the shared monthly quota — so
// the per-request count is capped at REPROCESS_LIMIT. (H4 quota guard: the
// deny-by-default TenantApi forwarder still lets a tenant reach this allowlisted
// route, so the cap, not the forwarder, is what bounds quota burn here.)
tenantsRoutes.post('/promote-bills/:tenantId', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const tenantId = c.req.param('tenantId')
  const body = await c.req.json<{ billIds?: unknown }>().catch(() => ({} as { billIds?: unknown }))
  if (body.billIds !== undefined && !Array.isArray(body.billIds)) return c.json({ error: 'billIds must be a list' }, 400)
  const requested = (body.billIds ?? []).filter((n: unknown): n is number => Number.isInteger(n) && (n as number) > 0)
  if (requested.length > REPROCESS_LIMIT) {
    return c.json({ error: `too many billIds (max ${REPROCESS_LIMIT})` }, 400)
  }
  const billIds = [...new Set(requested)]
  if (billIds.length === 0) return c.json({ ok: true, tenantId, promoted: 0 })

  // D1 binds at most 100 parameters per statement and each row binds 3, so one statement
  // fails above 33 rows. Chunk the upsert and run the chunks in one atomic batch.
  const upserts = []
  for (let i = 0; i < billIds.length; i += PROMOTE_UPSERT_CHUNK) {
    upserts.push(
      db.insert(schema.billTenants)
        .values(billIds.slice(i, i + PROMOTE_UPSERT_CHUNK).map(billId => ({ billId, tenantId, matchType: 'manual' as const })))
        .onConflictDoUpdate({
          target: [schema.billTenants.billId, schema.billTenants.tenantId],
          set: { matchType: 'manual' },
        }),
    )
  }
  await db.batch(upserts as [typeof upserts[number], ...typeof upserts])

  for (const group of await groupByIngestQueue(billIds, c.env, db)) {
    for (let i = 0; i < group.billIds.length; i += 100) {
      await group.queue.sendBatch(
        group.billIds.slice(i, i + 100).map(billId => ({ body: { billId, forceAI: true, requester: tenantId } satisfies BillMessage }))
      )
    }
  }

  return c.json({ ok: true, tenantId, promoted: billIds.length })
})

// POST /tenants/fetch-bills/:tenantId — fetch bills from their provider and send them on to
// the tenant, with no change to what the tenant has matched. Body: { billIds: number[] }.
// For a bill the tenant wants the text of without tracking it, such as a companion that
// didn't match its keywords (promote-bills would track it). Queues the ingestor with no
// forceAI, so every tenant linked to a bill gets the usual notification and none is told
// to run AI. Only bills the tenant is linked to are queued.
//
// Bounded, since a tenant asks on every delivery of a tracked bill and the fetch's own
// notification can make another tenant ask for the first bill back:
// - A bill fetched within FETCH_COOLDOWN_HOURS is skipped, since that fetch already notified
//   every tenant linked to it. texts_fetched_at is the ingest's, stamped once a fetch succeeds.
// - A bill asked for within REQUEST_COOLDOWN_HOURS is skipped too. Queuing stamps
//   texts_requested_at (after the send), a lock on asking again and nothing more: stamping
//   texts_fetched_at here would read a fetch that failed, or hasn't run yet, as "central looked and
//   found no texts" for a day. So a fetch that never completes is asked for again after an hour, and
//   two tenants asking for each other's bills end after one round, because the first fetch's ingest
//   stamps texts_fetched_at.
// - A bill whose texts central already holds is queued with skipFetch, which needs no
//   provider call, unless the bill's change hash has moved past its last fetch, when the
//   provider may have a newer text. Then it is fetched, a LegiScan bill within the budget
//   untracked bills' fetches share and once per change (lib/stubRefresh.ts), and sent on with
//   the texts central holds when it can't be. A bill with no texts costs a getBill against the
//   shared monthly quota.
// The count is capped at REPROCESS_LIMIT, as promote-bills is.
//
// Each ask is stamped on the asking instance's link, so the sync keeps fetching the bill's new
// texts while the ask is recent (lib/fetchRequests.ts).
const FETCH_COOLDOWN_HOURS = 24
const REQUEST_COOLDOWN_HOURS = 1

async function fetchEligibility(db: Db, tenantId: string) {
  const row = await db.select({ start: schema.tenants.coverageStartYear }).from(schema.tenants)
    .where(eq(schema.tenants.tenantId, tenantId)).get()
  return deliverableLink(row?.start ?? null)
}

tenantsRoutes.post('/fetch-bills/:tenantId', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const tenantId = c.req.param('tenantId')
  const body = await c.req.json<{ billIds?: unknown }>().catch(() => ({} as { billIds?: unknown }))
  if (body.billIds !== undefined && !Array.isArray(body.billIds)) return c.json({ error: 'billIds must be a list' }, 400)
  const requested = [...new Set((body.billIds ?? []).filter((n: unknown): n is number => Number.isInteger(n) && (n as number) > 0))]
  if (requested.length > REPROCESS_LIMIT) {
    return c.json({ error: `too many billIds (max ${REPROCESS_LIMIT})` }, 400)
  }

  const eligible = await fetchEligibility(db, tenantId)
  const hoursAgo = (h: number) => dbTimeAgo(h * 3600_000)
  const fetchedCutoff = hoursAgo(FETCH_COOLDOWN_HOURS)
  const requestedCutoff = hoursAgo(REQUEST_COOLDOWN_HOURS)
  const now = nowDb()
  const due: number[] = []
  const held = new Set<number>()
  /** Bills whose change hash has moved past their last fetch: LegiScan's, whose fetches are metered, and the rest. */
  const behindMetered = new Set<number>()
  const behindUnmetered = new Set<number>()
  for (let i = 0; i < requested.length; i += 90) {
    const part = requested.slice(i, i + 90)
    const rows = await db.select({
      billId: schema.billTenants.billId, fetchedAt: schema.bills.textsFetchedAt, requestedAt: schema.bills.textsRequestedAt,
      provider: schema.bills.provider, changeHash: schema.bills.changeHash, detailHash: schema.bills.detailHash,
    })
      .from(schema.billTenants)
      .leftJoin(schema.bills, eq(schema.bills.billId, schema.billTenants.billId))
      .where(and(eq(schema.billTenants.tenantId, tenantId), eligible, inArray(schema.billTenants.billId, part)))
      .all()
    if (rows.length > 0) {
      await db.update(schema.billTenants).set({ fetchRequestedAt: now })
        .where(and(eq(schema.billTenants.tenantId, tenantId), inArray(schema.billTenants.billId, rows.map(r => r.billId))))
    }
    for (const r of rows) {
      if (r.changeHash !== null && r.detailHash !== r.changeHash) {
        (r.provider === DEFAULT_PROVIDER_ID ? behindMetered : behindUnmetered).add(r.billId)
      }
    }
    due.push(...rows.filter(r => (!r.fetchedAt || r.fetchedAt <= fetchedCutoff) && (!r.requestedAt || r.requestedAt <= requestedCutoff)).map(r => r.billId))
    const withTexts = await db.selectDistinct({ billId: schema.billTexts.billId }).from(schema.billTexts)
      .where(inArray(schema.billTexts.billId, part)).all()
    for (const r of withTexts) held.add(r.billId)
  }
  due.sort((a, b) => a - b)

  // A held LegiScan bill that is behind is fetched within the untracked-bill budget. Each claim is stamped as it's queued.
  const refreshed = await refreshRequestedBills(db, c.env.INGESTOR_QUEUE, due.filter(billId => held.has(billId) && behindMetered.has(billId)))
  const refreshedIds = [...refreshed]
  for (let i = 0; i < refreshedIds.length; i += 90) {
    await db.update(schema.bills).set({ textsRequestedAt: now }).where(inArray(schema.bills.billId, refreshedIds.slice(i, i + 90)))
  }
  const skipFetch = (billId: number) => held.has(billId) && !behindUnmetered.has(billId)

  // Each batch is stamped only once its send succeeds, so a queue outage blocks no bill from the next ask.
  for (const { queue, billIds } of await groupByIngestQueue(due.filter(billId => !refreshed.has(billId)), c.env, db)) {
    for (let i = 0; i < billIds.length; i += 90) {
      const batch = billIds.slice(i, i + 90)
      await queue.sendBatch(batch.map(billId => ({ body: skipFetch(billId) ? { billId, skipFetch: true } : { billId } })))
      await db.update(schema.bills).set({ textsRequestedAt: now }).where(inArray(schema.bills.billId, batch))
    }
  }

  return c.json({ ok: true, tenantId, queued: due.length })
})

// POST /tenants/renew-fetch-requests/:tenantId — keep the tenant's fetch-bills requests alive.
// Body: { billIds: number[] }. An instance calls it, at most weekly per bill, for a pulled
// companion that leads a group it tracks a bill in (api/src/lib/companionAnalysis.ts), so the
// sync keeps ingesting the bill's new texts while it leads (lib/fetchRequests.ts). It stamps
// fetch_requested_at on the tenant's existing links to the listed bills, and queues nothing for
// a bill whose detail is current, so a renewal costs no provider call and no delivery. A LegiScan
// bill whose change hash moved while no request was live (one pulled before #801, or whose
// request lapsed) is fetched once, within the budget untracked bills' fetches share.
tenantsRoutes.post('/renew-fetch-requests/:tenantId', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const tenantId = c.req.param('tenantId')
  const body = await c.req.json<{ billIds?: unknown }>().catch(() => ({} as { billIds?: unknown }))
  if (body.billIds !== undefined && !Array.isArray(body.billIds)) return c.json({ error: 'billIds must be a list' }, 400)
  const requested = [...new Set((body.billIds ?? []).filter((n: unknown): n is number => Number.isInteger(n) && (n as number) > 0))]
  if (requested.length > REPROCESS_LIMIT) {
    return c.json({ error: `too many billIds (max ${REPROCESS_LIMIT})` }, 400)
  }

  const now = nowDb()
  const eligible = await fetchEligibility(db, tenantId)
  const linked: number[] = []
  for (let i = 0; i < requested.length; i += 90) {
    const part = requested.slice(i, i + 90)
    const rows = await db.update(schema.billTenants).set({ fetchRequestedAt: now })
      .where(and(eq(schema.billTenants.tenantId, tenantId), eligible, inArray(schema.billTenants.billId, part)))
      .returning({ billId: schema.billTenants.billId })
    linked.push(...rows.map(r => r.billId))
  }
  const refreshed = await refreshRequestedBills(db, c.env.INGESTOR_QUEUE, linked)
  return c.json({ ok: true, tenantId, renewed: linked.length, fetched: refreshed.size })
})

tenantsRoutes.get('/:tenantId/upcoming-hearings', guardCallerTenantParam(), async (c) => {
  const tenantId = c.req.param('tenantId')
  const daysRaw = Number(c.req.query('days') ?? '30')
  const days = Math.max(1, Math.min(365, Number.isFinite(daysRaw) ? daysRaw : 30))

  // Optional scope: restrict to specific LegiScan bill_ids (the tenant's
  // prioritized bills). This is the query's cost control — without it a
  // monitor-all tenant makes central read hearings for *every* linked bill
  // (the July 2026 central-bills-ls rows-read incident). The bill_tenants
  // join below still enforces tenant ownership, so ids the tenant doesn't
  // actually own can't leak another tenant's hearings.
  const MAX_BILL_IDS = 1000
  const scopeRaw = c.req.query('billIds')
  const billIds = (scopeRaw ?? '')
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => Number.isInteger(n) && n > 0)
    .slice(0, MAX_BILL_IDS)
  // An explicit `billIds` param that resolves to nothing means "no prioritized
  // bills" → return nothing, rather than silently widening to all linked bills.
  if (scopeRaw !== undefined && billIds.length === 0) return c.json([])
  const scopeClause = billIds.length > 0
    ? ' AND bc.bill_id IN (SELECT value FROM json_each(?))'  // one bound JSON array: D1 binds at most 100 parameters
    : ''

  const today = new Date().toISOString().slice(0, 10)
  const end = new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10)

  const rows = await c.env.DB.prepare(`
    SELECT
      bc.event_hash AS eventHash,
      bc.type AS type,
      bc.type_id AS typeId,
      bc.date AS date,
      bc.time AS time,
      bc.location AS location,
      bc.description AS description,
      bc.bill_id AS billId,
      b.bill_number AS billNumber,
      b.title AS billTitle,
      b.state AS state,
      b.provider AS provider,
      s.session_name AS sessionName
    FROM bill_calendar bc
    INNER JOIN bill_tenants bt ON bt.bill_id = bc.bill_id AND bt.tenant_id = ?
    INNER JOIN bills b ON b.bill_id = bc.bill_id
    LEFT JOIN sessions s ON s.session_id = b.session_id
    WHERE bc.date >= ? AND bc.date <= ? AND bc.cancelled_at IS NULL${scopeClause}
    ORDER BY bc.date ASC, COALESCE(bc.time, '99:99:99') ASC
  `).bind(tenantId, today, end, ...(billIds.length > 0 ? [JSON.stringify(billIds)] : [])).all<{ typeId: number | null; provider: string } & Record<string, unknown>>()

  // Each entry's kind, from the vocabulary of the provider that wrote its bill.
  return c.json((rows.results ?? []).map(({ typeId, provider, ...row }) => ({
    ...row,
    kind: calendarKind(findProvider(provider) ?? getProvider(DEFAULT_PROVIDER_ID), typeId),
  })))
})

// The legislature's own calendar for each state the tenant covers whose
// provider publishes one (lib/bodyEvents.ts), dated from `from` to `to`, with
// each event's calendar UID, agenda bills, and the bill calendar entries it
// covers. Also the capabilities of the states the tenant covers (a state left
// out has none), so the instance can gate features on them, and the
// attribution of the providers those states come from (lib/attribution.ts),
// so its footer credits them, and where central's admin dashboard lives
// (ADMIN_APP_URL, already set for the dashboard's sign-in emails), so a
// superadmin's Profile page can link there. Each state's events come from the
// provider that owns it. Cancelled events come too, marked, so the instance
// cancels its copy.
tenantsRoutes.get('/:tenantId/body-events', guardCallerTenantParam(), async (c) => {
  const tenantId = c.req.param('tenantId')
  const from = c.req.query('from') ?? ''
  const to = c.req.query('to') ?? ''
  const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  if (!isDate(from) || !isDate(to) || from > to) return c.json({ error: 'from and to (YYYY-MM-DD, from <= to) are required' }, 400)
  // Real days, at most a year apart, which bounds the read.
  const span = Date.parse(to) - Date.parse(from)
  if (Number.isNaN(span)) return c.json({ error: 'from and to must be real dates' }, 400)
  if (span > 366 * 86400_000) return c.json({ error: 'at most a year from from to to' }, 400)

  const db = drizzle(c.env.DB, { schema })
  const { owners, capabilities, coverage } = await tenantCapabilities(db, tenantId)
  // Agenda bills and covered entries in the form the instance reads (#305).
  const neutral = readsNeutralHandles(c.req.header(HANDLE_FORM_HEADER))

  const events: BodyEventDetail[] = []
  for (const [state, caps] of Object.entries(capabilities)) {
    if (!caps.bodyEvents) continue
    const provider = findProvider(owners.get(state))
    if (provider) events.push(...await bodyEventDetails(db, provider, state, from, to, id => toTenantHandle(id, neutral)))
  }
  // null, not a missing key, when central has no usable dashboard address: the instance forgets the
  // address on null, and keeps what it has on a missing key (an older central).
  const dashboardUrl = httpUrl(c.env.ADMIN_APP_URL)?.replace(/\/+$/, '') ?? null
  return c.json({ capabilities, attribution: coverageAttribution(owners, coverage), dashboardUrl, events })
})

// What the instance's event rules can choose from (#298), for each state it
// covers whose provider publishes the legislature's own calendar: the
// committees in `committees` and the kinds of the state's body events, each
// from the provider that owns the state. A state left out has no body events.
tenantsRoutes.get('/:tenantId/body-event-options', guardCallerTenantParam(), async (c) => {
  const db = drizzle(c.env.DB, { schema })
  const { owners, capabilities } = await tenantCapabilities(db, c.req.param('tenantId'))
  const states: Record<string, BodyEventOptions> = {}
  for (const [state, caps] of Object.entries(capabilities)) {
    const provider = caps.bodyEvents ? findProvider(owners.get(state)) : undefined
    if (provider) states[state] = await bodyEventOptions(db, provider, state)
  }
  return c.json({ states })
})

/** The states a tenant covers that have capabilities, each state's owner, and the coverage list itself. */
async function tenantCapabilities(db: Db, tenantId: string) {
  const tenant = await db.select({ stateCoverage: schema.tenants.stateCoverage }).from(schema.tenants)
    .where(eq(schema.tenants.tenantId, tenantId)).get()
  const coverage = tenant ? storedCoverage(tenant.stateCoverage) : []
  const owners = new Map((await listStateOwnership(db)).map(r => [r.state, r.provider]))
  return { owners, coverage, capabilities: coverageCapabilities(owners, coverage) }
}

tenantsRoutes.post('/reprocess/:tenantId', guardCallerTenantParam(), async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })

  // Binding-first, HTTP-publish fallback by queue_id — same hybrid path the cron and
  // seed-session use, so dynamically-onboarded tenants (no static TENANT_QUEUE_<ID>
  // binding, e.g. nj) reprocess instead of silently 400ing.
  const hasBinding = !!getTenantQueue(c.env, tenantId)
  const tenantRow = await db.select({ queueId: schema.tenants.queueId, start: schema.tenants.coverageStartYear })
    .from(schema.tenants)
    .where(eq(schema.tenants.tenantId, tenantId))
    .get()
  const queueId = tenantRow?.queueId ?? null
  if (!hasBinding && !(queueId && queuesRestEnabled(c.env))) {
    return c.json({ error: `no delivery path for tenant ${tenantId} (no queue binding or queue_id)` }, 400)
  }

  // Optional targeted filter: only these LegiScan bill_ids, each delivered WITH a
  // calendar block built from stored bill_calendar (the priority-bill backfill path).
  const body = await c.req.json().catch(() => ({})) as { billIds?: number[]; offset?: number; limit?: number; operatorAi?: boolean }
  // operatorAi lifts a demo tenant's no-AI gate for one analysis. A demo's visitors share an
  // admin session that reaches central only through its binding, which always carries
  // x-caller-tenant, so only a direct operator call (the admin secret, no header) may set it.
  // Only a targeted reprocess takes it, so one call can't run AI on a whole tenant.
  const targeted = Array.isArray(body.billIds)
  const operatorAi = body.operatorAi === true && targeted && !c.req.header(CALLER_TENANT_HEADER)
  const offset = typeof body.offset === 'number' && body.offset >= 0 ? Math.floor(body.offset) : 0
  const pageLimit = typeof body.limit === 'number' && body.limit > 0
    ? Math.min(Math.floor(body.limit), REPROCESS_LIMIT)
    : REPROCESS_LIMIT

  const eligible = deliverableLink(tenantRow?.start ?? null)
  let rows: { billId: number }[]
  if (targeted) {
    // Only bills actually linked to this tenant — ignore unknown/cross-tenant ids.
    const requested = body.billIds!
    rows = []
    // D1 binds at most 100 parameters per statement and the tenant id takes one, so 90 ids a chunk.
    for (let i = 0; i < requested.length; i += 90) {
      const owned = await db.select({ billId: schema.billTenants.billId })
        .from(schema.billTenants)
        .where(and(eq(schema.billTenants.tenantId, tenantId), eligible, inArray(schema.billTenants.billId, requested.slice(i, i + 90))))
        .all()
      rows.push(...owned)
    }
  } else {
    rows = await db.select({ billId: schema.billTenants.billId })
      .from(schema.billTenants)
      .where(and(eq(schema.billTenants.tenantId, tenantId), eligible))
      .orderBy(schema.billTenants.billId)
      .limit(pageLimit)
      .offset(offset)
      .all()
  }

  for (let i = 0; i < rows.length; i += 100) {
    if (i > 0) await new Promise(r => setTimeout(r, 100))
    const chunk = rows.slice(i, i + 100)

    // Calendar blocks are attached ONLY on the targeted path; untargeted reprocess
    // stays lean metadata-only to avoid bloating 10k+ messages.
    const calByBillId = new Map<number, { provider: string; rows: CalendarRow[] }>()
    if (targeted) {
      // The entries that aren't cancelled, each under the identity instances know it by.
      const calRows = await db.select({ row: schema.billCalendar, provider: schema.bills.provider })
        .from(schema.billCalendar)
        .innerJoin(schema.bills, eq(schema.bills.billId, schema.billCalendar.billId))
        .where(and(inArray(schema.billCalendar.billId, chunk.map(r => r.billId)), isNull(schema.billCalendar.cancelledAt)))
        .all()
      for (const { row, provider } of calRows) {
        const entry = calByBillId.get(row.billId) ?? { provider, rows: [] }
        entry.rows.push(row)
        calByBillId.set(row.billId, entry)
      }
    }

    const bodies = await Promise.all(chunk.map(async r => {
      const msg: Record<string, unknown> = { tenantId, billId: toHandle(r.billId), forceMetadata: true, ...(operatorAi ? { operatorAi: true, forceAI: true } : {}) }
      const cal = calByBillId.get(r.billId)
      if (targeted && cal) {
        const provider = findProvider(cal.provider) ?? getProvider(DEFAULT_PROVIDER_ID)
        msg.calendar = { events: calendarBlockEvents(provider, cal.rows, await calendarCoverage(db, provider, r.billId, cal.rows)), changes: [] }
      }
      return msg
    }))
    const outcome = await deliverBatchToTenant(c.env, tenantId, queueId, bodies)
    // Invariant backstop: the upfront guard already rejects the no-delivery-path case,
    // so this can't normally fire — it only trips if that guard ever drifts from
    // deliverBatchToTenant's own binding/queueId logic.
    if (outcome === 'dropped') {
      return c.json({ error: `no delivery path for tenant ${tenantId}` }, 400)
    }
  }

  const hasMore = !targeted && rows.length === pageLimit
  return c.json({ ok: true, queued: rows.length, targeted, hasMore, nextOffset: offset + rows.length })
})

// Operator fan-out routes — authenticate via the `use('*')` secret middleware above.
// Each route resolves the per-tenant service binding and delegates via RPC.

// Operator fan-out: resolve the tenant binding, run an RPC method, and turn a
// tenant-side throw into a clean 502 (instead of a bare 500) so operators get a
// readable message (e.g. "demo mode not enabled", "Queue not configured").
async function tenantRpcCall<T>(
  c: Context<{ Bindings: Env }>,
  fn: (rpc: import('../lib/tenantRpc').TenantRpc) => Promise<T>,
): Promise<Response> {
  const tenantId = c.req.param('tenantId')
  if (!tenantId) return c.json({ error: 'tenant id required' }, 400)
  const rpc = resolveTenantRpc(c.env, tenantId)
  if (!rpc) return c.json({ error: 'tenant not bound' }, 501)
  try {
    return c.json((await fn(rpc)) as Record<string, unknown>)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'tenant call failed' }, 502)
  }
}

tenantsRoutes.post('/:tenantId/force-register', (c) =>
  tenantRpcCall(c, async (rpc) => ({ ok: await rpc.forceRegister() })))

tenantsRoutes.post('/:tenantId/demo-reset', (c) =>
  tenantRpcCall(c, (rpc) => rpc.demoReset()))

tenantsRoutes.post('/:tenantId/run-digest', (c) =>
  tenantRpcCall(c, (rpc) => rpc.runDigestNow()))

tenantsRoutes.post('/:tenantId/refresh-metadata', (c) =>
  tenantRpcCall(c, (rpc) => rpc.refreshMetadata()))

tenantsRoutes.post('/:tenantId/send-sample-email', async (c) => {
  const rpc = resolveTenantRpc(c.env, c.req.param('tenantId'))
  if (!rpc) return c.json({ error: 'tenant not bound' }, 501)
  const body = await c.req.json<{ to?: string; type?: string }>().catch(() => ({} as { to?: string; type?: string }))
  if (!body.to || !body.type) return c.json({ error: 'to and type required' }, 400)
  try {
    const r = await rpc.sendSampleEmail(body.to, body.type)
    return c.json(r, r.ok ? 200 : 502)
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'tenant call failed' }, 502)
  }
})

// ── Post-provisioning verification (scripts/verify-instance.sh) ─────────────────
// Operator-only reads and probes that answer "does this instance work end to
// end?". None calls LegiScan, changes which bills a tenant tracks, or feeds the
// ingestor: every bill they use is one central already stores, and the sample
// email route above covers the email check.

type TenantRow = typeof schema.tenants.$inferSelect

const parseCoverage = (row: TenantRow): string[] => storedCoverage(row.stateCoverage)

/**
 * One stored bill to send or analyze: the newest bill with downloaded text in
 * the tenant's states, else the newest in them, else the newest at all. Null
 * only when central stores no bills.
 *
 * Read cost matters here (central's D1 rows-read budget). Joining bill_texts to
 * bills across every state at once reads every in-state bill and text, then
 * sorts. So the text search is one query per state, each walking that state's
 * bills newest-first and stopping at the first one with a stored text.
 */
async function pickVerificationBill(db: Db, coverage: string[]): Promise<number | null> {
  const anyState = coverage.length === 0 || coverage.includes('*')
  if (anyState) {
    const withText = await db.select({ billId: schema.billTexts.billId }).from(schema.billTexts)
      .where(isNotNull(schema.billTexts.r2Key)).orderBy(desc(schema.billTexts.docId)).limit(1).get()
    if (withText) return withText.billId
  } else {
    let newest: number | null = null
    for (const state of coverage) {
      const hit = await db.select({ billId: schema.bills.billId }).from(schema.bills)
        .where(and(
          eq(schema.bills.state, state),
          exists(db.select({ one: sql`1` }).from(schema.billTexts)
            .where(and(eq(schema.billTexts.billId, schema.bills.billId), isNotNull(schema.billTexts.r2Key)))),
        ))
        .orderBy(desc(schema.bills.billId)).limit(1).get()
      if (hit && (newest === null || hit.billId > newest)) newest = hit.billId
    }
    if (newest !== null) return newest
    const inStates = await db.select({ billId: schema.bills.billId }).from(schema.bills)
      .where(inArray(schema.bills.state, coverage)).orderBy(desc(schema.bills.billId)).limit(1).get()
    if (inStates) return inStates.billId
  }
  const any = await db.select({ billId: schema.bills.billId }).from(schema.bills)
    .orderBy(desc(schema.bills.billId)).limit(1).get()
  return any?.billId ?? null
}

// What central holds about one instance: whether it is registered, which states
// and how many keywords it has, whether central is bound to it (CentralApi), and
// whether central has any way to deliver its bills.
tenantsRoutes.get('/:tenantId/registration', async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })
  const row = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
  if (!row) return c.json({ error: 'tenant not registered' }, 404)
  const kw = await db.select({ n: count() }).from(schema.keywordRegistry)
    .where(eq(schema.keywordRegistry.tenantId, tenantId)).get()
  const deliveryPath = getTenantQueue(c.env, tenantId) ? 'binding'
    : row.queueId && queuesRestEnabled(c.env) ? 'queue'
    : 'none'
  return c.json({
    tenantId: row.tenantId,
    name: row.name,
    active: row.active,
    apiUrl: row.apiUrl,
    stateCoverage: parseCoverage(row),
    keywordCount: kw?.n ?? 0,
    lastSeenAt: row.lastSeenAt,
    bound: resolveTenantRpc(c.env, tenantId) !== null,
    deliveryPath,
  })
})

// Send the instance one probe naming a stored bill, down its real delivery path.
// The instance's consumer records the nonce and stops (api lib/deliveryProbe.ts):
// no bill_tenants row here, no ingestor message, no bill row there.
tenantsRoutes.post('/:tenantId/verify-delivery', async (c) => {
  const tenantId = c.req.param('tenantId')
  const body = await c.req.json<{ nonce?: unknown }>().catch(() => ({} as { nonce?: unknown }))
  const nonce = typeof body.nonce === 'string' ? body.nonce : ''
  if (nonce.length === 0 || nonce.length > 64) return c.json({ error: 'nonce (1-64 characters) required' }, 400)

  const db = drizzle(c.env.DB, { schema })
  const row = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
  if (!row) return c.json({ error: 'tenant not registered' }, 404)
  const rpc = resolveTenantRpc(c.env, tenantId)
  if (!rpc) return c.json({ error: 'tenant not bound' }, 501)
  // An instance from before the probe existed would treat it as an ordinary bill
  // notification: track the bill, spend a model call, and post a feed event its
  // members can see. Only an instance with deliveryProbe knows to record and
  // stop, and the poll needs the binding anyway, so ask before sending anything.
  try {
    await rpc.deliveryProbe()
  } catch (err) {
    return c.json({
      error: `the instance predates the delivery check (${err instanceof Error ? err.message : 'deliveryProbe failed'}); redeploy it first`,
      predates: true,
    }, 409)
  }
  const billId = await pickVerificationBill(db, parseCoverage(row))
  if (billId === null) return c.json({ error: 'central has no stored bill to send' }, 404)

  // The form the instance reads (#305), which deliverToTenant sends it in too.
  const handle = toTenantHandle(billId, await sendsNeutralHandles(c.env, tenantId))
  const via = await deliverToTenant(c.env, tenantId, row.queueId ?? null, { tenantId, billId: handle, probe: nonce })
  if (via === 'dropped') {
    return c.json({ error: `no delivery path for tenant ${tenantId} (no queue binding or queue_id)` }, 409)
  }
  return c.json({ ok: true, nonce, billId: handle, via })
})

// What the instance recorded for the latest probe (see verify-delivery).
tenantsRoutes.get('/:tenantId/delivery-probe', (c) =>
  tenantRpcCall(c, (rpc) => rpc.deliveryProbe()))

// Have the instance analyze one stored bill and report what came back. Costs
// one model call; the instance writes nothing (api lib/verifyAi.ts).
tenantsRoutes.post('/:tenantId/verify-ai', async (c) => {
  const tenantId = c.req.param('tenantId')
  const db = drizzle(c.env.DB, { schema })
  const row = await db.select().from(schema.tenants).where(eq(schema.tenants.tenantId, tenantId)).get()
  if (!row) return c.json({ error: 'tenant not registered' }, 404)
  const rpc = resolveTenantRpc(c.env, tenantId)
  if (!rpc) return c.json({ error: 'tenant not bound' }, 501)
  const billId = await pickVerificationBill(db, parseCoverage(row))
  if (billId === null) return c.json({ error: 'central has no stored bill to analyze' }, 404)
  try {
    return c.json(await rpc.verifyAi(toTenantHandle(billId, await sendsNeutralHandles(c.env, tenantId))))
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : 'tenant call failed' }, 502)
  }
})
