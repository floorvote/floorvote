import { eq, and, or, like, inArray, sql, ne, isNull, isNotNull, SQL } from 'drizzle-orm'
import type { DiscussionFeatures } from '../../../../shared/discussionFeatures'
import { alias } from 'drizzle-orm/sqlite-core'
import { getDb } from '../../db/client'
import {
  bills, memberVotes, comments, notes,
  customFieldDefinitions,
} from '../../db/schema'
import {
  MAX_SEARCH_TERM_BYTES, MAX_SEARCH_TOKENS, byteLength, truncateToBytes, splitSegments, tokenizeSegment,
} from '../../../../shared/searchLimits'
import { loadSuppressedSubjectStates, isSubjectsSuppressedForState } from '../../lib/billSubjects'
import { newMatchWhere } from '../../lib/newMatch'
import { loadTaxonomyTagNameSet } from '../../lib/taxonomy'
import { LEGISCAN_CODE_WORDS } from '../../../../shared/legacyStatusOrder'
import {
  groupHasNoPosition, groupHasNoPriority, heldCustomFieldOf, heldPositionOf,
  holdsGroupPriority, inGroupOfHeld, type BillsTable,
} from '../../lib/teamFields'
import { inGroupsOf, loadVotedInGroups } from '../../lib/companionGroups'
import { FILTER_ANY, FILTER_NONE, type BillFilter, type SubjectValue } from '../../../../shared/billFilter'

/** A second reference to `bills` in one query, with the table's own columns: `billsAs('m').status` renders `"m"."status"`. */
export function billsAs(name: string): BillsTable {
  return alias(bills, name) as unknown as BillsTable
}

/**
 * How one statement reads a filter, for the few tests whose best index depends on the statement. `trackedCount` is the
 * count of tracked bills (`trackedBills`), which the tracked index answers: a stage is then written non-indexable
 * (`unindexedIn`), so the planner can't take the stage's own index for it, as newer SQLite builds do.
 */
export type FilterUse = { trackedCount?: boolean }

/** Any filter, applied to one reference to `bills` (the table, or an alias of it). */
export type BillsFilter = (t: BillsTable, use?: FilterUse) => SQL | undefined

// Membership test: the bill's group tags (the JSON array of its companion
// group's current analysis's tags, its own when it's in no group: migration
// 0103) contain any of `tagValues`.
// Uses json_each rather than `tags LIKE '%"tag"%'` because D1 caps LIKE patterns
// at 50 bytes — a tag name ≥47 chars pushed the old pattern over that limit and
// 500'd the whole query ("LIKE or GLOB pattern too complex: SQLITE_ERROR").
// json_each also matches array elements exactly, avoiding accidental substring
// hits. Shared by the list filter (buildBillsFilter) and the facets WHERE so the
// two can't drift. Caller must pass a non-empty array.
//
// The test is marked unlikely(), which changes nothing it answers: it tells the planner the term keeps few
// bills, so a count grouped by an indexed column (status, state, …) starts from the bills with group tags
// (idx_bills_group_tags, with hasGroupTags) instead of reading every bill through the grouped column's own
// index to skip the sort. On an instance where a tenth of the bills carried tags, that read 107,000 rows a
// count, six counts a facets request, and the request alone spent most of D1's ten-second budget (#1016).
// groupTagsPlan.test.ts pins the plan.
export function tagMembership(tagValues: readonly string[], t: BillsTable = bills): SQL {
  // One JSON parameter, however many tags are picked.
  return sql`unlikely(EXISTS (SELECT 1 FROM json_each(${t.groupTags}) je WHERE je.value IN (SELECT value FROM json_each(${JSON.stringify(tagValues)}))))`
}

/**
 * The bill has group tags. This is the condition of idx_bills_group_tags
 * (0103), which holds only those bills, a few percent of all, so a tag test
 * that names it can start from them rather than from every bill.
 */
