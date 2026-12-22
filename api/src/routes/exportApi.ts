import { Hono } from 'hono'
import { getDb } from '../db/client'
import {
  users, bills, billTexts,
  officialPositions, notes,
  feedEvents, publicReports, associationConfig,
  customFieldDefinitions, billCustomFieldValues,
  calendarEvents, calendarEventBills,
  roles, userRoles, savedViews, billGroupOverrides, companionSuggestionDismissals, teamEvents,
} from '../db/schema'
import { gt, eq, and, inArray, notInArray, sql, type SQL } from 'drizzle-orm'
import { centralFetch } from '../lib/centralFetch'
import { HANDLE_PREFIXES, legacyHandle, parseHandle } from '../../../shared/billHandle'
import { EXPORT_TABLES, type ExportTable } from '../../../shared/exportTables'
import { loadSuppressedSubjectStates, isSubjectsSuppressedForState } from '../lib/billSubjects'
import type { AppEnv } from '../types'
import {
  discussedBillIdsForExport, exportDiscussionPage, hiddenFeedTypes, isDiscussionExportTable, type DiscussionEnv, type DiscussionExportTable,
} from '../discussion'

// The discussion tables are exported by the discussion module (exportDiscussionPage), which owns them.
const tableMap = {
  users,
  bills,
  billTexts,
  officialPositions,
  notes,
  feedEvents,
  publicReports,
  associationConfig,
  customFieldDefinitions,
  billCustomFieldValues,
  calendarEvents,
  calendarEventBills,
  roles,
  userRoles,
  savedViews,
  billGroupOverrides,
  companionSuggestionDismissals,
  teamEvents,
} as const

// Compile-time guarantee that the route's tableMap covers exactly the shared
// export list — keeps frontend and backend from drifting (the cause of the
// "Unknown table name" bug). A backend test also asserts this at runtime.
const _exhaustive: Record<ExportTable, unknown> = { ...tableMap, ...({} as Record<DiscussionExportTable, unknown>) }
void _exhaustive

type TableName = keyof typeof tableMap

const SAFE_USER_COLUMNS = ['id', 'email', 'name', 'role', 'title', 'invitedBy', 'createdAt', 'lastActive', 'deactivatedAt', 'canVote'] as const

// A tenant's `bills` table is dominated by monitored bills —
// bills outside the keyword set the tenant doesn't actually track (on a large
// multi-state tenant this is ~97% of rows). The export only includes
// "meaningful" bills: anything the tenant tracks, has analyzed, has prioritized,
// or has engaged with. (match_type alone is insufficient — a bill can be
// demoted to a null match_type by a keyword resync yet keep its
// engagement or an analysis from before it was cleared.) Applied to the `bills` and `billTexts` dumps and the /rich path.
const meaningfulBills = (env: DiscussionEnv) => sql`(
  ${bills.matchType} IS NOT NULL
  OR ${bills.aiProcessedAt} IS NOT NULL
  OR ${bills.priority} IS NOT NULL
  OR ${bills.id} IN (
    SELECT bill_id FROM official_positions
    UNION SELECT bill_id FROM notes
  )
  OR ${bills.id} IN ${discussedBillIdsForExport(env)}
)`

// association_config is a key/value grab-bag that also holds internal caches
// (userSessions), operational counters (resend_*, last_digest_at), a secret feed
// token (calendar_feed_slug), `*_changed` audit flags, central-supplied data, and
// dead keys. The export emits only the settings an admin can set: a whitelist,
// so any future internal key is excluded by default rather than silently
// leaking. A test asserts every key the admin config route accepts is here.
export const EXPORT_CONFIG_KEYS = [
  // The admin config route's keys (ALLOWED_CONFIG_KEYS in adminApi.ts).
  'association_name', 'sync_frequency', 'keywords', 'org_noun', 'position_label',
  'ai_context', 'relevance_question', 'tag_taxonomy', 'modules',
  'notification_emails_enabled', 'week_ahead_day', 'new_match_min_relevance', 'sidebar_links',
  // Team configuration set at provisioning, not through an admin route.
  'position_vocabulary', 'state_coverage',
  // Other settings an admin sets through their own routes or screens.
  'event_rules', 'council_calendar_rules',
  'account_deletion_enabled', 'claim_links_enabled',
] as const

