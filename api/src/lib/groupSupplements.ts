import { inArray } from 'drizzle-orm'
import { bills } from '../db/schema'
import type { AppDb, Env } from '../types'
import { centralFetch } from './centralFetch'
import { loadDemoBillCalendar } from './demoCalendar'
import { isHandle, legacyHandle } from '../../../shared/billHandle'
import type { BillTagged, GroupBill } from '../../../shared/companionGroups'

/** How long a page waits for a companion's central fetch before leaving that companion's rows out. */
export const COMPANION_FETCH_TIMEOUT_MS = 5000

type Rich<R> = { calendar?: unknown[]; amendments?: unknown[]; supplements?: unknown[]; votes?: R[] }

const tag = <T>(rows: unknown, bill: GroupBill): BillTagged<T>[] =>
  (Array.isArray(rows) ? rows : []).map(r => ({ ...(r as T), billId: bill.billId, billNumber: bill.billNumber }))

/**
 * The amendments, hearings, documents, and roll calls of a grouped page's companions, one fetch to
 * central per companion that has a handle, all in parallel and each tolerant of failure, an error
 * status, and slowness (a companion that fails or is late contributes no rows). A fetch is a page
 * view of its companion unless the instance is a demo, which sends no flag. In a demo, hearings
 * come from the demo calendar for each companion instead of central's.
 *
 * `companions` excludes the page bill. `shapeVotes` turns central's roll calls into the page's form.
 */
export async function loadCompanionSupplements<R, V>(
  db: AppDb,
  env: Env,
  companions: readonly GroupBill[],
  shapeVotes: (votes: R[]) => V[],
  timeoutMs = COMPANION_FETCH_TIMEOUT_MS,
): Promise<{ amendments: BillTagged<unknown>[]; calendar: BillTagged<unknown>[]; supplements: BillTagged<unknown>[]; votes: BillTagged<V>[] }> {
  const demo = env.DEMO_MODE === 'true'
  const handles = companions.length === 0 ? [] : await db.select({ id: bills.id, externalId: bills.externalId })
    .from(bills).where(inArray(bills.id, companions.map(c => c.billId))).all()
  const handleOf = new Map(handles.map(h => [h.id, h.externalId]))

  const results = await Promise.allSettled(companions.map(async (c): Promise<Rich<R> | null> => {
    const handle = handleOf.get(c.billId)
    if (!isHandle(handle)) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        (async () => {
          const res = await centralFetch(env, `/bills/${legacyHandle(handle)}${demo ? '' : '?view=1'}`)
          return res.ok ? await res.json() as Rich<R> : null
        })(),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs) }),
      ])
    } finally {
      clearTimeout(timer)
    }
  }))
  const demoCalendars = demo ? await Promise.all(companions.map(c => loadDemoBillCalendar(db, c.billId))) : []

  const out = { amendments: [] as BillTagged<unknown>[], calendar: [] as BillTagged<unknown>[], supplements: [] as BillTagged<unknown>[], votes: [] as BillTagged<V>[] }
  companions.forEach((c, i) => {
    const r = results[i]
    const rich = r.status === 'fulfilled' && r.value && typeof r.value === 'object' ? r.value : null
    out.amendments.push(...tag(rich?.amendments, c))
    out.supplements.push(...tag(rich?.supplements, c))
    out.calendar.push(...tag(demo ? demoCalendars[i] : rich?.calendar, c))
    // One companion's malformed roll call drops that companion's votes, not the others'.
    try {
      if (Array.isArray(rich?.votes)) out.votes.push(...tag<V>(shapeVotes(rich.votes), c))
    } catch { /* leave this companion's votes out */ }
  })
  return out
}
