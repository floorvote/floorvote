import type { BatchItem as DrizzleBatchItem } from 'drizzle-orm/batch'
import { and, eq, gte, inArray, isNotNull, lte, sql } from 'drizzle-orm'
import { associationConfig, bills, bodyEventChanges, calendarEventBills, calendarEvents } from '../db/schema'
import { centralFetch } from './centralFetch'
import { hearingUid } from './hearingUid'
import { nowDb, toDbTs } from './dbTime'
import { applyEventRules, bodyEventFacets, centralOptions, loadEventRules, optionCommittees } from './eventRules'
import { httpUrl } from '../../../shared/httpUrl'
import { chunkedForms, normalizeHandle } from '../../../shared/billHandle'
import type { Attribution, ProviderCredit } from '../../../shared/dataAttribution'
import type { AppDb, Env } from '../types'

/**
 * Body events (#297): the legislature's own calendar of hearings,
 * roundtables, and meetings, with or without bills on the agenda, for the
 * states the instance covers whose provider publishes one (DC's Council
 * calendar, from LIMS). Central keeps the events (central/src/lib/bodyEvents.ts),
 * and an hourly job here mirrors them into calendar_events as source 'body',
 * each under the calendar UID central gives it, with its agenda bills in
 * calendar_event_bills.
 *
 * Central also says which bill calendar entries each event covers: a bill's
 * hearing that the legislature's calendar lists too. Each covered entry's
 * covered_by names the event, and the calendar and ICS feed show the event in
 * its place, so the hearing appears once (lib/calendarVisibility.ts).
 *
 * Every event is mirrored, whatever the instance's event rules (#298,
 * lib/eventRules.ts): each keeps what the rules read of it, and the rules
 * decide at read time which ones show.
 *
 * The same call brings the capabilities of the states the instance covers
 * (`state_capabilities`, which GET /config serves), so features gate on what a
 * state's data can do, not on its name. An instance whose states have no body
 * events asks every hour like any other, so a state claimed after the
 * instance's first sync shows its events within the hour. That costs one
 * central call an hour.
 *
 * Each new, moved, or cancelled event also writes a row in body_event_changes
 * (a body event writes no feed event), which the hourly short-notice alert job
 * reads (lib/hearingAlerts.ts, #1076). Rows older than a month are deleted. A state's first events after it gains
 * body events write none (they aren't news), and an event central stops sending is marked cancelled without one.
 *
 * It also brings the attribution of the providers those states come from
 * (`data_attribution`, which GET /config serves for the footer's data credit),
 * so a claim reaches the footer within the hour too.
 */

/** What a covered state's data can do (central/src/lib/capabilities.ts). A state left out has none. */
export interface StateCapabilities {
  bodyEvents: boolean
  deadlines: boolean
  /** What members call the body that holds the events ("Council"), when the provider names one. */
  bodyName?: string
}

/** A body event as central sends it (GET /tenants/:tenantId/body-events). */
export interface CentralBodyEvent {
  uid: string
  state: string
  kind: string
  type: string | null
  date: string
  time: string | null
  timezone: string | null
  committee: { committeeId: string | null; name: string } | null
  jointWith: string | null
  location: string | null
  title: string
  agenda: { topic: string; billNumber: string | null }[]
  url: string | null
  eventHash: string
  cancelled: boolean
  /** The bills on its agenda, by handle. */
  bills: string[]
  /** The bill calendar entries it covers. */
  covers: { billId: string; identityKey: string }[]
}

export const CAPABILITIES_KEY = 'state_capabilities'
export const ATTRIBUTION_KEY = 'data_attribution'
/** Where central's admin dashboard lives, as central last said (`GET /config` serves it as `centralDashboardUrl`). */
export const DASHBOARD_URL_KEY = 'central_dashboard_url'
/**
 * How long the capabilities stand when no covered state has body events. Short
 * of the hourly job's interval, so every run asks: a state claimed after the
 * instance's first sync would otherwise wait out a long cache. The cost is one
 * central call an hour per instance.
 */