// Per-table base filter applied in addition to cursor pagination. Only the
// bill-bearing tables and association_config are scoped; engagement/feed/custom-
// field tables only ever reference meaningful bills, so they're dumped whole.
function baseFilter(env: DiscussionEnv, tableName: TableName): SQL | undefined {
  if (tableName === 'bills') return meaningfulBills(env)
  if (tableName === 'associationConfig') return inArray(associationConfig.key, [...EXPORT_CONFIG_KEYS])
  // With discussion off, a comment's event (which holds its preview) is left out like the comment (#1172).
  if (tableName === 'feedEvents') {
    const hidden = hiddenFeedTypes(env)
    return hidden.length > 0 ? notInArray(feedEvents.type, hidden) : undefined
  }
  return undefined
}

// Separator for the composite-key cursor below: the two key values joined by a null byte, which sorts below every
// other character, so the cursor's order is the (a, b) tuple order.
const COMPOSITE_SEP = String.fromCharCode(0)

// Composite-PK tables have no single unique `id` column, so they order on their two key columns and cursor on the
// null-byte-joined pair. The next page is `(a, b) > (?, ?)` with ORDER BY a, b, which SQLite answers from the
// primary key index by a range seek. (Ordering by `a || char(0) || b` instead reads and sorts the whole table for
// every page.)
const COMPOSITE_KEYS: Partial<Record<TableName, [any, any, (row: any) => string]>> = {
  calendarEventBills: [calendarEventBills.eventId, calendarEventBills.billId, (r) => `${r.eventId}${COMPOSITE_SEP}${r.billId}`],
  billCustomFieldValues: [billCustomFieldValues.billId, billCustomFieldValues.fieldId, (r) => `${r.billId}${COMPOSITE_SEP}${r.fieldId}`],
  userRoles: [userRoles.userId, userRoles.roleId, (r) => `${r.userId}${COMPOSITE_SEP}${r.roleId}`],
  billGroupOverrides: [billGroupOverrides.billId, billGroupOverrides.otherBillId, (r) => `${r.billId}${COMPOSITE_SEP}${r.otherBillId}`],
  companionSuggestionDismissals: [companionSuggestionDismissals.billId, companionSuggestionDismissals.otherBillId, (r) => `${r.billId}${COMPOSITE_SEP}${r.otherBillId}`],
}

// Each export table is paginated with a cursor over a stable, ordered key.
// Most tables key on `id`; associationConfig keys on `key`; composite-PK tables
// use the COMPOSITE_KEYS pair above.
function getCursorSpec(tableName: TableName): { orderBy: any[]; after: (cursor: string) => SQL; cursorOf: (row: any) => string } {
  if (tableName === 'associationConfig') {
    return { orderBy: [associationConfig.key], after: (cursor) => gt(associationConfig.key, cursor), cursorOf: (r) => r.key }
  }
  const composite = COMPOSITE_KEYS[tableName]
  if (composite) {
    const [colA, colB, cursorOf] = composite
    return {
      orderBy: [colA, colB],
      after: (cursor) => {
        const at = cursor.indexOf(COMPOSITE_SEP)
        // A cursor that isn't a pair (a stale or hand-made one) compares as (cursor, ''), the first row at or after it.
        const [x, y] = at < 0 ? [cursor, ''] : [cursor.slice(0, at), cursor.slice(at + 1)]
        return sql`(${colA}, ${colB}) > (${x}, ${y})`
      },
      cursorOf,
    }
  }
  const idCol = (tableMap[tableName] as any).id
  return { orderBy: [idCol], after: (cursor) => gt(idCol, cursor), cursorOf: (r) => r.id }
}

