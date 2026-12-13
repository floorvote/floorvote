import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { bills, feedEvents, savedViews, savedViewSubscriptions, users } from '../db/schema'
import { billsAs } from '../routes/billsApi/query'
import { buildBillsFilter } from '../routes/billsApi/filterTable'
import { subjectCapError } from '../routes/billsApi/filterRequest'
import { getNewMatchMinRelevance } from './newMatch'
import { parseBillFilter, type BillFilter } from '../../../shared/billFilter'
import { isPerUserListRequest } from './listCache'
import { activeUser } from './accountDeletion'
import { digestCardKey, type DigestEvent, type NewMatchDigestItem, type ViewDigestSection } from './digestEmail'
import { userDisplayNameSql } from './displayName'
import type { AppDb } from '../types'
import { errorText } from '../../../shared/errorText'

/** The feed events the digest reports: what happened on a bill. Shared with the priority section. */
export const DIGEST_CATEGORIES = ['bill_updated', 'hearing_added', 'hearing_changed', 'hearing_cancelled', 'position_set', 'comment_added', 'priority_set']

type SubscribedView = { id: string; name: string; slug: string | null; query: string }

/** Every view a member among `userIds` has included in their digest, in the views' display order, with who included it. */
export async function loadViewSubscriptions(db: AppDb, userIds: readonly string[]): Promise<{ views: SubscribedView[]; byUser: Map<string, string[]> }> {
  if (userIds.length === 0) return { views: [], byUser: new Map() }
  const rows = await db
    .select({ userId: savedViewSubscriptions.userId, id: savedViews.id, name: savedViews.name, slug: savedViews.slug, query: savedViews.query })
    .from(savedViewSubscriptions)
    .innerJoin(savedViews, eq(savedViewSubscriptions.viewId, savedViews.id))
    .orderBy(asc(savedViews.displayOrder), asc(savedViews.id))
    .all()
  const wanted = new Set(userIds)
  const views = new Map<string, SubscribedView>()
  const byUser = new Map<string, string[]>()
  for (const r of rows) {
    if (!wanted.has(r.userId)) continue
    views.set(r.id, { id: r.id, name: r.name, slug: r.slug, query: r.query })
    byUser.set(r.userId, [...(byUser.get(r.userId) ?? []), r.id])
  }
  return { views: [...views.values()], byUser }
}

/**
 * When a bill became new in a view (#1222). A keyword match is new when its first analysis lands (`new_match_at`, set
 * once), so a view announces it once, with its summary, and a view filtered by tag or relevance sees it then. One not yet
 * analyzed (NULL) is not new yet. Every other bill (a manual add, a companion, an untracked bill) is new when stored.
 */
const newInViewAt = sql`CASE WHEN ${bills.matchType} = 'keyword' THEN ${bills.newMatchAt} ELSE ${bills.createdAt} END`

/**
 * What is new in one view in the digest's window: the activity on the bills of the groups the view shows, and the
 * bills that became new in the window (newInViewAt) and meet its filter (a draft is left out of the latter, since
 * creating one is not a bill entering the view, though its activity is listed as the list would show it).
 *
 * `bf` is the view's stored query as the shared `parseBillFilter` read it (the function the bill list reads its
 * own with), built by `buildBillsFilter`, so a view lists what the list shows for it. `userId` is whose "my bills"
 * and "unvoted" it means.
 */