const CAPABILITIES_MAX_AGE_MS = 30 * 60 * 1000

/** The window mirrored: a month back and four ahead, around the months central reads (last month through three ahead). */
const WINDOW_BACK_DAYS = 31
const WINDOW_AHEAD_DAYS = 124

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)

/** The capabilities central last sent, and when, or null before the first sync. */
export async function readStateCapabilities(db: AppDb): Promise<{ data: Record<string, StateCapabilities>; cachedAt: string } | null> {
  const row = await db.select().from(associationConfig).where(eq(associationConfig.key, CAPABILITIES_KEY)).get()
  if (!row) return null
  try {
    const parsed = JSON.parse(row.value) as { data?: unknown; cachedAt?: unknown }
    if (!parsed.data || typeof parsed.data !== 'object' || typeof parsed.cachedAt !== 'string') return null
    return { data: parsed.data as Record<string, StateCapabilities>, cachedAt: parsed.cachedAt }
  } catch {
    return null
  }
}

/** The address central last sent for its admin dashboard, or null before it has. */
export async function readCentralDashboardUrl(db: AppDb): Promise<string | null> {
  const row = await db.select().from(associationConfig).where(eq(associationConfig.key, DASHBOARD_URL_KEY)).get()
  // Without trailing slashes, so a forked central that sends one can't make `${url}/profile` a `//profile`.
  return httpUrl(row?.value)?.replace(/\/+$/, '') ?? null
}

/** The longest name and note an instance shows, so a bad answer can't fill the footer. */
const CREDIT_NAME_MAX = 200
const CREDIT_NOTE_MAX = 500

/** The attribution central last sent, or null before it has (see `cleanAttribution`). */
export async function readStateAttribution(db: AppDb): Promise<Attribution | null> {
  const row = await db.select().from(associationConfig).where(eq(associationConfig.key, ATTRIBUTION_KEY)).get()
  if (!row) return null
  try {
    return cleanAttribution((JSON.parse(row.value) as { data?: unknown }).data)
  } catch {
    return null
  }
}

/**
 * What an instance accepts as attribution: credits that have an id, a name,
 * and an http(s) link, since the footer renders them as links. A note is
 * optional (only a license needs one), and kept when present. Names and notes
 * are cut to a sensible length. A credit whose license is present
 * but has no name or http(s) link is dropped whole, not shown without it: the
 * license link is the credit CC BY asks for. Null when the value isn't a list
 * of providers.
 */
function cleanAttribution(value: unknown): Attribution | null {
  const raw = value as { providers?: unknown } | null
  if (!raw || !Array.isArray(raw.providers)) return null
  const text = (v: unknown, max: number) => typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null
  const providers: ProviderCredit[] = []
  for (const p of raw.providers as Record<string, any>[]) {
    const id = text(p?.id, 64), name = text(p?.name, CREDIT_NAME_MAX), note = text(p?.note, CREDIT_NOTE_MAX), url = httpUrl(p?.url)
    if (!id || !name || !url) continue
    const withNote = note ? { note } : {}
    if (p.license == null) {
      providers.push({ id, name, url, ...withNote })
      continue
    }
    const licenseName = text(p.license.name, CREDIT_NAME_MAX), licenseUrl = httpUrl(p.license.url)
    if (licenseName && licenseUrl) providers.push({ id, name, url, ...withNote, license: { name: licenseName, url: licenseUrl } })
  }
  return { providers }
}

/**
 * An event's one-line description: its title and agenda, as the contributor's
 * fork wrote it ("Youth Affairs roundtable: DYRS' Fifth Rulemaking ...").
 */
export function bodyEventDescription(e: Pick<CentralBodyEvent, 'title' | 'agenda'>): string {
  const topics = e.agenda.map(a => a.topic.trim()).filter(t => t && t.toLowerCase() !== e.title.trim().toLowerCase())
  const agenda = topics.length === 0 ? '' : topics.length <= 2 ? `: ${topics.join('; ')}` : `: ${topics[0]}; and ${topics.length - 1} more`
  return `${e.title}${agenda}`
}

