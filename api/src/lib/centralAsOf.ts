/**
 * What a dated demo reads from central, cut to its demo date (#1137).
 *
 * A dated demo shows the legislative record as it stood on one day. Central
 * holds the record as it stands now, so every answer central gives such a demo
 * passes through here, and anything dated after the demo date is dropped:
 * actions, text versions, roll calls, amendments, supplements, referrals,
 * detected changes, and a provider's date fields. `centralFetch` is the only
 * caller, and it calls only when the instance has a demo date: no other
 * instance runs any of this.
 *
 * Hearings and committee events are the exception: one scheduled a little
 * after the demo date is what the demo's calendar shows as upcoming. Central
 * keeps no "announced on" date, so whether a later hearing was public yet on
 * the demo date is unknown. The rule is a window: one dated up to
 * DEMO_HEARING_WINDOW_DAYS after the demo date is kept, and a later one is
 * dropped. The instance's calendar route has no narrower limit of its own (it
 * answers any range asked of it), so without the window the calendar would
 * show the rest of the session.
 *
 * An entry with no date at all is kept: there is nothing to cut it by. Two
 * undated values are tied to dated ones instead, so the page does not
 * contradict the history it shows. A provider's undated fields (an act number,
 * say) describe the bill as it is now, so they are dropped from a bill that
 * has any action after the demo date, and kept on a bill that has none, where
 * now and then are the same. And when a referral was cut, the pending
 * committee becomes that of the last referral kept, or none.
 */
export const DEMO_HEARING_WINDOW_DAYS = 30

type Cut =
  /** A bill, as `GET /bills/:id` answers. */
  | 'bill'
  /** The export's batch of amendments, supplements, and roll calls. */
  | 'richBatch'
  /** The changes central detected on a bill. */
  | 'changes'
  /** A list of bill hearings. */
  | 'hearings'
  /** The legislature's own calendar. */
  | 'bodyEvents'
  /** The text the model reads: the newest version on or before the demo date. */
  | 'textForModel'
  /** One text version, served only when it is dated on or before the demo date. */
  | 'textDocument'
  /** Passed through as central sent it. `why` says why nothing in it is dated. */
  | 'none'

export interface CentralRead {
  method: 'GET' | 'POST'
  /** The path as `centralFetch` takes it, with `:name` for one segment. */
  path: string
  cut: Cut
  why: string
}

/**
 * Every path an instance sends central, and what a dated demo does with the
 * answer. On a dated demo a path that is not here is refused, so a new
 * `centralFetch` call needs a decision here before it works there
 * (test/lib/centralAsOf.test.ts checks every call in the source against it).
 */