export function hasGroupTags(t: BillsTable = bills): SQL {
  return sql`${t.groupTags} <> '[]'`
}

/**
 * Drop any (state, name) filter value naming an operator-suppressed state (or
 * every state, via "*"). A `subject` query param cannot re-surface a state the
 * operator turned off — rather than making such a value match zero bills
 * (which would read to a caller as "that subject truly has no bills," a
 * confusing and avoidable claim), it is simply ignored, same as a malformed
 * value from the bill filter's parse. If every requested value is suppressed the
 * remaining list is empty and the caller adds no subject condition at all —
 * equivalent to the param never having been sent. Shared by buildBillsFilter
 * and the /bills/facets route so the list, filter, and facet-count paths
 * can't drift on this decision.
 */
export function filterSuppressedSubjects(
  values: readonly SubjectValue[],
  suppressed: ReadonlySet<string>,
): readonly SubjectValue[] {
  if (suppressed.size === 0) return values
  return values.filter(v => !isSubjectsSuppressedForState(suppressed, v.state))
}

/**
 * Bills carrying any of these (state, subject) pairs, from the join table rather
 * than a JSON scan of bills.subjects. Written as the bill's id IN the pairs'
 * bill ids, so the query starts from the pairs' rows (idx_bill_subjects_name, an
 * index seek per pair) and reaches each bill by key. As an EXISTS on each bill
 * the planner walked every bill and probed its subjects: about 1 s and 300,000
 * rows read a statement on an instance of 100,000 bills, and a facets request
 * runs some 40, so one pick spent the database's budget (D1 7429).
 */
export function subjectMembership(values: readonly SubjectValue[], t: BillsTable = bills): SQL {
  const pairs = sql.join(
    values.map(v => sql`(${v.state}, ${v.name})`),
    sql`, `,
  )
  return sql`${t.id} IN (
    SELECT bs.bill_id FROM bill_subjects bs
    WHERE (bs.state, bs.subject_name) IN (${pairs})
  )`
}

/**
 * The committee filter (#471) as a condition on one bill: some committee picked is one the bill was referred to, or
 * under the current scope the one it is pending in. The ids are bound as one JSON list, so any number of them binds
 * one value. Written as the bill's id IN the picked committees' bill ids, like subjectMembership, so the query starts
 * from their rows (idx_bill_committees_committee) rather than walking every bill.
 */
export function committeeMembership(ids: readonly string[], scope: 'current' | 'any', t: BillsTable = bills): SQL {
  return sql`${t.id} IN (
    SELECT bc.bill_id FROM bill_committees bc
    WHERE bc.committee_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))${scope === 'current' ? sql` AND bc.is_current = 1` : sql``}
  )`
}

/**
 * Status filter values, with each bare LegiScan progress code (7 to 12) also
 * matching the word central now sends for it. Bills held the codes until
 * migration 0076 rewrote them, and saved views and links can still name them.
 * Shared by the list filter and the facets so the two can't drift.
 */
export function statusFilterValues(statuses: readonly string[]): string[] {
  return [...new Set(statuses.flatMap(s => LEGISCAN_CODE_WORDS[s] ? [s, LEGISCAN_CODE_WORDS[s]] : [s]))]
}

/**
 * A column equal to one of `values`, written `+column` so that no index of that column alone serves it. The planner
 * then reads a covering index that holds the column (the facets index) instead of the column's own index and the table
 * row, which is the cheaper read for a value many bills share. Keep the plus.
 */
export function unindexedIn(column: Parameters<typeof eq>[0], values: ReadonlyArray<string | number>): SQL {
  return values.length === 1 ? sql`+${column} = ${values[0]}` : sql`+${column} IN (${sql.join(values.map(v => sql`${v}`), sql`, `)})`
}

// Helper: single-value eq or multi-value inArray
export function multiFilter(column: Parameters<typeof eq>[0], values: readonly string[]): SQL | undefined {
  if (values.length === 0) return undefined
  if (values.length === 1) return eq(column, values[0])
  return inArray(column, [...values])
}