/** An event's details: who it's held jointly with, and the whole agenda. */
export function bodyEventDetails(e: Pick<CentralBodyEvent, 'jointWith' | 'agenda'>): string | null {
  const lines = e.agenda.filter(a => a.topic.trim()).map(a => `- ${a.topic.trim()}${a.billNumber ? ` (${a.billNumber})` : ''}`)
  if (e.jointWith) lines.unshift(e.jointWith)
  return lines.length > 0 ? lines.join('\n') : null
}

function chunks<T>(items: readonly T[], size = 80): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

export interface BodyEventSyncResult {
  upserted: number
  cancelled: number
  removed: number
  covered: number
}

/**
 * Mirror the body events of the instance's covered states, and record the
 * capabilities central sends with them. Null when no covered state has body
 * events and the capabilities are less than half an hour old, so nothing was asked.
 * Throws when central doesn't answer, or answers without its events and
 * capabilities, leaving every event as it was.
 */
export async function syncBodyEvents(env: Env, db: AppDb): Promise<BodyEventSyncResult | null> {
  const known = await readStateCapabilities(db)
  const anyBodyEvents = (caps: Record<string, StateCapabilities> | undefined) => Object.values(caps ?? {}).some(c => c.bodyEvents)
  if (known && !anyBodyEvents(known.data) && Date.now() - Date.parse(known.cachedAt) < CAPABILITIES_MAX_AGE_MS) return null

  const from = isoDay(-WINDOW_BACK_DAYS)
  const to = isoDay(WINDOW_AHEAD_DAYS)
  const res = await centralFetch(env, `/tenants/${env.TENANT_ID}/body-events?from=${from}&to=${to}`)
  if (!res.ok) throw new Error(`central body-events HTTP ${res.status}`)
  const body = await res.json() as { capabilities?: unknown; attribution?: unknown; dashboardUrl?: unknown; events?: unknown }
  // An answer without both is a bad one, not an empty calendar: it changes nothing.
  if (!Array.isArray(body.events) || !body.capabilities || typeof body.capabilities !== 'object' || Array.isArray(body.capabilities)) {
    throw new Error('central body-events: the answer has no events or capabilities')
  }
  const capabilities = body.capabilities as Record<string, StateCapabilities>

  // A central that predates attribution sends none: keep what we have.
  const attribution = cleanAttribution(body.attribution)
  if (attribution) {
    const credit = JSON.stringify({ data: attribution, cachedAt: new Date().toISOString() }) // ts-write-ok: cache metadata inside a JSON config blob, never SQL-sorted
    await db.insert(associationConfig).values({ key: ATTRIBUTION_KEY, value: credit })
      .onConflictDoUpdate({ target: associationConfig.key, set: { value: credit } })
  }

  // Likewise for the dashboard address: only an http(s) URL is kept, since the Profile page renders it as a link.
  // An explicit null means central has no dashboard (ADMIN_APP_URL unset), so the instance forgets the
  // address rather than link to one that is gone. A missing key (an older central) leaves it alone, and
  // so does any value that is neither null nor a valid URL: a bad answer never overwrites a good address.
  if (body.dashboardUrl === null) {
    await db.delete(associationConfig).where(eq(associationConfig.key, DASHBOARD_URL_KEY))
  } else {
    const dashboardUrl = typeof body.dashboardUrl === 'string' ? httpUrl(body.dashboardUrl) : null
    if (dashboardUrl) {
      await db.insert(associationConfig).values({ key: DASHBOARD_URL_KEY, value: dashboardUrl })
        .onConflictDoUpdate({ target: associationConfig.key, set: { value: dashboardUrl } })
    }
  }

  // A state with body events now that had none in the capabilities cached before this sync (an instance's first sync,
  // a state added to coverage, one added back, or one whose provider now publishes them) has its events recorded with
  // no change rows: they aren't news, and each would otherwise alert as newly posted (#1076).
  const quiet = new Set(Object.keys(capabilities).filter(st => capabilities[st]?.bodyEvents && !known?.data[st]?.bodyEvents))
  const result = await reconcileBodyEvents(env, db, body.events as CentralBodyEvent[], from, to, anyBodyEvents(capabilities), quiet)
  // Cached only after the events are in, so a first sync that throws partway is still a first sync the next hour.
  const cache = JSON.stringify({ data: capabilities, cachedAt: new Date().toISOString() }) // ts-write-ok: cache metadata inside a JSON config blob, never SQL-sorted
  await db.insert(associationConfig).values({ key: CAPABILITIES_KEY, value: cache })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value: cache } })
  return result
}