// billTexts pages by meaningful bill, not by text id. A page is every text of the next `limit` meaningful bills, in
// (bill_id, id) order, and its cursor is the last of those bills' ids. Paging by text id made every page recompute
// the meaningful set (a scan of bills and a union over four engagement tables), probe the texts by bill, and sort
// them all, which on a large instance kept D1 busy for a third of a second a page and tripped its overload guard
// (error 7429) when the client asked back to back. Here the page's bills come from one range seek on the bills key
// and their texts from the bill_id index, in one statement. It asks for `limit + 1` bills: the extra one says whether
// another page follows, and its texts are dropped.
// Texts added or changed below the cursor while an export runs are missed by that export.
async function billTextsPage(env: DiscussionEnv, db: ReturnType<typeof getDb>, cursor: string | undefined, limit: number) {
  const pageBills = db.$with('page_bills').as(
    db.select({ id: bills.id }).from(bills)
      .where(cursor ? and(meaningfulBills(env), gt(bills.id, cursor)) : meaningfulBills(env))
      .orderBy(bills.id)
      .limit(limit + 1),
  )
  const joined = await db.with(pageBills)
    .select({ pageBill: pageBills.id, text: billTexts })
    .from(pageBills)
    .leftJoin(billTexts, eq(billTexts.billId, pageBills.id))
    .orderBy(pageBills.id, billTexts.id)

  const billIds: string[] = []
  const rows: (typeof billTexts.$inferSelect)[] = []
  for (const row of joined) {
    if (billIds[billIds.length - 1] !== row.pageBill) billIds.push(row.pageBill)
    // The extra bill's texts (and a bill with none) add no row.
    if (billIds.length <= limit && row.text) rows.push(row.text)
  }
  const nextCursor = billIds.length > limit ? billIds[limit - 1] : null
  return { rows, nextCursor }
}

export const exportApiRouter = new Hono<AppEnv>()