export const CENTRAL_READS: readonly CentralRead[] = [
  { method: 'GET', path: '/bills/:id', cut: 'bill', why: 'Actions, texts, roll calls, amendments, supplements, referrals, hearings, and date extras are each dated.' },
  { method: 'GET', path: '/bills/:id/text', cut: 'textForModel', why: 'Central serves its newest stored text, which may be dated after the demo date.' },
  { method: 'GET', path: '/bills/:id/text/:docId', cut: 'textDocument', why: 'The document has no date on it, so the bill\'s text list says whether it may be served.' },
  { method: 'GET', path: '/bills/:id/changes', cut: 'changes', why: 'Each change carries the time central detected it.' },
  { method: 'POST', path: '/bills/rich-batch', cut: 'richBatch', why: 'Amendments, supplements, and roll calls are each dated.' },
  { method: 'POST', path: '/bills/status-as-of', cut: 'none', why: 'Central answers as of the date the instance asks for, so nothing in it is after the demo date.' },
  { method: 'GET', path: '/tenants/:id/upcoming-hearings', cut: 'hearings', why: 'Hearings, each dated. A demo reads its seeded hearings instead and never asks.' },
  { method: 'GET', path: '/tenants/:id/body-events', cut: 'bodyEvents', why: 'Committee events, each dated. A demo runs no hourly sync and never asks.' },
  { method: 'GET', path: '/bills/sessions', cut: 'none', why: 'Sessions and their years: facts about the legislature, with no dated entry.' },
  { method: 'GET', path: '/bills/labels', cut: 'none', why: 'Vocabulary labels and capabilities, with no dated entry.' },
  { method: 'GET', path: '/tenants/:id/body-event-options', cut: 'none', why: 'Names of states, committees, and event types for event rules, with no dated entry.' },
  { method: 'GET', path: '/tenants/:id/sessions', cut: 'none', why: 'Each covered state\'s sessions in order and which are current: facts about the legislature, with no dated entry. A demo runs no hourly job and never asks.' },
  { method: 'GET', path: '/tenants/current-session/:state', cut: 'none', why: 'The current session\'s years and whether it has adjourned, with no date to cut by.' },
  { method: 'POST', path: '/tenants/register', cut: 'none', why: 'A write. The answer is an acknowledgement.' },
  { method: 'POST', path: '/tenants/reprocess/:id', cut: 'none', why: 'A write. The answer counts what was queued.' },
  { method: 'POST', path: '/tenants/promote-bill/:id/:billId', cut: 'none', why: 'A write. The answer is an acknowledgement.' },
  { method: 'POST', path: '/tenants/promote-bills/:id', cut: 'none', why: 'A write. The answer counts what was promoted.' },
  { method: 'POST', path: '/tenants/fetch-bills/:id', cut: 'none', why: 'A write. The answer counts what was queued.' },
  { method: 'POST', path: '/tenants/renew-fetch-requests/:id', cut: 'none', why: 'A write. The answer counts what was renewed.' },
  { method: 'POST', path: '/admin/sync-keywords/:id', cut: 'none', why: 'A write. The answer is an acknowledgement.' },
  { method: 'POST', path: '/admin/update-bill-match-types/:id', cut: 'none', why: 'A write. The answer is an acknowledgement.' },
  { method: 'GET', path: '/admin/superadmin/check', cut: 'none', why: 'Whether an email is a superadmin. No legislative data.' },
  { method: 'GET', path: '/admin/superadmin/emails', cut: 'none', why: 'The operator\'s superadmin emails. No legislative data.' },
  { method: 'POST', path: '/admin/superadmin/profile', cut: 'none', why: 'A write. The answer is a superadmin\'s profile.' },
]

/**
 * Dated fields of a bill that are left as central sent them, because the
 * answer holds nothing to recompute them from: the date of the status (the
 * status itself has no earlier value in the answer), and central's version
 * stamp, which the instance compares to tell a newer copy from an older one.
 */
export const UNCUT_DATE_FIELDS: readonly string[] = ['statusDate', 'updatedAt']

const segmentsOf = (path: string) => path.split('?')[0].split('/').filter(Boolean)

/** The decision for a request, or undefined when there is none. A literal segment wins over a `:name`. */
export function centralReadFor(method: string, path: string): CentralRead | undefined {
  const asked = segmentsOf(path)
  let best: { read: CentralRead; literals: number } | undefined
  for (const read of CENTRAL_READS) {
    const pattern = segmentsOf(read.path)
    if (read.method !== method.toUpperCase() || pattern.length !== asked.length) continue
    if (!pattern.every((p, i) => p.startsWith(':') || p === asked[i])) continue
    const literals = pattern.filter(p => !p.startsWith(':')).length
    if (!best || literals > best.literals) best = { read, literals }
  }
  return best?.read
}

type Row = Record<string, unknown>
type Send = (path: string, init?: RequestInit) => Promise<Response>

/** The calendar day a value names, or null when it names none. */
const dayOf = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null)

const isAfter = (v: unknown, limit: string) => { const day = dayOf(v); return day !== null && day > limit }

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** The last day a hearing may be dated to stay on a demo with this date. */
export const lastHearingDay = (cutoff: string) => addDays(cutoff, DEMO_HEARING_WINDOW_DAYS)