/**
 * Make the instance's body events in the window match central's: add and
 * update events (bumping an event's ICS sequence when it changes, is
 * cancelled, or comes back), link their agenda bills, and point covered bill
 * entries at their events.
 *
 * Central never drops an event it has, so one it stops sending means the
 * instance's coverage or a state's provider changed, or the event moved out
 * of the window. When no covered state has body events any more, the
 * instance's events go. Otherwise a missing event is cancelled, never
 * deleted, so its SEQUENCE keeps rising if it comes back.
 */
async function reconcileBodyEvents(
  env: Env, db: AppDb, events: CentralBodyEvent[], from: string, to: string, anyBodyEvents: boolean, quiet: ReadonlySet<string>,
): Promise<BodyEventSyncResult> {
  const now = nowDb()
  const result: BodyEventSyncResult = { upserted: 0, cancelled: 0, removed: 0, covered: 0 }
  const incoming = new Map(events.map(e => [e.uid, e]))

  type Existing = { id: string; uid: string; sequence: number; eventHash: string | null; status: string; source: string; kind: string | null; ruleFacets: string | null; date: string | null; time: string | null }
  const cols = {
    id: calendarEvents.id, uid: calendarEvents.uid, sequence: calendarEvents.sequence, eventHash: calendarEvents.eventHash,
    status: calendarEvents.status, source: calendarEvents.source, kind: calendarEvents.kind, ruleFacets: calendarEvents.ruleFacets,
    date: calendarEvents.date, time: calendarEvents.time,
  }
  // What the short-notice alert job reads (#1076). An event taken over from a fork's own rows is not news.
  // Each is written in one batch with the event write it describes, so neither lands without the other.
  const note = (uid: string, type: 'added' | 'moved' | 'cancelled' | 'agenda', at: { date: string | null; time: string | null }, from?: { date: string | null; time: string | null }, billIds?: string[]) =>
    db.insert(bodyEventChanges).values({
      id: crypto.randomUUID(), eventUid: uid, type, date: at.date, time: at.time, prevDate: from?.date ?? null, prevTime: from?.time ?? null,
      billIds: billIds ? JSON.stringify(billIds) : null, createdAt: now,
    })
  const existing = new Map<string, Existing>()
  for (const r of await db.select(cols).from(calendarEvents)
    .where(and(eq(calendarEvents.source, 'body'), gte(calendarEvents.date, from), lte(calendarEvents.date, to))).all()) existing.set(r.uid, r)
  // An event stored under another date, or another source (a fork's 'council' rows, under the same UIDs).
  for (const chunk of chunks([...incoming.keys()])) {
    for (const r of await db.select(cols).from(calendarEvents).where(inArray(calendarEvents.uid, chunk)).all()) existing.set(r.uid, r)
  }

  // Agenda bills the instance holds, by handle.
  // Keyed by the normalized handle, and looked up by both spellings, since a row may be stored under either (#305).
  const billByHandle = new Map<string, string>()
  for (const chunk of chunkedForms(events.flatMap(e => e.bills), 80)) {
    for (const b of await db.select({ id: bills.id, externalId: bills.externalId }).from(bills).where(inArray(bills.externalId, chunk)).all()) {
      if (b.externalId) billByHandle.set(normalizeHandle(b.externalId), b.id)
    }
  }

  for (const e of incoming.values()) {
    const prior = existing.get(e.uid)
    if (prior && prior.source !== 'body' && prior.source !== 'council') continue
    const status = e.cancelled ? 'cancelled' as const : 'confirmed' as const
    // An event cancelled before the instance ever had it has nothing to tell anyone.
    if (!prior && status === 'cancelled') continue
    const values = {
      source: 'body' as const, billId: null, kind: e.kind, status, coveredBy: null,
      date: e.date, time: e.time, location: e.location,
      description: bodyEventDescription(e), details: bodyEventDetails(e), url: e.url,
      timezone: e.timezone, eventHash: e.eventHash, ruleFacets: JSON.stringify(bodyEventFacets(e)), updatedAt: now,
    }
    const wantBills = [...new Set(e.bills.map(h => billByHandle.get(normalizeHandle(h))).filter((b): b is string => !!b))]
    // The first events of a state that just gained body events are recorded, not announced.
    const track = !quiet.has(e.state)
    const writes: BatchItem[] = []
    let id: string
    let relinked: Awaited<ReturnType<typeof planRelink>>
    if (!prior) {
      id = crypto.randomUUID()
      relinked = await planRelink(db, id, wantBills)
      writes.push(db.insert(calendarEvents).values({ id, uid: e.uid, sequence: 0, createdAt: now, ...values }))
      if (track) writes.push(note(e.uid, 'added', e))
      result.upserted++
    } else {
      id = prior.id
      relinked = await planRelink(db, id, wantBills)
      const bump = (prior.eventHash ?? '') !== e.eventHash || prior.status !== status
      const notes: BatchItem[] = []
      let namesEveryBill = false
      if (prior.source === 'body' && track) {
        if (status === 'cancelled' && prior.status !== 'cancelled') notes.push(note(e.uid, 'cancelled', prior))
        else if (status === 'confirmed' && prior.status === 'cancelled') { notes.push(note(e.uid, 'added', e)); namesEveryBill = true }
        else if (status === 'confirmed' && (prior.date !== e.date || prior.time !== e.time)) notes.push(note(e.uid, 'moved', e, prior))
        // Bills that joined the agenda of an event already posted are news of their own, unless the event itself is (it names every bill).
        if (status === 'confirmed' && !namesEveryBill && relinked.added.length > 0) notes.push(note(e.uid, 'agenda', e, undefined, relinked.added))
      }
      // The hash covers everything shown, so an unchanged event costs no write.
      if (bump || notes.length > 0 || prior.source !== 'body' || prior.kind !== e.kind || prior.ruleFacets !== values.ruleFacets) {
        writes.push(db.update(calendarEvents).set({ ...values, sequence: bump ? prior.sequence + 1 : prior.sequence }).where(eq(calendarEvents.id, id)))
      }
      writes.push(...notes)
      if (bump) {
        if (status === 'cancelled') result.cancelled++
        else result.upserted++
      }
    }
    await runBatch(db, [...writes, ...relinked.statements])
  }

  // Events central no longer sends for this instance.
  const missing = [...existing.values()].filter(r => r.source === 'body' && !incoming.has(r.uid))
  const removed = anyBodyEvents ? [] : missing
  for (const chunk of chunks(removed.map(r => r.id))) {
    await db.delete(calendarEventBills).where(inArray(calendarEventBills.eventId, chunk))
    await db.delete(calendarEvents).where(inArray(calendarEvents.id, chunk))
  }
  result.removed = removed.length
  if (anyBodyEvents) {
    for (const r of missing.filter(m => m.status !== 'cancelled')) {
      // Central never drops an event it has, so one it stops sending isn't a real cancellation (a coverage or
      // provider change, or an event past the window): no change row, and so no alert. A real one is sent as a status.
      await db.update(calendarEvents).set({ status: 'cancelled', sequence: r.sequence + 1, updatedAt: now }).where(eq(calendarEvents.id, r.id))
      result.cancelled++
    }
  }

  // The cutoff comes from the JS clock, like the rows' own stamps, so SQLite's real clock can't prune rows written under another one.
  await db.delete(bodyEventChanges).where(sql`datetime(${bodyEventChanges.createdAt}) < datetime(${toDbTs(new Date(Date.now() - 30 * 86_400_000))})`)

  // A cover clears when its event is removed, or missing and so just cancelled
  // here: a bill entry stays hidden only behind an event central still sends.
  result.covered = await pointCovers(env, db, events, new Set(missing.map(r => r.uid)))
  // The instance's event rules, over events new or changed since, and bills tracked since.
  // Rules still waiting on central's committee list (a fork's being carried over) apply nothing yet: the next hour retries.
  // With no body events in any covered state there's nothing to apply, nor committees to carry a fork's rules over with.
  if (anyBodyEvents) {
    const loaded = await loadEventRules(db, async () => optionCommittees(await centralOptions(env)))
    if (loaded.settled) await applyEventRules(db, loaded.rules)
  }
  return result
}