async function loadViewNews(
  db: AppDb, bf: BillFilter, userId: string, since: string, now: string,
): Promise<{ events: DigestEvent[]; newBills: NewMatchDigestItem[] }> {
  const newMatchMinRelevance = bf.newMatches ? await getNewMatchMinRelevance(db) : 0
  const built = await buildBillsFilter(db, bf, { userId, newMatchMinRelevance })
  const filter = built(bills)
  // The list shows a companion group when any bill in it meets the filter, so activity on any member is
  // activity in the view. The filter is held once, in the subquery, to stay clear of D1's bound on parameters.
  const groupInView = filter === undefined ? undefined
    : sql`COALESCE(${bills.groupKey}, ${bills.id}) IN (SELECT COALESCE(m.group_key, m.id) FROM bills m WHERE ${built(billsAs('m'))})`

  const events = await db
    .select({
      type: feedEvents.type, metadata: feedEvents.metadata, createdAt: feedEvents.createdAt,
      billId: bills.id, billNumber: bills.billNumber, billTitle: bills.title,
      billState: bills.state, billSession: bills.session, billSessionSlug: bills.sessionSlug, priority: bills.priority,
      summary: bills.tenantSummary, billIsDraft: bills.isDraft, billGroupKey: bills.groupKey,
      userName: userDisplayNameSql,
    })
    .from(feedEvents)
    .innerJoin(bills, eq(feedEvents.billId, bills.id))
    .leftJoin(users, eq(feedEvents.userId, users.id))
    .where(and(
      groupInView,
      inArray(feedEvents.type, DIGEST_CATEGORIES as any),
      sql`datetime(${feedEvents.createdAt}) > datetime(${since})`,
      sql`datetime(${feedEvents.createdAt}) <= datetime(${now})`,
      eq(feedEvents.suppressed, false),
      activeUser,
    ))
    .all()

  const newBills = await db
    .select({
      billId: bills.id, billNumber: bills.billNumber, billTitle: bills.title,
      billState: bills.state, billSession: bills.session, billSessionSlug: bills.sessionSlug, relevanceScore: bills.relevanceScore,
      summary: bills.tenantSummary, billGroupKey: bills.groupKey,
    })
    .from(bills)
    .where(and(
      filter,
      eq(bills.isDraft, false),
      sql`datetime(${newInViewAt}) > datetime(${since})`,
      sql`datetime(${newInViewAt}) <= datetime(${now})`,
    ))
    .all()

  return { events: events as DigestEvent[], newBills }
}

/**
 * The view sections of each subscriber's digest. A bill their digest already shows as a priority bill
 * (`shownKeys(userId)`, its card keys) is left out of their views, so it appears once, under priority bills. A
 * person who doesn't get the priority part has none to leave out. A view whose filter is the
 * same for every member (most are) is read once. One that depends on the member (my bills, unvoted) is read per member.
 */
export async function buildViewSections(
  db: AppDb,
  opts: { userIds: readonly string[]; since: string; now: string; shownKeys: (userId: string) => ReadonlySet<string> },
): Promise<Map<string, ViewDigestSection[]>> {
  const { views, byUser } = await loadViewSubscriptions(db, opts.userIds)
  const sections = new Map<string, ViewDigestSection[]>()
  if (views.length === 0) return sections

  const byId = new Map(views.map(v => [v.id, v]))
  const news = new Map<string, Promise<{ events: DigestEvent[]; newBills: NewMatchDigestItem[] } | null>>()
  // One view's news, or null when it can't be had: a query the list would refuse (an over-cap subject filter), or
  // SQL that fails (a stored query near D1's bound on parameters). One view must not stop everyone's digest.
  const newsFor = async (view: SubscribedView, userId: string) => {
    // One view's stored query, read by the shared parser the bill list reads its own with. A query the list would
    // refuse (an over-cap subject filter) is skipped rather than truncated, since a truncated filter lists more bills.
    const bf = parseBillFilter(view.query)
    if (subjectCapError(bf)) return null
    // A filter that depends on the member (my bills, unvoted) is read for each, any other once.
    const key = isPerUserListRequest(bf) ? `${view.id}:${userId}` : view.id
    if (!news.has(key)) {
      news.set(key, loadViewNews(db, bf, userId, opts.since, opts.now).catch(err => {
        console.error(`digest: skipped saved view ${view.id}`, errorText(err), err)
        return null
      }))
    }
    return news.get(key)!
  }

  for (const [userId, viewIds] of byUser) {
    const own: ViewDigestSection[] = []
    const shown = opts.shownKeys(userId)
    for (const id of viewIds) {
      const view = byId.get(id)!
      const found = await newsFor(view, userId)
      if (!found) continue
      const events = found.events.filter(e => !shown.has(digestCardKey(e)))
      const newBills = found.newBills.filter(b => !shown.has(b.billGroupKey ? `group:${b.billGroupKey}` : b.billId))
      if (events.length === 0 && newBills.length === 0) continue
      own.push({ viewId: view.id, name: view.name, slug: view.slug ?? view.id, events, newBills })
    }
    if (own.length > 0) sections.set(userId, own)
  }
  return sections
}