/** The rows dated on or before `limit`, in the order given. Anything that is not a list is returned as it is. */
function keep(list: unknown, dateOf: (row: Row) => unknown, limit: string): unknown {
  return Array.isArray(list) ? list.filter(row => !isAfter(dateOf(row as Row), limit)) : list
}

/** Newest first, as the queue consumer picks a bill's latest text: by date, then by the higher doc id. */
const newestFirst = (a: Row, b: Row) =>
  String(b.date ?? '').localeCompare(String(a.date ?? '')) || Number(b.docId) - Number(a.docId)

/** The newest of these text versions that central holds the document for (it sends a hash only for those). */
const newestStored = (texts: Row[]): Row | undefined =>
  [...texts].sort(newestFirst).find(t => typeof t.textHash === 'string' && t.textHash.length > 0)

/**
 * A bill, or one bill's rows in the export batch, as of the demo date. Only
 * the fields present are touched, so an answer keeps the shape central gave it.
 */
function cutBill(bill: Row, cutoff: string): Row {
  const out: Row = { ...bill }
  if ('actions' in bill) out.actions = keep(bill.actions, r => r.date, cutoff)
  if ('texts' in bill) out.texts = keep(bill.texts, r => r.date, cutoff)
  if ('votes' in bill) out.votes = keep(bill.votes, r => r.date, cutoff)
  // An amendment or supplement with no date of its own may have one central read from its title.
  if ('amendments' in bill) out.amendments = keep(bill.amendments, r => r.date ?? r.dateResolved, cutoff)
  if ('supplements' in bill) out.supplements = keep(bill.supplements, r => r.date ?? r.dateResolved, cutoff)
  if ('referrals' in bill) out.referrals = keep(bill.referrals, r => r.date, cutoff)
  if ('calendar' in bill) out.calendar = keep(bill.calendar, r => r.date, lastHearingDay(cutoff))

  // A referral that was cut may be the one that put the bill where it is pending now.
  if ('committee' in bill && Array.isArray(bill.referrals)) {
    const kept = out.referrals as Row[]
    if (kept.length < bill.referrals.length) {
      const last = kept[kept.length - 1]
      out.committee = last ? { committeeId: last.committeeId, name: last.name, chamber: last.chamber } : null
    }
  }

  // A provider's own fields. One shown as a date is cut like any other date. The rest have no date and
  // describe the bill as it is now, so a bill that has acted since the demo date shows none of them.
  const extras = bill.extras as { fields?: unknown } | null | undefined
  if (extras && Array.isArray(extras.fields)) {
    const actedSince = Array.isArray(bill.actions) && (out.actions as Row[]).length < bill.actions.length
    out.extras = {
      ...extras,
      fields: extras.fields.filter((f: Row) => (f.display === 'date' ? !isAfter(f.value, cutoff) : !actedSince)),
    }
  }

  // The last action, when it is one that was cut, becomes the last one kept.
  if (isAfter(bill.lastActionDate, cutoff)) {
    const kept = Array.isArray(out.actions) ? out.actions as Row[] : []
    const last = kept[kept.length - 1]
    out.lastAction = last?.description ?? null
    out.lastActionDate = last?.date ?? null
  }

  // The hash names central's newest stored text. When that text was cut, it names the newest one kept.
  if (Array.isArray(bill.texts) && typeof bill.textHash === 'string') {
    const kept = out.texts as Row[]
    const cutText = (bill.texts as Row[]).some(t => t.textHash === bill.textHash && !kept.includes(t))
    if (cutText && !kept.some(t => t.textHash === bill.textHash)) {
      const asOf = newestStored(kept)
      out.textHash = asOf?.textHash ?? null
      if (!asOf && 'textR2Key' in bill) out.textR2Key = null
    }
  }
  return out
}