type BatchItem = DrizzleBatchItem<'sqlite'>

/** Send statements as one batch (one transaction), or nothing for none. */
async function runBatch(db: AppDb, statements: BatchItem[]): Promise<void> {
  if (statements.length > 0) await db.batch(statements as [BatchItem, ...BatchItem[]])
}

/**
 * The statements that point an event's bill links at `billIds` (none when they already match), and the bills the
 * event gains by them. The caller sends them with the event's own write.
 */
async function planRelink(db: AppDb, eventId: string, billIds: string[]): Promise<{ added: string[]; statements: BatchItem[] }> {
  const current = (await db.select({ billId: calendarEventBills.billId }).from(calendarEventBills)
    .where(eq(calendarEventBills.eventId, eventId)).all()).map(r => r.billId).sort()
  const want = [...new Set(billIds)].sort()
  if (current.length === want.length && current.every((id, i) => id === want[i])) return { added: [], statements: [] }
  const had = new Set(current)
  return {
    added: want.filter(id => !had.has(id)),
    statements: [
      db.delete(calendarEventBills).where(eq(calendarEventBills.eventId, eventId)),
      ...chunks(want, 40).map(chunk => db.insert(calendarEventBills).values(chunk.map(billId => ({ eventId, billId })))),
    ],
  }
}