// LegiScan rich data (amendments, supplements, roll-call votes) is not stored in
// the tenant DB — it lives on central. This endpoint cursor-paginates over the
// tenant's meaningful LegiScan bills and, for each page, makes a single bulk
// call to central's /bills/rich-batch (a handful of indexed `IN (...)` queries)
// rather than one full-detail call per bill. Returns flattened rows tagged with
// the tenant billId/billNumber so they join back to the bills export. No
// LegiScan API quota is consumed (central reads its own DB).
// NOTE: must be registered before the `/:table` route so it isn't swallowed.
exportApiRouter.get('/rich', async (c) => {
  const db = getDb(c.env.DB)

  const cursor = c.req.query('cursor')
  const limitParam = c.req.query('limit')
  let limit = limitParam ? parseInt(limitParam, 10) : 200
  if (isNaN(limit) || limit < 1) limit = 200
  if (limit > 500) limit = 500

  // Only meaningful bills carry useful rich data and are actually viewed;
  // restricting here avoids pulling rich data for monitored bills.
  const isCentralBill = sql`(${sql.join(HANDLE_PREFIXES.map(prefix => sql`${bills.externalId} LIKE ${`${prefix}%`}`), sql` OR `)})`
  const where = cursor
    ? sql`${isCentralBill} AND ${meaningfulBills(c.env)} AND ${bills.id} > ${cursor}`
    : sql`${isCentralBill} AND ${meaningfulBills(c.env)}`

  let billRows = await db
    .select({ id: bills.id, externalId: bills.externalId, billNumber: bills.billNumber })
    .from(bills)
    .where(where)
    .orderBy(bills.id)
    .limit(limit + 1)

  let nextCursor: string | null = null
  if (billRows.length > limit) {
    billRows = billRows.slice(0, limit)
    nextCursor = billRows[billRows.length - 1].id
  }

  const amendments: Record<string, unknown>[] = []
  const supplements: Record<string, unknown>[] = []
  const votes: Record<string, unknown>[] = []

  type Rich = { amendments?: any[]; supplements?: any[]; votes?: any[] }
  let byId: Record<string, Rich> = {}
  const ids = billRows.map(b => b.externalId).filter((id): id is string => !!id).map(legacyHandle)
  if (ids.length > 0) {
    try {
      const res = await centralFetch(c.env, '/bills/rich-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      })
      if (res.ok) byId = ((await res.json()) as { byId?: Record<string, Rich> }).byId ?? {}
    } catch {
      // Non-fatal — if central is unreachable the page contributes no rich rows.
    }
  }

  for (const b of billRows) {
    const centralId = parseHandle(b.externalId)
    const rich = centralId !== null ? byId[String(centralId)] : undefined
    if (!rich) continue
    for (const a of rich.amendments ?? []) {
      amendments.push({ billId: b.id, billNumber: b.billNumber, ...a })
    }
    for (const s of rich.supplements ?? []) {
      supplements.push({ billId: b.id, billNumber: b.billNumber, ...s })
    }
    for (const v of rich.votes ?? []) {
      const counts: Array<{ option: string; value: number }> = v.counts ?? []
      const count = (opt: string) => counts.find((x) => x.option === opt)?.value ?? 0
      votes.push({
        billId: b.id,
        billNumber: b.billNumber,
        voteId: v.id,
        date: v.date,
        chamber: v.chamber,
        motionText: v.motionText,
        result: v.result,
        yes: count('yes'),
        no: count('no'),
        notVoting: count('not voting'),
        absent: count('absent'),
      })
    }
  }

  return c.json({ amendments, supplements, votes, nextCursor })
})

exportApiRouter.get('/:table', async (c) => {
  const tableName = c.req.param('table') as string

  const cursor = c.req.query('cursor')
  const limitParam = c.req.query('limit')
  let limit = limitParam ? parseInt(limitParam, 10) : 500
  if (isNaN(limit) || limit < 1) limit = 500
  if (limit > 1000) limit = 1000

  const db = getDb(c.env.DB)

  if (isDiscussionExportTable(tableName)) {
    return c.json({ table: tableName, ...await exportDiscussionPage(c.env, db, tableName, cursor, limit) })
  }
  if (!(tableName in tableMap)) {
    return c.json({ error: 'Unknown table name' }, 400)
  }

  const name = tableName as TableName
  const table = tableMap[name]
  const { orderBy, after, cursorOf } = getCursorSpec(name)

  if (name === 'billTexts') {
    const page = await billTextsPage(c.env, db, cursor, limit)
    return c.json({ table: name, rows: page.rows, nextCursor: page.nextCursor })
  }

  const conditions: SQL[] = []
  const base = baseFilter(c.env, name)
  if (base) conditions.push(base)
  if (cursor) conditions.push(after(cursor))
  const whereClause = conditions.length ? and(...conditions) : undefined

  let rows = await (whereClause
    ? db.select().from(table).where(whereClause).orderBy(...orderBy).limit(limit + 1)
    : db.select().from(table).orderBy(...orderBy).limit(limit + 1))

  let nextCursor: string | null = null
  if (rows.length > limit) {
    rows = rows.slice(0, limit)
    nextCursor = cursorOf(rows[rows.length - 1] as any)
  }

  // Filter sensitive columns for users table
  if (name === 'users') {
    rows = rows.map((row: any) => {
      const filtered: Record<string, unknown> = {}
      for (const col of SAFE_USER_COLUMNS) {
        filtered[col] = row[col]
      }
      return filtered
    }) as any
  }

  // The operator subjects-suppression switch (subjects_suppressed_states) hides
  // legislature subjects on bill detail/facets/filter for a given state or the
  // whole tenant ("*"). The admin export must honor it too, or it becomes a
  // side door back to data an operator deliberately turned off — but only the
  // `subjects` column is redacted; rows are kept as-is (including for
  // suppressed states) so admin auditing use cases (row counts, other columns)
  // are unaffected. Redacted to null rather than omitted so the column stays
  // present with the same shape it already has for a bill with no subjects.
  if (name === 'bills') {
    const suppressed = await loadSuppressedSubjectStates(db)
    if (suppressed.size > 0) {
      rows = rows.map((row: any) =>
        isSubjectsSuppressedForState(suppressed, row.state) ? { ...row, subjects: null } : row,
      ) as any
    }
  }

  return c.json({ table: name, rows, nextCursor })
})

// Re-exported for tests asserting the route covers the shared export list.
export { EXPORT_TABLES }