function cutBody(cut: Cut, body: unknown, cutoff: string): unknown {
  if (cut === 'hearings') return keep(body, r => r.date, lastHearingDay(cutoff))
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const row = body as Row
  if (cut === 'bill') return cutBill(row, cutoff)
  if (cut === 'changes') return { ...row, changes: keep(row.changes, r => r.detectedAt, cutoff) }
  if (cut === 'bodyEvents') return { ...row, events: keep(row.events, r => r.date, lastHearingDay(cutoff)) }
  if (cut === 'richBatch' && row.byId && typeof row.byId === 'object') {
    return { ...row, byId: Object.fromEntries(Object.entries(row.byId as Record<string, Row>).map(([id, rich]) => [id, cutBill(rich, cutoff)])) }
  }
  return body
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Base64 of these bytes, built in chunks so a large document does not overflow the call stack. */
function toBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/** What central answers when a bill has no text to serve. */
const noText = () => jsonResponse({ error: 'no text available' }, 404)

/** The bill as of the demo date, or null when central does not answer with one. */
async function billAsOf(send: Send, id: string, cutoff: string): Promise<Row | null> {
  const res = await send(`/bills/${id}`)
  if (!res.ok) return null
  const bill = await res.json().catch(() => null) as Row | null
  return bill && typeof bill === 'object' ? cutBill(bill, cutoff) : null
}

const keptTexts = (bill: Row | null): Row[] => (bill && Array.isArray(bill.texts) ? bill.texts as Row[] : [])

/** One text version: served when the bill lists it on or before the demo date, and absent otherwise. */
async function textDocument(send: Send, path: string, init: RequestInit | undefined, cutoff: string): Promise<Response> {
  const [, id, , docId] = segmentsOf(path)
  const listed = keptTexts(await billAsOf(send, id, cutoff)).some(t => String(t.docId) === decodeURIComponent(docId))
  return listed ? send(path, init) : noText()
}

/**
 * The text the model reads. Central serves its newest stored text. When that
 * one is dated after the demo date, the newest stored one on or before it is
 * read instead, in the same shape, named by its own doc id and hash.
 */
async function textForModel(send: Send, path: string, init: RequestInit | undefined, cutoff: string): Promise<Response> {
  const res = await send(path, init)
  if (!res.ok) return res
  const served = await res.clone().json().catch(() => null) as Row | null
  const id = segmentsOf(path)[1]
  const texts = keptTexts(await billAsOf(send, id, cutoff))
  if (served?.docId != null && texts.some(t => String(t.docId) === String(served.docId))) return res
  const asOf = newestStored(texts)
  if (!asOf) return noText()
  const doc = await send(`/bills/${id}/text/${encodeURIComponent(String(asOf.docId))}`)
  if (!doc.ok) return noText()
  const named = { docId: String(asOf.docId), textHash: asOf.textHash }
  return (doc.headers.get('Content-Type') ?? '').includes('application/pdf')
    ? jsonResponse({ type: 'pdf', content: toBase64(new Uint8Array(await doc.arrayBuffer())), ...named })
    : jsonResponse({ type: 'html', content: await doc.text(), ...named })
}

/**
 * Ask central as a dated demo does: send the request, and cut the answer to
 * `cutoff` (a `YYYY-MM-DD` day) as CENTRAL_READS says for its path. An answer
 * that is not a success, or not JSON, is returned as central sent it.
 */
export async function fetchCentralAsOf(send: Send, path: string, init: RequestInit | undefined, cutoff: string): Promise<Response> {
  const method = (init?.method ?? 'GET').toUpperCase()
  const read = centralReadFor(method, path)
  if (!read) throw new Error(`centralFetch: no dated-demo decision for ${method} ${path.split('?')[0]}. Add it to CENTRAL_READS in lib/centralAsOf.ts.`)
  if (read.cut === 'none') return send(path, init)
  if (read.cut === 'textDocument') return textDocument(send, path, init, cutoff)
  if (read.cut === 'textForModel') return textForModel(send, path, init, cutoff)

  const res = await send(path, init)
  if (!res.ok) return res
  let body: unknown
  try {
    body = await res.clone().json()
  } catch {
    return res
  }
  const headers = new Headers(res.headers)
  headers.delete('Content-Length')
  headers.delete('Content-Encoding')
  return new Response(JSON.stringify(cutBody(read.cut, body, cutoff)), { status: res.status, headers })
}