/**
 * Point each covered bill entry at the event covering it, and clear a cover
 * that names one of these events, or one central stopped sending, but no
 * longer holds. An event central sends as cancelled still covers its entry.
 * Returns how many entries changed.
 */
async function pointCovers(env: Env, db: AppDb, events: CentralBodyEvent[], goneUids: Set<string>): Promise<number> {
  const want = new Map<string, string>()
  for (const e of events) for (const c of e.covers) want.set(hearingUid(c.billId, c.identityKey, env.TENANT_ID), e.uid)
  const known = new Set([...events.map(e => e.uid), ...goneUids])

  const rows = new Map<string, { id: string; uid: string; coveredBy: string | null }>()
  const cols = { id: calendarEvents.id, uid: calendarEvents.uid, coveredBy: calendarEvents.coveredBy }
  for (const r of await db.select(cols).from(calendarEvents)
    .where(and(eq(calendarEvents.source, 'hearing'), isNotNull(calendarEvents.coveredBy))).all()) rows.set(r.uid, r)
  for (const chunk of chunks([...want.keys()])) {
    for (const r of await db.select(cols).from(calendarEvents)
      .where(and(eq(calendarEvents.source, 'hearing'), inArray(calendarEvents.uid, chunk))).all()) rows.set(r.uid, r)
  }

  let changed = 0
  for (const r of rows.values()) {
    const next = want.get(r.uid) ?? (r.coveredBy && known.has(r.coveredBy) ? null : r.coveredBy)
    if (next === r.coveredBy) continue
    await db.update(calendarEvents).set({ coveredBy: next }).where(eq(calendarEvents.id, r.id))
    changed++
  }
  return changed
}