// ── Search query parsing ─────────────────────────────────────────────────
// Grammar: comma = OR (binds loosest), space = AND, "quotes" = atomic phrase.
// Deliberately no parentheses and no OR keyword (OR means Oregon on
// multi-state instances). OR-of-ANDs is logically complete for AND/OR queries.
// See docs/superpowers/specs/2026-06-10-multi-bill-search-design.md.

// Despaced whole-segment bill-number pattern, shared by the WHERE clause and the
// ORDER BY boost so the two can't drift. Returns the '%…%' LIKE pattern, or null
// when the segment is empty or exceeds the byte guard (D1's 50-byte LIKE limit).
export function despacedPattern(segment: string): string | null {
  const despaced = segment.replace(/["\s]+/g, '')
  if (!despaced || byteLength(despaced) > MAX_SEARCH_TERM_BYTES) return null
  return '%' + despaced + '%'
}

// One token matched across all four searchable fields. Bill-number matches are
// additionally floated to the top by buildBillNumberBoost (ORDER BY), so a numeric
// token's summary/abstract hits land below the exact bill-number match.
function matchAllFields(token: string, t: BillsTable): SQL {
  const pat = `%${token}%`
  return or(
    like(t.title, pat),
    like(t.tenantSummary, pat),
    like(t.billNumber, pat),
    like(t.abstract, pat),
  )!
}

// One segment → one condition. Every token matches the four fields; the segment
// also gets an OR'd despaced bill-number match (see despacedPattern). `tokens` are
// already truncated and budgeted by the caller (buildSearchCondition).
function buildSegmentCondition(segment: string, tokens: string[], t: BillsTable): SQL | undefined {
  if (tokens.length === 0) return undefined
  const pat = despacedPattern(segment)
  const despacedCond = pat ? sql`replace(${t.billNumber}, ' ', '') LIKE ${pat}` : undefined
  if (tokens.length === 1) {
    return or(matchAllFields(tokens[0], t), despacedCond)!
  }
  return or(and(...tokens.map(tok => matchAllFields(tok, t)))!, despacedCond)!
}

// The comma-separated segments actually honored under the shared token budget —
// the single source of truth for "which segments a search considers", so the WHERE
// clause (buildSearchCondition) and the ORDER BY boost (buildBillNumberBoost) can't
// diverge on which segments count. Each returned segment has >=1 budgeted token, so
// the number of segments is <= MAX_SEARCH_TOKENS, which bounds both param footprints.
//
// Two D1 limits to respect, both surfaced as 500s:
//  • pattern length — a token >48 bytes makes a '%token%' pattern exceed 50
//    bytes ("LIKE or GLOB pattern too complex"). Guarded by truncateToBytes.
//  • bound params — >100 params per statement ("too many SQL variables"), and
//    each token emits up to ~6 params (4 field LIKEs + 1 despaced WHERE match,
//    plus 1 more for the despaced ORDER BY boost). Guarded by MAX_SEARCH_TOKENS
//    across the whole query (a segment cap alone doesn't bound tokens within one
//    segment, e.g. a long pasted phrase). Segments are still capped first so a
//    comma-bomb can't consume the whole token budget on segment one.
export function budgetedSegments(q: string): { segment: string; tokens: string[] }[] {
  let budget = MAX_SEARCH_TOKENS
  const out: { segment: string; tokens: string[] }[] = []
  for (const segment of splitSegments(q).slice(0, 25)) {
    if (budget <= 0) break
    const tokens = tokenizeSegment(segment).slice(0, budget).map(t => truncateToBytes(t, MAX_SEARCH_TERM_BYTES))
    if (tokens.length === 0) continue
    budget -= tokens.length
    out.push({ segment, tokens })
  }
  return out
}

// Build a search condition for a query string against bill title, summary,
// abstract, and bill number. Comma-separated segments are OR'd; tokens within
// a segment are AND'd; quoted spans match as exact substrings. Returns
// undefined when the query has no usable tokens (callers treat that as "no
// search filter").
export function buildSearchCondition(q: string, t: BillsTable = bills): SQL | undefined {
  const conds: SQL[] = []
  for (const { segment, tokens } of budgetedSegments(q)) {
    const cond = buildSegmentCondition(segment, tokens, t)
    if (cond) conds.push(cond)
  }
  if (conds.length === 0) return undefined
  return conds.length === 1 ? conds[0] : or(...conds)!
}

// Primary sort tier: float groups with a bill whose despaced bill_number matches
// any segment's despaced query pattern ahead of everything else. Reuses
// despacedPattern, so it fires under exactly the same conditions as the WHERE
// despaced clause. For a topic query ("election") the CASE evaluates to 1 for
// every row, so it is self-inert and reorders nothing. Returns undefined only
// when no segment yields a usable pattern. Derives its segments from
// budgetedSegments, the exact set the WHERE clause searches, so it can never
// boost a segment the search dropped, and its param count is bounded to
// <= MAX_SEARCH_TOKENS.
//
// `of` is the bill that stands for its group in the list: the boost looks at
// every bill in that bill's group, so a search for S1713 floats the row
// A190 and S1713 share.
export function buildBillNumberBoost(q: string | undefined, of: BillsTable = bills): SQL | undefined {
  if (!q) return undefined
  const pats = budgetedSegments(q)
    .map(s => despacedPattern(s.segment))
    .filter((p): p is string => p !== null)
  if (pats.length === 0) return undefined
  const matches = pats.map(p => sql`replace(g.bill_number, ' ', '') LIKE ${p}`)
  const anyMatch = matches.length === 1 ? matches[0] : or(...matches)!
  return sql`CASE WHEN EXISTS (SELECT 1 FROM bills g WHERE (g.id = ${of.id} OR g.group_key = ${of.groupKey}) AND ${anyMatch}) THEN 0 ELSE 1 END`
}

export function canOptimize(sort: string, dir: 'asc' | 'desc'): boolean {
  if (sort === 'default') return true
  if (sort === 'priority' && dir === 'desc') return true
  if (sort === 'relevance' && dir === 'desc') return true
  return false
}

/**
 * What building the list's filter takes besides the bill filter itself: the viewer, whose votes and bills the
 * scopes read, and the values a route reads for the filter.
 */
export type BillFilterContext = {
  userId: string
  /** The new matches' minimum relevance (`getNewMatchMinRelevance`). Read only when the filter asks for new matches. */
  newMatchMinRelevance: number
  /** The member's bills (`loadMyBillsInGroups`) when the caller has read them already, so a request reads them once. */
  myBillIds?: readonly string[]
  /** Which team discussion features are on (`readDiscussionFeatures`), which decide what makes a bill the member's. */
  discussion: DiscussionFeatures
  /**
   * The bills the search matches (`loadSearchIds`) when the caller has read them already, for a request that runs
   * many statements under the search (the facets): each then tests the ids by key instead of carrying the LIKEs.
   */
  searchIds?: readonly string[]
  /**
   * The filter is built for the facets' counts, which read the bills through the covering facets index. A year or a stage is
   * then written non-indexable (`unindexedIn`); the list, the bulk routes, and the digest views keep the seekable test.
   */
  facets?: boolean
}

/** A condition on one reference to `bills`: the table itself, or an alias of it. */
export type BillsCondition = (t: BillsTable, use?: FilterUse) => SQL

/**
 * Priority filter values (a level, "any" for has a priority, "none" for no
 * priority) as a condition on one bill. A priority belongs to the bill's
 * companion group, so every bill in a group meets the filter when the group's
 * current priority does, and none does through one a newer priority on a
 * companion replaced (see lib/teamFields.ts). Shared by the list filter and
 * the facets so the two can't drift.
 */
export function priorityCondition(priorities: readonly string[]): BillsCondition | undefined {
  if (priorities.length === 0) return undefined
  const hasAny = priorities.includes(FILTER_ANY)
  const hasNone = priorities.includes(FILTER_NONE)
  const real = priorities.filter(v => v !== FILTER_ANY && v !== FILTER_NONE) as ('high' | 'medium' | 'low')[]
  const h = billsAs('h')
  // The holder meets it itself. Every other bill in its group meets it through the group key.
  const held = (t: BillsTable, levels: boolean) => or(
    and(levels ? (real.length === 1 ? eq(t.priority, real[0]) : inArray(t.priority, real)) : undefined, holdsGroupPriority(t))!,
    sql`${t.groupKey} IN (SELECT h.group_key FROM bills h WHERE h.group_key IS NOT NULL${levels ? sql` AND ${real.length === 1 ? eq(h.priority, real[0]) : inArray(h.priority, real)}` : sql``} AND ${holdsGroupPriority(h)})`,
  )!
  return t => {
    const parts: SQL[] = []
    if (real.length > 0) parts.push(held(t, true))
    if (hasAny) parts.push(held(t, false))
    if (hasNone) parts.push(groupHasNoPriority(t))
    return parts.length === 1 ? parts[0] : or(...parts)!
  }
}

/**
 * Position filter values (a position, "any", or "none") as a condition on one
 * bill, met by every bill in a group whose current position does, as
 * `priorityCondition` is.
 */
export function positionCondition(positionValues: readonly string[]): BillsCondition | undefined {
  if (positionValues.length === 0) return undefined
  const hasNone = positionValues.includes(FILTER_NONE)
  const hasAny = positionValues.includes(FILTER_ANY)
  const real = positionValues.filter(pos => pos !== FILTER_NONE && pos !== FILTER_ANY)
  return t => {
    const parts: SQL[] = []
    if (real.length > 0) parts.push(inGroupOfHeld(t, heldPositionOf(real)))
    if (hasAny) parts.push(inGroupOfHeld(t, heldPositionOf([])))
    if (hasNone) parts.push(groupHasNoPosition(t))
    return parts.length === 1 ? parts[0] : or(...parts)!
  }
}

/**
 * Tag filter values ("any", or tags) as a condition on one bill. Tags come from
 * the AI analysis, which a companion group shares: every bill in a group meets
 * the filter when the group's current analysis does, and none through an
 * older one. Each bill stores its group's current tags (its group tags), so
 * this tests one column, as the filter did before groups.
 *
 * "Any" means a tag in `taxonomyTags`, the tenant's current taxonomy, as the
 * chips and the options do: a tag an operator removed stays on the bill but no
 * longer counts. A named tag matches whether or not it is still in the taxonomy.
 * The tag facet's "Any tag" count uses this same condition (listRoutes.ts).
 */
export function tagCondition(tagFilters: readonly string[], taxonomyTags: ReadonlySet<string>): BillsCondition | undefined {
  if (tagFilters.length === 0) return undefined
  const hasAny = tagFilters.includes(FILTER_ANY)
  const realTags = tagFilters.filter(t => t !== FILTER_ANY)
  return t => {
    const parts: SQL[] = []
    if (hasAny) parts.push(tagMembership([...taxonomyTags], t))
    if (realTags.length > 0) parts.push(tagMembership(realTags, t))
    return and(hasGroupTags(t), parts.length === 1 ? parts[0] : or(...parts)!)!
  }
}

/**
 * One condition per custom field named by `field.<slug or id>` params, keyed by the field's id.
 * Shared by the list filter (buildBillsFilter) and the /bills/facets WHERE so the
 * two match stored values the same way and can't drift: a multi-select field
 * stores a JSON array and matches on its elements, every other field matches the
 * stored value exactly. A bill meets one through its group's current value, never
 * one a newer value on a companion replaced (see lib/teamFields.ts).
 *
 * Custom field keys arrive as either the field's id or its slug: the URL (and every
 * stored view's query, since views persist the URL's own search string) always
 * uses the slug for readability, but bill_custom_field_values is keyed by id
 * only. Resolve against both columns here so a slug-form key still reaches the
 * right field. A key that matches no definition (a deleted field, or a
 * garbled/stale key) is kept under a sentinel id that can never equal a real
 * field_id, rather than being dropped: dropping it would remove the constraint
 * entirely and silently return every bill instead of the zero bills that filter
 * should produce.
 */
export async function buildCustomFieldFilters(
  db: ReturnType<typeof getDb>,
  cfParamMap: Readonly<Record<string, readonly string[]>>,
): Promise<Record<string, BillsCondition>> {
  const cfKeys = Object.keys(cfParamMap)
  if (cfKeys.length === 0) return {}

  const fieldDefs = await db
    .select({ id: customFieldDefinitions.id, slug: customFieldDefinitions.slug, multiple: customFieldDefinitions.multiple })
    .from(customFieldDefinitions)
    .where(or(inArray(customFieldDefinitions.id, cfKeys), inArray(customFieldDefinitions.slug, cfKeys)))
    .all()

  const resolvedParamMap: Record<string, string[]> = {}
  for (const [key, values] of Object.entries(cfParamMap)) {
    const def = fieldDefs.find(f => f.id === key || f.slug === key)
    const realId = def?.id ?? `__unresolved_cf__:${key}`
    ;(resolvedParamMap[realId] ??= []).push(...values)
  }

  const multipleById = new Map(fieldDefs.map(f => [f.id, f.multiple]))
  const conditions: Record<string, BillsCondition> = {}

  for (const [fieldId, values] of Object.entries(resolvedParamMap)) {
    const realValues = values.filter(v => v !== FILTER_ANY)
    const anyValue = values.includes(FILTER_ANY)
    // One JSON parameter, however many options are picked.
    const picked = sql`(SELECT value FROM json_each(${JSON.stringify(realValues)}))`
    const valueCondition = realValues.length === 0 ? undefined
      : multipleById.get(fieldId)
        // multi-select: stored value is JSON array. Match if any picked value is in the array.
        ? sql`json_valid(p.value) = 1 AND EXISTS (SELECT 1 FROM json_each(p.value) je WHERE je.value IN ${picked})`
        : sql`p.value IN ${picked}`
    if (!anyValue && !valueCondition) continue
    conditions[fieldId] = t => {
      // "Any" = the group has any value for this field.
      const parts: SQL[] = []
      if (anyValue) parts.push(inGroupOfHeld(t, heldCustomFieldOf(fieldId)))
      if (valueCondition) parts.push(inGroupOfHeld(t, heldCustomFieldOf(fieldId, valueCondition)))
      return parts.length === 1 ? parts[0] : or(...parts)!
    }
  }
  return conditions
}

/**
 * The ids of the bills a member has voted on, noted, or commented on: the "my
 * bills" scope. Shared by the list filter and the facets' own count of it.
 */
export async function loadMyBillIds(db: ReturnType<typeof getDb>, userId: string, discussion: DiscussionFeatures): Promise<string[]> {
  const [voteRows, noteRows, commentRows] = await Promise.all([
    db.select({ billId: memberVotes.billId }).from(memberVotes).where(eq(memberVotes.userId, userId)).all(),
    // A note an admin's switch hides (#1172) doesn't make a bill the member's.
    discussion.notes
      ? db.select({ billId: notes.billId }).from(notes).where(and(eq(notes.userId, userId), ne(notes.content, ''))).all()
      : Promise.resolve([]),
    db.select({ billId: comments.billId }).from(comments).where(and(eq(comments.userId, userId), isNull(comments.deletedAt))).all(),
  ])
  return [...new Set([...voteRows, ...noteRows, ...commentRows].map(r => r.billId))]
}

/**
 * The bills the "my bills" scope keeps: the member's own (`loadMyBillIds`), and
 * every bill in a companion group any of them is in. A member's engagement with
 * a group is with all of it, as their vote is (`loadVotedInGroups`), so a group
 * is one of their bills when any bill of it is, whichever bill the other
 * filters meet. Read once for the request, as a list of ids, so the scope is
 * one `IN` over it on a bill's id, with no probe of the bill's group. A bill in
 * no group is just its own.
 */
export async function loadMyBillsInGroups(db: ReturnType<typeof getDb>, userId: string, discussion: DiscussionFeatures): Promise<string[]> {
  const mine = await loadMyBillIds(db, userId, discussion)
  if (mine.length === 0) return mine
  const rows = await db.select({ id: bills.id }).from(bills).where(inGroupsOf(bills.id, mine)).all()
  return rows.map(r => r.id)
}

/** A bill one of `ids`, as one JSON parameter, so a list of any length binds one value (D1 allows 100) and each bill is reached by key. */
export const inIds = (ids: readonly string[]): BillsCondition =>
  t => sql`${t.id} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`

/** A bill the member's own: one of `mine` (`loadMyBillsInGroups`). */
export const myBillsCondition = inIds

/**
 * The most bills a search may match for the facets to count from their ids (`loadSearchIds`). Past it the facets
 * carry the search's LIKEs instead, as the list does. Measured on an instance of 100,000 bills: a count from ids costs
 * about 13 ms a thousand ids, a count with the LIKEs about 400 ms whatever matches, so the cap keeps the ids form
 * well ahead, and the bound list (about 40 bytes an id) under 200 KB where a statement may bind it three times (the
 * OR-freshness test holds the filter twice; D1 allows 2 MB a value). A test sets it to 0 to force the LIKE form.
 */
export const searchForm = { idsMax: 5_000 }

/**
 * The ids of the bills a search matches, read once for a request that runs many statements under it (the facets).
 * A search has no index to start from: each statement carrying its LIKEs reads every bill, about 0.4 s on a large
 * instance, and a facets request ran some fifteen, so one search spent the database's budget (D1 7429). Read once,
 * the ids go to each count as one JSON parameter (`inIds`), which starts from the primary key. Undefined when the
 * search has no usable term (nothing narrows) or matches more than `searchForm.idsMax` bills (the LIKEs are kept).
 * A read that matches nothing is an empty list, which no bill is in.
 */
export async function loadSearchIds(db: ReturnType<typeof getDb>, search: string): Promise<string[] | undefined> {
  const condition = buildSearchCondition(search)
  if (!condition || searchForm.idsMax <= 0) return undefined
  const rows = await db.select({ id: bills.id }).from(bills).where(condition).limit(searchForm.idsMax + 1).all()
  return rows.length > searchForm.idsMax ? undefined : rows.map(r => r.id)
}

/** A bill the member has not voted on: not one of `voted`, every bill of a group the member voted on any bill of (`loadVotedInGroups`). */
export const unvotedCondition = (voted: readonly string[]): BillsCondition =>
  t => sql`${t.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(voted)}))`

/**
 * Whether the filter is cheap to test on a bill: it reads only the bill's own
 * columns that an index carries (status, stage, state, session, year, and
 * relevance) or its id (unvoted), and never a scope or one of the team's values,
 * which are read from other rows. The list tests such a filter on both parts of
 * the full path (groupList.ts, `pageOfGroups`), where a dearer one is tested once.
 */
export function isCheapFilter(f: BillFilter): boolean {
  return f.priority.length === 0 && f.position.length === 0 && f.tag.length === 0 && f.subject.length === 0
    && !f.search && Object.keys(f.field).length === 0
    && !f.myBills && !f.newMatches && !f.drafts
}
