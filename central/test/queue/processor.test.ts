import { env } from 'cloudflare:test'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/d1'
import { eq } from 'drizzle-orm'
import * as schema from '../../src/db/schema'

// Mock the LegiScan API surface. The processor calls getBill at the top of
// processBill. We don't want real network calls.
// getBillText must be mocked too: it is the fallback when a state's own link
// won't yield the document, and the real one would hit api.legiscan.com (and
// burn a quota call) from the test suite.
vi.mock('../../src/providers/legiscan/client', async () => {
  const actual = await vi.importActual<typeof import('../../src/providers/legiscan/client')>('../../src/providers/legiscan/client')
  return { ...actual, getBill: vi.fn(), getBillText: vi.fn() }
})

// Mock text downloads — these go to state legislature sites and we don't
// need to hit those in tests. R2 writes still happen via the real binding.
const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

import { processIngestorQueue, validateTextPayload, ingestMeasure, isVersionAddressable } from '../../src/queue/processor'
import { startsWithPdfMagic } from '../../src/lib/storedPdf'
import { getProvider } from '../../src/providers'
import { limsBillId, limsDocId, limsSessionId } from '../../src/providers/lims/ids'
import * as legiscan from '../../src/providers/legiscan/client'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { resendBills } from '../../src/lib/resendBills'
import { tenantQueueBindingName } from '../../src/lib/tenantQueue'
import ilTooLargeRaw from '../fixtures/il/too-large-to-display.html?raw'
import govinfoBillXml from '../fixtures/govinfo/text/bill.xml?raw'

beforeEach(async () => {
  await clearDb()
  fetchMock.mockReset()
  // Default: text downloads succeed with empty html so r2_key gets stamped.
  fetchMock.mockResolvedValue(
    new Response('<html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    }),
  )
  vi.mocked(legiscan.getBill).mockReset()
})

// Helper: builds a complete CentralMeasure fixture with every child collection
// populated. We use this as the canonical "what getBill returns" payload.
function buildFixtureBill(overrides: Partial<any> = {}): any {
  return {
    bill_id: 9001,
    change_hash: 'hash-v1',
    session_id: 2154,
    state: 'WI',
    state_id: 50,
    bill_number: 'AB99',
    bill_type: 'B',
    bill_type_id: '1',
    body: 'A',
    body_id: 26,
    current_body: 'A',
    current_body_id: 26,
    title: 'Test bill',
    description: 'A test bill',
    status: 1,
    status_date: '2026-01-15',
    completed: 0,
    pending_committee_id: 0,
    url: 'https://legiscan.com/WI/bill/AB99/2025',
    state_link: 'https://docs.legis.wisconsin.gov/2025/proposals/ab99',
    session: { session_id: 2154, session_name: '2025-2026 Regular', year_start: 2025, year_end: 2026 },
    committee: { committee_id: 7001, chamber: 'A', chamber_id: 26, name: 'Elections' },
    referrals: [{ date: '2026-01-16', committee_id: 7001, chamber: 'A', chamber_id: 26, name: 'Elections' }],
    progress: [{ date: '2026-01-15', event: 1 }],
    sponsors: [
      { people_id: 5001, name: 'Sen Alpha', party: 'R', role: 'Senator', role_id: 2, district: '01', sponsor_type_id: 1, sponsor_order: 1 },
    ],
    history: [
      { date: '2026-01-15', action: 'Introduced', chamber: 'A', chamber_id: 26, importance: 1 },
    ],
    sasts: [{ type_id: 1, type: 'Same As', sast_bill_number: 'SB99', sast_bill_id: 9002 }],
    subjects: [{ subject_id: 100, subject_name: 'Elections' }],
    votes: [
      { roll_call_id: 800001, date: '2026-03-01', desc: 'Final passage', yea: 60, nay: 40, nv: 0, absent: 0, total: 100, passed: 1, chamber: 'A', chamber_id: 26, url: 'https://legiscan.com/rc/1', state_link: 'https://docs.legis.wi.gov/rc/1' },
    ],
    texts: [
      { doc_id: 1000, date: '2026-01-15', type: 'Introduced', type_id: 1, mime: 'text/html', mime_id: 1, url: 'u', state_link: 'https://docs.legis.wi.gov/ab99.html', text_size: 1024, text_hash: 'th', alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '' },
    ],
    calendar: [
      { type_id: 1, event_hash: 'ev1', type: 'Hearing', date: '2026-02-10', time: '10:00', location: 'Room 412', description: 'Public hearing' },
    ],
    amendments: [
      { amendment_id: 600001, adopted: 0, chamber: 'A', date: '2026-02-15', title: 'Amendment 1', description: 'first amendment', mime: 'application/pdf', url: 'au', state_link: 'asl', amendment_size: 500, amendment_hash: 'ah' },
    ],
    supplements: [
      { supplement_id: 700001, date: '2026-02-20', type_id: 1, type: 'Fiscal Note', title: 'Fiscal Note', description: 'AB99 estimate', mime: 'application/pdf', mime_id: 2, url: 'su', state_link: 'sl', supplement_size: 1000, supplement_hash: 'sh' },
    ],
    ...overrides,
  }
}

// Build a mock MessageBatch that processIngestorQueue can iterate.
// The processor calls message.ack() on success; we need a mock that won't throw.
function makeBatch(billId: number, overrides: Record<string, unknown> = {}): MessageBatch<any> {
  const ack = vi.fn()
  const retry = vi.fn()
  return {
    messages: [
      {
        body: { billId, ...overrides },
        ack,
        retry,
        id: 'msg-1',
        timestamp: new Date(),
        attempts: 1,
      },
    ],
    queue: 'central-legiscan-ingestor',
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  } as unknown as MessageBatch<any>
}

function makeEnv() {
  const ingestorSend = vi.fn().mockResolvedValue(undefined)
  const ingestorSendBatch = vi.fn().mockResolvedValue(undefined)
  return {
    ...(env as any),
    INGESTOR_QUEUE: { send: ingestorSend, sendBatch: ingestorSendBatch },
    LEGISCAN_API_KEY: 'test-key',
  }
}

describe('processBill: unified ingest path (post-F3 invariant)', () => {
  // This test exists to catch the §A1 regression: when an existing bill is
  // re-ingested with the SAME change_hash, the ingestor used to take a
  // "fast path" that wrote texts/supplements/amendments but NOT
  // history/sponsors/subjects/calendar/sasts/referrals/roll_calls. After
  // collapsing the paths, every getBill response must write every child
  // collection regardless of hash match.
  it('writes every child collection even when change_hash matches existing row', async () => {
    const db = drizzle(env.DB, { schema })
    // Seed a session and a bill with the SAME change_hash that getBill will return.
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values({
      billId: 9001, changeHash: 'hash-v1',
      sessionId: 2154, state: 'WI', stateId: 50,
      billNumber: 'AB99', title: 'Test bill', status: 1,
    })

    const fixture = buildFixtureBill()
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    const batch = makeBatch(9001)
    await processIngestorQueue(batch, makeEnv(), db)

    // §A1 invariant: every child table has the expected rows.
    const historyRows = await db.select().from(schema.billHistory).where(eq(schema.billHistory.billId, 9001)).all()
    expect(historyRows.length, 'bill_history must be written').toBeGreaterThan(0)

    const sponsorRows = await db.select().from(schema.billSponsors).where(eq(schema.billSponsors.billId, 9001)).all()
    expect(sponsorRows.length, 'bill_sponsors must be written').toBeGreaterThan(0)

    const subjectRows = await db.select().from(schema.billSubjects).where(eq(schema.billSubjects.billId, 9001)).all()
    expect(subjectRows.length, 'bill_subjects must be written').toBeGreaterThan(0)

    const sastRows = await db.select().from(schema.billSasts).where(eq(schema.billSasts.billId, 9001)).all()
    expect(sastRows.length, 'bill_sasts must be written').toBeGreaterThan(0)

    const calendarRows = await db.select().from(schema.billCalendar).where(eq(schema.billCalendar.billId, 9001)).all()
    expect(calendarRows.length, 'bill_calendar must be written').toBeGreaterThan(0)

    const referralRows = await db.select().from(schema.billReferrals).where(eq(schema.billReferrals.billId, 9001)).all()
    expect(referralRows.length, 'bill_referrals must be written').toBeGreaterThan(0)

    const supplementRows = await db.select().from(schema.billSupplements).where(eq(schema.billSupplements.billId, 9001)).all()
    expect(supplementRows.length, 'bill_supplements must be written').toBeGreaterThan(0)

    const amendmentRows = await db.select().from(schema.billAmendments).where(eq(schema.billAmendments.billId, 9001)).all()
    expect(amendmentRows.length, 'bill_amendments must be written').toBeGreaterThan(0)

    const textRows = await db.select().from(schema.billTexts).where(eq(schema.billTexts.billId, 9001)).all()
    expect(textRows.length, 'bill_texts must be written').toBeGreaterThan(0)

    // §B4 invariant: roll_calls must be written (new in this PR).
    const rollCallRows = await db.select().from(schema.rollCalls).where(eq(schema.rollCalls.billId, 9001)).all()
    expect(rollCallRows.length, 'roll_calls must be written').toBeGreaterThan(0)
  })

  it('upserts a people row from the getBill sponsor payload so names resolve without bulk seeding', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    // No people row pre-seeded — the WI case. The sponsor name lives in the
    // getBill payload; ingest must persist it into `people` so the read-time
    // join in routes/bills resolves a name instead of falling back to the id.
    const fixture = buildFixtureBill()
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const person = await db.select().from(schema.people).where(eq(schema.people.peopleId, 5001)).get()
    expect(person, 'people row must be created from the sponsor payload').toBeDefined()
    expect(person?.name).toBe('Sen Alpha')
    expect(person?.party).toBe('R')
    expect(person?.role).toBe('Senator')
    expect(person?.district).toBe('01')
  })

  it('does not clobber an existing people row bio_json on re-ingest', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    // A richly-seeded person (e.g. from a bulk dataset) already exists with bio_json.
    await db.insert(schema.people).values({
      peopleId: 5001, name: 'Senator Alpha Beta', party: 'R', role: 'Senator',
      bioJson: JSON.stringify({ social: { biography: 'https://ballotpedia.org/Alpha_Beta' } }),
    })

    const fixture = buildFixtureBill()
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const person = await db.select().from(schema.people).where(eq(schema.people.peopleId, 5001)).get()
    expect(person?.bioJson, 'bio_json must be preserved across re-ingest').toContain('ballotpedia.org')
    // Display fields still refresh from the latest payload.
    expect(person?.name).toBe('Sen Alpha')
  })

  it('writes bill_change_log rows when title changes between ingests', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values({
      billId: 9001, changeHash: 'hash-v0',
      sessionId: 2154, state: 'WI', stateId: 50,
      billNumber: 'AB99', title: 'Original title', status: 1,
    })

    const fixture = buildFixtureBill({ change_hash: 'hash-v1', title: 'Updated title' })
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    const batch = makeBatch(9001)
    await processIngestorQueue(batch, makeEnv(), db)

    const changeLogRows = await db.select().from(schema.billChangeLog).where(eq(schema.billChangeLog.billId, 9001)).all()
    const titleChanges = changeLogRows.filter(c => c.changeType === 'title_changed')
    expect(titleChanges.length).toBe(1)
    expect(titleChanges[0].oldValue).toBe('Original title')
    expect(titleChanges[0].newValue).toBe('Updated title')
  })

  it('writes nothing to bill_change_log when metadata is unchanged', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    const fixture = buildFixtureBill()
    // Seed bill exactly matching the fixture's title/description/status — change detection
    // for these three fields should see no diff.
    await db.insert(schema.bills).values({
      billId: fixture.bill_id, changeHash: fixture.change_hash,
      sessionId: fixture.session_id, state: fixture.state, stateId: fixture.state_id,
      billNumber: fixture.bill_number, title: fixture.title, description: fixture.description,
      status: fixture.status,
    })

    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    const batch = makeBatch(fixture.bill_id)
    await processIngestorQueue(batch, makeEnv(), db)

    const changeLogRows = await db.select().from(schema.billChangeLog).where(eq(schema.billChangeLog.billId, fixture.bill_id)).all()
    const metadataChanges = changeLogRows.filter(c =>
      c.changeType === 'status_change' || c.changeType === 'title_changed' || c.changeType === 'description_changed'
    )
    expect(metadataChanges.length).toBe(0)
  })

  it('writes all child rows for a brand-new bill (existingBillRow is null)', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    // Note: no bills row pre-seeded. The processor must create it from the
    // getBill response and still write all child rows.

    const fixture = buildFixtureBill()
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    const batch = makeBatch(9001)
    await processIngestorQueue(batch, makeEnv(), db)

    const billRow = await db.select().from(schema.bills).where(eq(schema.bills.billId, 9001)).get()
    expect(billRow).toBeDefined()
    expect(billRow?.title).toBe('Test bill')

    const historyRows = await db.select().from(schema.billHistory).where(eq(schema.billHistory.billId, 9001)).all()
    expect(historyRows.length).toBe(1)
    const rollCallRows = await db.select().from(schema.rollCalls).where(eq(schema.rollCalls.billId, 9001)).all()
    expect(rollCallRows.length).toBe(1)
  })

  it('silently accepts messages still carrying forceFullIngest (queue in-flight during deploy)', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })

    const fixture = buildFixtureBill()
    vi.mocked(legiscan.getBill).mockResolvedValue(fixture)

    const batch = makeBatch(9001, { forceFullIngest: true } as any)
    await processIngestorQueue(batch, makeEnv(), db)

    // The processor should have ack'd, not retried — the extra field is silently ignored.
    expect(batch.messages[0].ack).toHaveBeenCalled()
    expect(batch.messages[0].retry).not.toHaveBeenCalled()

    const billRow = await db.select().from(schema.bills).where(eq(schema.bills.billId, 9001)).get()
    expect(billRow).toBeDefined()
    // Child writes also happened — the field didn't divert control flow somewhere weird.
    const historyRows = await db.select().from(schema.billHistory).where(eq(schema.billHistory.billId, 9001)).all()
    expect(historyRows.length).toBe(1)
  })
})

// ── Bill-text fetch hardening ───────────────────────────────────────────────
//
// Indiana's iga.in.gov answers non-browser clients with its JavaScript app
// shell — HTTP 200, content-type text/html, ~691 bytes — even for a URL ending
// in .pdf. That payload was stored as the document, so all 40 Indiana keyword
// bills failed AI with "The document has no pages" while looking, in the
// database, exactly like bills that had never been processed.

const IN_APP_SHELL =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"/>'
  + '<title>Indiana General Assembly</title></head>'
  + '<body>You need to enable JavaScript to run this app.</body></html>'

/** Minimal byte string that passes a %PDF- magic check. */
const REAL_PDF = '%PDF-1.7\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n'

function abuf(s: string): ArrayBuffer {
  return new TextEncoder().encode(s).buffer as ArrayBuffer
}

function toBase64(s: string): string {
  let out = ''
  for (const b of new TextEncoder().encode(s)) out += String.fromCharCode(b)
  return btoa(out)
}

/**
 * Hex MD5 of a byte buffer, so a fixture can declare the hash LegiScan would
 * publish for the exact bytes the mock returns instead of a magic literal.
 */
async function md5Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('MD5', bytes as unknown as ArrayBuffer)
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('')
}

describe('the change log and identical companions', () => {
  type Sast = { typeId: number; type: string; number: string; id: number }

  // A bill already in central, with `before` as its stored relationships,
  // re-ingested with `after`. Returns the companion rows of its change log.
  async function reingest(state: string, before: Sast[], after: Sast[]) {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state, stateId: 50, yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values({
      billId: 9001, changeHash: 'hash-v0', sessionId: 2154, state, stateId: 50, billNumber: 'AB99', title: 'Test bill', status: 1,
    })
    for (const s of before) {
      await db.insert(schema.billSasts).values({ id: crypto.randomUUID(), billId: 9001, typeId: s.typeId, type: s.type, sastBillNumber: s.number, sastBillId: s.id })
    }
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({
      change_hash: 'hash-v1', state,
      sasts: after.map(s => ({ type_id: s.typeId, type: s.type, sast_bill_number: s.number, sast_bill_id: s.id })),
    }))
    await processIngestorQueue(makeBatch(9001), makeEnv(), db)
    const rows = await db.select().from(schema.billChangeLog).where(eq(schema.billChangeLog.billId, 9001)).all()
    return rows.filter(r => r.changeType.startsWith('companion_'))
  }

  const sameAs: Sast = { typeId: 1, type: 'Same As', number: 'SB99', id: 9002 }
  const other: Sast = { typeId: 1, type: 'Same As', number: 'SB100', id: 9003 }
  const summary = (rows: { changeType: string; oldValue: string | null; newValue: string | null }[]) =>
    rows.map(r => [r.changeType, r.oldValue ?? r.newValue])

  it('records a bill gaining an identical companion', async () => {
    const rows = await reingest('NJ', [], [sameAs])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ changeType: 'companion_added', oldValue: null, newValue: 'SB99', detail: 'Same As' })
  })

  it('records a bill losing an identical companion', async () => {
    const rows = await reingest('NJ', [sameAs], [])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ changeType: 'companion_removed', oldValue: 'SB99', newValue: null, detail: 'Same As' })
  })

  it('records a swap as one loss and one gain', async () => {
    const rows = await reingest('NJ', [sameAs], [other])
    expect(summary(rows).sort()).toEqual([['companion_added', 'SB100'], ['companion_removed', 'SB99']])
  })

  it('reports only the companion that is new when another is unchanged', async () => {
    const rows = await reingest('NJ', [sameAs], [sameAs, other])
    expect(summary(rows)).toEqual([['companion_added', 'SB100']])
  })

  it('leaves out relationships that aren\'t identical', async () => {
    const similar: Sast = { typeId: 2, type: 'Similar To', number: 'SB5', id: 9004 }
    const rows = await reingest('TX', [], [similar, other])
    expect(summary(rows)).toEqual([['companion_added', 'SB100']])
  })

  it('leaves out a loss that wasn\'t identical', async () => {
    const similar: Sast = { typeId: 2, type: 'Similar To', number: 'SB5', id: 9004 }
    const rows = await reingest('TX', [similar, sameAs], [])
    expect(summary(rows)).toEqual([['companion_removed', 'SB99']])
  })

  it('leaves out Michigan\'s "Same As", which is a package, and keeps its identical cross-files', async () => {
    const crossfiled: Sast = { typeId: 5, type: 'Crossfiled', number: 'SB0007', id: 9005 }
    const rows = await reingest('MI', [], [sameAs, crossfiled])
    expect(summary(rows)).toEqual([['companion_added', 'SB0007']])
  })

  it('records a relationship whose label moves to an identical one as a gain', async () => {
    const similar: Sast = { typeId: 2, type: 'Similar To', number: 'SB99', id: 9002 }
    const rows = await reingest('NJ', [similar], [sameAs])
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ changeType: 'companion_added', newValue: 'SB99' })
  })
})

describe('validateTextPayload', () => {
  it('rejects an HTML app shell served under a PDF mime', () => {
    // The exact Indiana failure.
    expect(validateTextPayload(abuf(IN_APP_SHELL), 'application/pdf', 180826))
      .toMatch(/expected a PDF/)
  })

  it('accepts real PDF bytes', () => {
    expect(validateTextPayload(abuf(REAL_PDF), 'application/pdf', null)).toBeNull()
  })

  it('rejects a PDF-mime body that is shorter than the magic, or has it only after a byte order mark or whitespace', () => {
    for (const body of ['%PDF', '%', '\ufeff%PDF-1.7', ' %PDF-1.7', '%pdf-1.7']) {
      expect(validateTextPayload(abuf(body), 'application/pdf', null), JSON.stringify(body)).toMatch(/expected a PDF/)
    }
  })

  it('accepts a PDF-mime body that is exactly the magic', () => {
    expect(validateTextPayload(abuf('%PDF-'), 'application/pdf', null)).toBeNull()
  })

  it('agrees with the byte check the serving routes make, for every body in a shared list', () => {
    for (const body of ['%PDF-1.7', '%PDF-', '%PDF', '', '<html>', '%pdf-1', ' %PDF-1']) {
      const bytes = Uint8Array.from(body, ch => ch.charCodeAt(0))
      const accepted = body.length > 0 && validateTextPayload(bytes.buffer as ArrayBuffer, 'application/pdf', null) === null
      expect(accepted, JSON.stringify(body)).toBe(startsWithPdfMagic(bytes))
    }
  })

  it('rejects an empty body', () => {
    expect(validateTextPayload(new ArrayBuffer(0), 'text/html', null)).toMatch(/empty/)
  })

  it('rejects an HTML body far smaller than the declared size', () => {
    // Catches the same substitution for HTML documents, where there is no magic
    // number to check.
    expect(validateTextPayload(abuf('<html>blocked</html>'), 'text/html', 200000))
      .toMatch(/far smaller/)
  })

  it('ignores the size ratio when the declared size is small', () => {
    // Short documents legitimately vary in size, so the ratio only carries
    // signal once the declared size is big enough to be a real document.
    expect(validateTextPayload(abuf('<html></html>'), 'text/html', 1024)).toBeNull()
  })

  it('accepts an HTML document of roughly the declared size', () => {
    const doc = '<html>' + 'x'.repeat(20000) + '</html>'
    expect(validateTextPayload(abuf(doc), 'text/html', 20000)).toBeNull()
  })

  // Illinois serves this page in place of any bill above a size threshold. At
  // ~64KB it is a plausible size for a bill, so with the declared size near its
  // own length the ratio check above cannot see it.
  it("rejects Illinois's too-large-to-display page even when its size looks plausible", () => {
    const page = abuf(ilTooLargeRaw)
    expect(page.byteLength).toBeGreaterThan(50_000)
    expect(validateTextPayload(page, 'text/html', page.byteLength)).toMatch(/too large/i)
    expect(validateTextPayload(page, 'text/html', null)).toMatch(/too large/i)
  })

  it('accepts a document that merely uses the words "too large"', () => {
    const doc = '<html><body>Any sum too large for the fund to absorb shall lapse.</body></html>'
    expect(validateTextPayload(abuf(doc), 'text/html', null)).toBeNull()
  })
})

describe('downloadTextToR2: bot-wall handling', () => {
  const pdfText = {
    doc_id: 1000, date: '2026-01-15', type: 'Introduced', type_id: 1,
    mime: 'application/pdf', mime_id: 2, url: 'u',
    state_link: 'https://iga.in.gov/pdf-documents/124/2026/house/bills/HB1022/HB1022.01.INTR.pdf',
    text_size: 180826, text_hash: 'th',
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  }

  it('falls back to getBillText when the state link returns an app shell', async () => {
    const db = drizzle(env.DB, { schema })
    // The recovered document is now hash-verified against the row's text_hash,
    // so the fixture must declare the MD5 of the exact bytes the mock returns.
    const realHash = await md5Hex(new TextEncoder().encode(REAL_PDF))
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({
      texts: [{ ...pdfText, text_hash: realHash }],
    }))
    // The state site: 200 OK, but HTML instead of the PDF.
    fetchMock.mockResolvedValue(new Response(IN_APP_SHELL, {
      status: 200, headers: { 'content-type': 'text/html' },
    }))
    vi.mocked(legiscan.getBillText).mockResolvedValue({
      doc_id: 1000, bill_id: 9001, date: '2026-01-15', type: 'Introduced', type_id: 1,
      mime: 'application/pdf', mime_id: 2, text_size: REAL_PDF.length, text_hash: realHash,
      doc: toBase64(REAL_PDF),
    } as any)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 1000)).get()
    expect(legiscan.getBillText).toHaveBeenCalledWith(1000, 'test-key', expect.any(Function))
    expect(row!.r2Key, 'the fallback document should be stored').toBeTruthy()
    expect(row!.fetchError, 'a recovered fetch is not a failure').toBeNull()
  })

  it('records fetch_error and no r2_key when both sources fail', async () => {
    const db = drizzle(env.DB, { schema })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [pdfText] }))
    fetchMock.mockResolvedValue(new Response(IN_APP_SHELL, {
      status: 200, headers: { 'content-type': 'text/html' },
    }))
    vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('LegiScan HTTP 403'))

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 1000)).get()
    // Storing nothing is deliberate: an r2_key here would be sticky, because the
    // download path only retries texts WHERE r2_key IS NULL.
    expect(row!.r2Key).toBeNull()
    expect(row!.fetchError).toMatch(/expected a PDF/)
    expect(row!.fetchError).toMatch(/403/)
    expect(row!.fetchAttemptedAt).toBeTruthy()
  })
})

describe('downloadTextToR2: Illinois too-large-to-display page', () => {
  const realDoc = '<html><body>' + 'Be it enacted by the People of the State of Illinois. '.repeat(40) + '</body></html>'
  const ilText = (textHash: string) => ({
    doc_id: 1100, date: '2025-05-31', type: 'Enrolled', type_id: 5,
    mime: 'text/html', mime_id: 1, url: 'u',
    state_link: 'https://www.ilga.gov/Legislation/BillStatus/FullText?LegDocId=202504&DocName=10400SB2510lv&DocNum=2510&DocTypeID=SB&GAID=18&SessionID=114',
    // Declared size near the page's own length: the size ratio must not be what catches it.
    text_size: ilTooLargeRaw.length, text_hash: textHash,
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  })
  const legiscanCopy = (body: string, hash: string) => ({
    doc_id: 1100, bill_id: 9001, date: '2025-05-31', type: 'Enrolled', type_id: 5,
    mime: 'text/html', mime_id: 1, text_size: body.length, text_hash: hash,
    doc: toBase64(body),
  } as any)

  beforeEach(() => {
    fetchMock.mockResolvedValue(new Response(ilTooLargeRaw, {
      status: 200, headers: { 'content-type': 'text/html; charset=utf-8' },
    }))
    vi.mocked(legiscan.getBillText).mockReset()
  })

  it('stores the hash-verified LegiScan copy instead of the interstitial', async () => {
    const db = drizzle(env.DB, { schema })
    const realHash = await md5Hex(new TextEncoder().encode(realDoc))
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [ilText(realHash)] }))
    vi.mocked(legiscan.getBillText).mockResolvedValue(legiscanCopy(realDoc, realHash))

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 1100)).get()
    expect(legiscan.getBillText, 'the interstitial must trigger the LegiScan fetch')
      .toHaveBeenCalledWith(1100, 'test-key', expect.any(Function))
    expect(row!.r2Key).toBeTruthy()
    expect(row!.fetchError).toBeNull()
    const stored = await env.BILLS_BUCKET.get(row!.r2Key!)
    expect(await stored!.text(), 'the stored object must be the real document').toBe(realDoc)
  })

  it('stores nothing when the LegiScan copy fails its hash check', async () => {
    const db = drizzle(env.DB, { schema })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [ilText('0'.repeat(32))] }))
    vi.mocked(legiscan.getBillText).mockResolvedValue(legiscanCopy(realDoc, '0'.repeat(32)))

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 1100)).get()
    expect(row!.r2Key, 'neither the interstitial nor an unverified copy may be stored').toBeNull()
    expect(row!.fetchError).toMatch(/too large/i)
    expect(row!.fetchError).toMatch(/hash mismatch/)
  })

  it('stores nothing when the LegiScan fetch fails too', async () => {
    const db = drizzle(env.DB, { schema })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [ilText('th')] }))
    vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('LegiScan HTTP 403'))

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 1100)).get()
    expect(row!.r2Key).toBeNull()
    expect(row!.fetchError).toMatch(/too large/i)
  })
})

describe('per-member votes', () => {
  it("replaces a roll call's earlier vote rows, ids and unresolved members included", async () => {
    const db = drizzle(env.DB, { schema })
    // Rows as the contributor's batched insert wrote them in production: random
    // ids, and a null person for a member LIMS couldn't resolve.
    await db.insert(schema.rollCallVotes).values([
      { id: crypto.randomUUID(), rollCallId: 778, peopleId: 5000, voteId: 1, voteText: 'Yea' },
      { id: crypto.randomUUID(), rollCallId: 778, peopleId: null, voteId: 2, voteText: 'Nay' },
    ])
    const bill = buildFixtureBill({
      votes: [{ roll_call_id: 778, date: '2026-02-03', desc: 'Passed', yea: 1, nay: 1, nv: 1, absent: 0, total: 3, passed: 1,
        chamber: 'H', chamber_id: 1, url: '', state_link: '', member_votes: [
          { people_id: 5000, vote_id: 1, vote_text: 'Yea' },
          { people_id: 5001, vote_id: 2, vote_text: 'Nay' },
          { people_id: null, vote_id: 3, vote_text: 'NV' },
        ] }],
    })

    await ingestMeasure(bill, getProvider('lims'), makeEnv(), db, { forceMetadata: false, forceAI: false, interactive: false })

    const rows = await db.select().from(schema.rollCallVotes).where(eq(schema.rollCallVotes.rollCallId, 778)).all()
    expect(rows.map(r => r.id).sort()).toEqual(['778-5000', '778-5001'])
    expect(rows.some(r => r.peopleId === null)).toBe(false)
  })

  it('writes every member vote of a large roll call, replacing the previous set', async () => {
    const db = drizzle(env.DB, { schema })
    const memberVotes = (n: number) => Array.from({ length: n }, (_, i) => ({ people_id: 5000 + i, vote_id: i % 2 ? 1 : 2, vote_text: i % 2 ? 'Yea' : 'Nay' }))
    const bill = (n: number) => buildFixtureBill({
      votes: [{ roll_call_id: 777, date: '2026-02-03', desc: 'Passed', yea: 0, nay: 0, nv: 0, absent: 0, total: n, passed: 1,
        chamber: 'H', chamber_id: 1, url: '', state_link: '', member_votes: memberVotes(n) }],
    })
    const opts = { forceMetadata: false, forceAI: false, interactive: false }
    const count = async () => (await db.select().from(schema.rollCallVotes).where(eq(schema.rollCallVotes.rollCallId, 777)).all()).length

    await ingestMeasure(bill(250), getProvider('legiscan'), makeEnv(), db, opts)
    expect(await count()).toBe(250)
    await ingestMeasure(bill(40), getProvider('legiscan'), makeEnv(), db, opts)
    expect(await count()).toBe(40)
  })
})

describe('LIMS ids never reach LegiScan', () => {
  const LIMS_BILL = limsBillId('B26-0400')!
  const limsPdf = {
    doc_id: limsDocId(224385), date: '2025-10-06', type: 'Introduction', type_id: 1,
    mime: 'application/pdf', mime_id: 2, url: '',
    state_link: 'https://lims.dccouncil.gov/downloads/LIMS/60460/Introduction/B26-0400-Introduction.pdf?Id=224385',
    text_size: 0, text_hash: '',
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  }
  const limsBill = () => buildFixtureBill({
    bill_id: LIMS_BILL, session_id: limsSessionId(26), state: 'DC', bill_number: 'B26-0400',
    texts: [limsPdf], votes: [], amendments: [], supplements: [], sasts: [],
  })
  const ingestOpts = { forceMetadata: false, forceAI: false, interactive: false }

  it('does not call getBill for a LIMS bill whose stored record is missing, and retries the message', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values({
      billId: LIMS_BILL, changeHash: '', sessionId: limsSessionId(26), state: 'DC', stateId: 51,
      billNumber: 'B26-0400', title: 'B26-0400', provider: 'lims',
    })
    const batch = makeBatch(LIMS_BILL)

    await processIngestorQueue(batch, makeEnv(), db)

    expect(legiscan.getBill).not.toHaveBeenCalled()
    expect(batch.messages[0].retry).toHaveBeenCalled()
    expect(batch.messages[0].ack).not.toHaveBeenCalled()
  })

  it('skips the getBillText fallback for a LIMS bill', async () => {
    const db = drizzle(env.DB, { schema })
    vi.mocked(legiscan.getBillText).mockClear()
    fetchMock.mockResolvedValue(new Response(IN_APP_SHELL, {
      status: 200, headers: { 'content-type': 'text/html' },
    }))

    await ingestMeasure(limsBill(), getProvider('lims'), makeEnv(), db, ingestOpts)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, limsPdf.doc_id)).get()
    expect(legiscan.getBillText).not.toHaveBeenCalled()
    expect(row!.r2Key).toBeNull()
    expect(row!.fetchError).toMatch(/expected a PDF/)
  })

  it('skips the getBillText fallback on a skipFetch re-download of a LIMS bill', async () => {
    const db = drizzle(env.DB, { schema })
    fetchMock.mockResolvedValue(new Response(IN_APP_SHELL, {
      status: 200, headers: { 'content-type': 'text/html' },
    }))
    await ingestMeasure(limsBill(), getProvider('lims'), makeEnv(), db, ingestOpts)
    vi.mocked(legiscan.getBillText).mockClear()

    await processIngestorQueue(makeBatch(LIMS_BILL, { skipFetch: true }), makeEnv(), db)

    expect(legiscan.getBill).not.toHaveBeenCalled()
    expect(legiscan.getBillText).not.toHaveBeenCalled()
  })

  it('stores a LIMS document fetched directly', async () => {
    const db = drizzle(env.DB, { schema })
    fetchMock.mockResolvedValue(new Response(REAL_PDF, {
      status: 200, headers: { 'content-type': 'application/pdf' },
    }))

    await ingestMeasure(limsBill(), getProvider('lims'), makeEnv(), db, ingestOpts)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, limsPdf.doc_id)).get()
    expect(row!.r2Key).toBe(`bills/legiscan-${LIMS_BILL}/texts/${limsPdf.doc_id}.pdf`)
    expect(row!.fetchError).toBeNull()
  })
})

describe('bill type on re-ingest', () => {
  it('replaces the masterlist default with the type getBill reports', async () => {
    const db = drizzle(env.DB, { schema })
    // A masterlist-first stub: no type, so the column default 'B'.
    await db.insert(schema.bills).values({ billId: 9001, changeHash: 'old', sessionId: 2154, state: 'WI', stateId: 50, billNumber: 'AR9', title: 't' } as any)
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ bill_type: 'R', bill_type_id: '2', bill_number: 'AR9' }))
    await processIngestorQueue(makeBatch(9001), makeEnv(), db)
    const row = await db.select().from(schema.bills).where(eq(schema.bills.billId, 9001)).get()
    expect(row).toMatchObject({ billType: 'R', billTypeId: '2' })
  })
})

describe('isVersionAddressable', () => {
  it('rejects a URL whose version selector is a fragment', () => {
    expect(isVersionAddressable(
      'https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260AB2230#99INT'
    )).toBe(false)
  })

  it('accepts ordinary per-version URLs', () => {
    expect(isVersionAddressable('https://capitol.texas.gov/tlodocs/89R/billtext/html/HB00376I.htm')).toBe(true)
    expect(isVersionAddressable('https://pub.njleg.gov/Bills/2026/A0500/101_I1.HTM')).toBe(true)
    expect(isVersionAddressable('https://le.utah.gov/Session/2026/bills/amended/AV_HB0014.pdf')).toBe(true)
  })
})

describe('downloadTextToR2: fragment links', () => {
  const caText = {
    doc_id: 2000, date: '2026-04-23', type: 'Amended', type_id: 2,
    mime: 'text/html', mime_id: 1, url: 'u',
    state_link: 'https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260AB2230#96AMD',
    text_size: 20, text_hash: '5b9613dcf29261e0306544ad273b0efb',
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  }

  it('never fetches a fragment state_link, going straight to getBillText', async () => {
    const db = drizzle(env.DB, { schema })
    const doc = '<html>correct version</html>'
    const realHash = await md5Hex(new TextEncoder().encode(doc))
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({
      texts: [{ ...caText, text_hash: realHash }],
    }))
    fetchMock.mockClear()
    vi.mocked(legiscan.getBillText).mockResolvedValue({
      doc_id: 2000, bill_id: 9001, date: '2026-04-23', type: 'Amended', type_id: 2,
      mime: 'text/html', mime_id: 1, text_size: doc.length,
      text_hash: realHash,
      doc: toBase64(doc),
    } as any)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    expect(fetchMock, 'a fragment link must not be fetched at all').not.toHaveBeenCalled()
    expect(legiscan.getBillText).toHaveBeenCalledWith(2000, 'test-key', expect.any(Function))
    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 2000)).get()
    expect(row!.r2Key).toBeTruthy()
    expect(row!.fetchError).toBeNull()
  })

  it('stores a getBillText document whose bytes match text_hash', async () => {
    const db = drizzle(env.DB, { schema })
    const doc = '<html>the catalogued document</html>'
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({
      texts: [{ ...caText, text_hash: await md5Hex(new TextEncoder().encode(doc)) }],
    }))
    vi.mocked(legiscan.getBillText).mockResolvedValue({
      doc_id: 2000, bill_id: 9001, date: '2026-04-23', type: 'Amended', type_id: 2,
      mime: 'text/html', mime_id: 1, text_size: doc.length, text_hash: 'ignored', doc: toBase64(doc),
    } as any)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 2000)).get()
    expect(row!.r2Key).toBeTruthy()
    expect(row!.fetchError).toBeNull()
  })

  it('refuses a getBillText document whose bytes do not match text_hash', async () => {
    const db = drizzle(env.DB, { schema })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({
      texts: [{ ...caText, text_hash: '00000000000000000000000000000000' }],
    }))
    vi.mocked(legiscan.getBillText).mockResolvedValue({
      doc_id: 2000, bill_id: 9001, date: '2026-04-23', type: 'Amended', type_id: 2,
      mime: 'text/html', mime_id: 1, text_size: 10, text_hash: 'ignored',
      doc: toBase64('<html>something else entirely</html>'),
    } as any)

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 2000)).get()
    expect(row!.r2Key, 'a document that fails its hash must not be stored').toBeNull()
    expect(row!.fetchError).toMatch(/hash/i)
  })

  it('does NOT hash-verify a state_link result', async () => {
    // A live page never reproduces text_hash even when the version is right.
    // Verifying both sources would break every non-fragment fetch.
    const db = drizzle(env.DB, { schema })
    const txText = {
      ...caText, doc_id: 2001,
      state_link: 'https://capitol.texas.gov/tlodocs/89R/billtext/html/HB00376I.htm',
      text_hash: '00000000000000000000000000000000',
    }
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [txText] }))
    fetchMock.mockResolvedValue(new Response('<html>live page with a timestamp</html>', {
      status: 200, headers: { 'content-type': 'text/html' },
    }))

    await processIngestorQueue(makeBatch(9001), makeEnv(), db)

    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 2001)).get()
    expect(row!.r2Key, 'state_link results are stored without hash checking').toBeTruthy()
    expect(row!.fetchError).toBeNull()
  })
})

describe('forceTextRefetch', () => {
  const fragmentLink =
    'https://leginfo.legislature.ca.gov/faces/billTextClient.xhtml?bill_id=202520260AB2230#96AMD'
  const doc = '<html>the catalogued document</html>'

  async function seedStoredText(db: ReturnType<typeof drizzle>) {
    await db.insert(schema.billTexts).values({
      docId: 3000, billId: 9001,
      date: '2026-04-23', type: 'Amended', typeId: 2,
      mime: 'text/html', mimeId: 1,
      url: 'u', stateLink: fragmentLink,
      textSize: doc.length,
      textHash: await md5Hex(new TextEncoder().encode(doc)),
      r2Key: 'bills/legiscan-9001/texts/3000.html',
    })
    vi.mocked(legiscan.getBillText).mockReset()
    vi.mocked(legiscan.getBillText).mockResolvedValue({
      doc_id: 3000, bill_id: 9001, date: '2026-04-23', type: 'Amended', type_id: 2,
      mime: 'text/html', mime_id: 1, text_size: doc.length, text_hash: 'ignored',
      doc: toBase64(doc),
    } as any)
  }

  it('re-downloads a document that already has an r2_key', async () => {
    const db = drizzle(env.DB, { schema })
    await seedStoredText(db)

    await processIngestorQueue(
      makeBatch(9001, { skipFetch: true, forceTextRefetch: true }),
      makeEnv(),
      db,
    )

    expect(legiscan.getBillText, 'the flag must defeat the r2_key guard')
      .toHaveBeenCalledWith(3000, 'test-key', expect.any(Function))
    const row = await db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 3000)).get()
    expect(row!.r2Key).toBeTruthy()
    expect(row!.fetchError).toBeNull()
  })

  it('skips a document that already has an r2_key when the flag is absent', async () => {
    const db = drizzle(env.DB, { schema })
    await seedStoredText(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true }), makeEnv(), db)

    expect(legiscan.getBillText, 'a stored document is not re-fetched by default')
      .not.toHaveBeenCalled()
  })
})

// #1046: the missing-texts sweep queues a bill with the doc ids it picked, so
// a sibling text whose earlier download failed isn't tried (and its provider
// fallback paid for) again.
describe('skipFetch with docIds', () => {
  const FAILING = 'https://example.test/failing'
  const doc = (docId: number, extra: Record<string, unknown> = {}) => ({
    docId, billId: 9001, date: '2026-04-23', type: 'Introduced', typeId: 1,
    mime: 'text/html', mimeId: 1, url: 'u', stateLink: `${FAILING}/${docId}`, ...extra,
  })

  beforeEach(() => {
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response('gone', { status: 404 }))
    vi.mocked(legiscan.getBillText).mockReset()
    vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('provider copy unavailable'))
  })

  async function seedFailedAndNew(db: ReturnType<typeof drizzle>) {
    await db.insert(schema.billTexts).values([
      doc(4001, { fetchAttemptedAt: '2026-10-01 00:00:00', fetchError: 'state_link HTTP 404' }),
      doc(4002),
    ])
  }

  const fallbackDocs = () => vi.mocked(legiscan.getBillText).mock.calls.map(c => c[0])
  const fetchedLinks = () => fetchMock.mock.calls.map(c => String(c[0]))

  it('downloads only the texts the message names, leaving a failed sibling alone', async () => {
    const db = drizzle(env.DB, { schema })
    await seedFailedAndNew(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [4002] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4002`])
    expect(fallbackDocs(), 'the failed sibling must not cost a provider call').toEqual([4002])
  })

  it('still downloads every text with no r2_key when the message has no docIds', async () => {
    const db = drizzle(env.DB, { schema })
    await seedFailedAndNew(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true }), makeEnv(), db)

    expect(fetchedLinks().sort()).toEqual([`${FAILING}/4001`, `${FAILING}/4002`])
    expect(fallbackDocs().sort()).toEqual([4001, 4002])
  })

  it('does not re-download a named text that already has an r2_key', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.billTexts).values([
      doc(4001, { r2Key: 'bills/legiscan-9001/texts/4001.html' }),
      doc(4002),
    ])

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [4001, 4002] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4002`])
    expect(fallbackDocs()).toEqual([4002])
  })

  it('ignores a named doc id that belongs to another bill', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.billTexts).values([doc(4002), doc(4003, { billId: 9002 })])

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [4002, 4003] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4002`])
    expect(fallbackDocs(), 'the other bill\'s doc must not cost a provider call').toEqual([4002])
  })

  it('downloads nothing for an empty docIds list', async () => {
    const db = drizzle(env.DB, { schema })
    await seedFailedAndNew(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([])
  })

  // A bill a cutover moved holds the previous provider's texts until its first ingest (#1089). That ingest is
  // the one that downloads, so a skipFetch message for it becomes the ingest (cron/cutover.test.ts). Texts that
  // are the bill's own provider's are downloaded as always.
  const moved = (over: Record<string, unknown>) => ({
    billId: 9001, sessionId: 2154, state: 'WI', stateId: 50, billNumber: 'AB99', title: 'Moved bill',
    changeHash: 'h', status: 1, provider: 'legiscan', ...over,
  })

  it('still downloads the texts of a bill an undo moved back to the provider that wrote them', async () => {
    // After an undo a never-ingested bill has provider and carried_from both LegiScan: the texts are LegiScan's own.
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values(moved({ carriedFrom: 'legiscan' }))
    await seedFailedAndNew(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [4002] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4002`])
  })

  it('still downloads the texts of a bill whose first ingest wrote them and is waiting for a calendar', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.bills).values(moved({ provider: 'lims', carriedFrom: 'legiscan', carriedWaits: 1 }))
    await seedFailedAndNew(db)

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, docIds: [4002] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4002`])
  })

  it('re-downloads a named text that has an r2_key when forceTextRefetch is set', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.billTexts).values([
      doc(4001, { r2Key: 'bills/legiscan-9001/texts/4001.html' }),
      doc(4002, { r2Key: 'bills/legiscan-9001/texts/4002.html' }),
    ])

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true, docIds: [4001] }), makeEnv(), db)

    expect(fetchedLinks()).toEqual([`${FAILING}/4001`])
  })
})

// #364: the ingestor message's per-instance match provenance reaches each
// instance on its notification, and only that instance's.
describe('match provenance fan-out', () => {
  async function linkTwoTenants(db: ReturnType<typeof drizzle>) {
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    for (const tenantId of ['prov-a', 'prov-b']) {
      await db.insert(schema.tenants).values({ tenantId, name: tenantId, stateCoverage: '["WI"]', active: true })
      await db.insert(schema.billTenants).values({ billId: 9001, tenantId, matchType: 'keyword' })
    }
  }

  function envWithTenantQueues() {
    const a = { send: vi.fn().mockResolvedValue(undefined), sendBatch: vi.fn() }
    const b = { send: vi.fn().mockResolvedValue(undefined), sendBatch: vi.fn() }
    return { e: { ...makeEnv(), [tenantQueueBindingName('prov-a')]: a, [tenantQueueBindingName('prov-b')]: b }, a, b }
  }

  it('sends each instance its own declaration on the skip-fetch path', async () => {
    const db = drizzle(env.DB, { schema })
    await linkTwoTenants(db)
    const { e, a, b } = envWithTenantQueues()

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, matchProvenance: { 'prov-a': 'routine' } }), e, db)

    expect(a.send.mock.calls[0][0].matchProvenance).toBe('routine')
    expect(b.send.mock.calls[0][0].matchProvenance).toBeUndefined()
  })

  it('sends each instance its own declaration on the full ingest path', async () => {
    const db = drizzle(env.DB, { schema })
    await linkTwoTenants(db)
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill())
    const { e, a, b } = envWithTenantQueues()

    await processIngestorQueue(makeBatch(9001, { matchProvenance: { 'prov-a': 'bulk', 'prov-b': 'routine' } }), e, db)

    expect(a.send.mock.calls[0][0].matchProvenance).toBe('bulk')
    expect(b.send.mock.calls[0][0].matchProvenance).toBe('routine')
  })

  // Release 2 of the neutral handle rename (#305), central deploying first: of
  // two instances on one bill, the one whose binding reports neutral handles is
  // told `bill:<n>`, and the one that doesn't (an older release, or no binding)
  // keeps getting `legiscan:<n>`.
  it.each([
    ['an older release', { deliveryProbe: async () => ({ probe: null }) }],
    ['no CentralApi binding', undefined],
  ])('names the bill by the neutral handle to a capable instance and the legacy one to %s', async (_, older) => {
    const db = drizzle(env.DB, { schema })
    await linkTwoTenants(db)
    const { e, a, b } = envWithTenantQueues()
    const run = { ...e, TENANT_PROV_A: { capabilities: async () => ({ neutralHandles: true }) }, ...(older ? { TENANT_PROV_B: older } : {}) }

    await processIngestorQueue(makeBatch(9001, { skipFetch: true }), run, db)

    expect(a.send.mock.calls[0][0].billId).toBe('bill:9001')
    expect(b.send.mock.calls[0][0].billId).toBe('legiscan:9001')
  })
})


// A forced analysis is asked on behalf of an instance the bill matches (a
// promotion, a bulk seed). The bill's other linked instances still get the
// delivery, but not the force: on one the bill didn't match, a force runs the
// model on a bill nobody there tracks, or, while the bill has no text yet,
// records an attempt its AI heal retries to the cap and then reports as
// stalled for good.
describe('forced analysis fan-out', () => {
  async function linkTenants(db: ReturnType<typeof drizzle>, links: Record<string, 'keyword' | 'manual' | null>) {
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    const queues: Record<string, { send: ReturnType<typeof vi.fn>; sendBatch: ReturnType<typeof vi.fn> }> = {}
    const bindings: Record<string, unknown> = {}
    for (const [tenantId, matchType] of Object.entries(links)) {
      await db.insert(schema.tenants).values({ tenantId, name: tenantId, stateCoverage: '["WI"]', active: true })
      await db.insert(schema.billTenants).values({ billId: 9001, tenantId, matchType })
      queues[tenantId] = { send: vi.fn().mockResolvedValue(undefined), sendBatch: vi.fn() }
      bindings[tenantQueueBindingName(tenantId)] = queues[tenantId]
    }
    return { e: { ...makeEnv(), ...bindings }, queues }
  }
  const sentTo = (q: { send: ReturnType<typeof vi.fn> }) => q.send.mock.calls[0][0]

  it('rechecks old links on delayed delivery and resends, keeping manual picks', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { picked: 'manual', stub: null, older: 'keyword', included: 'keyword' })
    await db.insert(schema.bills).values({
      billId: 9001, sessionId: 2154, state: 'WI', stateId: 50,
      billNumber: 'AB99', title: 'Test', changeHash: 'h', status: 1,
    })
    await db.update(schema.tenants).set({ coverageStartYear: 2027 })
    await db.update(schema.tenants).set({ coverageStartYear: 2026 }).where(eq(schema.tenants.tenantId, 'included'))

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceAI: true }), e, db)
    expect(queues.picked.send).toHaveBeenCalledOnce()
    expect(queues.included.send).toHaveBeenCalledOnce()
    expect(queues.stub.send).not.toHaveBeenCalled()
    expect(queues.older.send).not.toHaveBeenCalled()
    expect((await resendBills(e, db, [9001])).queued).toEqual({ picked: 1, included: 1 })
    expect(await db.select().from(schema.billTenants)).toHaveLength(4)
  })

  it('forces the analysis only where the bill matches, on the skip-fetch path', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': null, 'prov-c': 'keyword' })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceAI: true }), e, db)

    expect(sentTo(queues['prov-a']).forceAI).toBe(true)
    expect(sentTo(queues['prov-b']).forceAI).toBe(false)
    expect(sentTo(queues['prov-c']).forceAI).toBe(true)
  })

  it('a force and its priority tier reach only the instance that asked, on both ingest paths', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': 'keyword', 'prov-c': null })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceAI: true, interactive: true, requester: 'prov-a' }), e, db)

    expect(sentTo(queues['prov-a']).forceAI).toBe(true)
    expect(sentTo(queues['prov-a']).interactive).toBe(true)
    for (const other of ['prov-b', 'prov-c']) {
      expect(sentTo(queues[other]).forceAI).toBe(false)
      expect(sentTo(queues[other]).interactive).toBeUndefined()
    }
  })

  it('the requester-only force also holds on the full ingest path', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': 'keyword' })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill())

    await processIngestorQueue(makeBatch(9001, { forceAI: true, interactive: true, requester: 'prov-b' }), e, db)

    expect(sentTo(queues['prov-b']).forceAI).toBe(true)
    expect(sentTo(queues['prov-b']).interactive).toBe(true)
    expect(sentTo(queues['prov-a']).forceAI).toBe(false)
    expect(sentTo(queues['prov-a']).interactive).toBeUndefined()
  })

  it('a force with no requester (an operator action) still reaches every instance the bill matches', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': 'keyword' })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceAI: true, interactive: true }), e, db)

    for (const t of ['prov-a', 'prov-b']) {
      expect(sentTo(queues[t]).forceAI).toBe(true)
      expect(sentTo(queues[t]).interactive).toBe(true)
    }
  })

  it('forces the analysis only where the bill matches, on the full ingest path', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': null })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill())

    await processIngestorQueue(makeBatch(9001, { forceAI: true }), e, db)

    expect(sentTo(queues['prov-a']).forceAI).toBe(true)
    expect(sentTo(queues['prov-b']).forceAI).toBe(false)
  })

  it('still delivers the bill, with its null match type, to the instance it did not match', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'manual', 'prov-b': null })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceAI: true }), e, db)

    expect(queues['prov-b'].send).toHaveBeenCalledTimes(1)
    expect(sentTo(queues['prov-b']).matchType).toBeNull()
    expect(sentTo(queues['prov-b']).billId).toBe(sentTo(queues['prov-a']).billId)
  })

  it('keeps a metadata force for every linked instance', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'keyword', 'prov-b': null })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceMetadata: true, forceAI: true }), e, db)

    expect(sentTo(queues['prov-a']).forceMetadata).toBe(true)
    expect(sentTo(queues['prov-b']).forceMetadata).toBe(true)
    expect(sentTo(queues['prov-b']).forceAI).toBe(false)
  })

  it('forces nothing when the message asks for no force', async () => {
    const db = drizzle(env.DB, { schema })
    const { e, queues } = await linkTenants(db, { 'prov-a': 'keyword', 'prov-b': null })

    await processIngestorQueue(makeBatch(9001, { skipFetch: true }), e, db)

    expect(sentTo(queues['prov-a']).forceAI).toBe(false)
    expect(sentTo(queues['prov-b']).forceAI).toBe(false)
  })
})

// A document whose provider hash changed under the same doc id (#603). The
// hash is what instances compare a claim source's pin with, and an instance
// refetches a bill only when its `updated_at` moved, so a hash change alone
// must move it, with no change record, since nothing user-facing changed.
describe('processBill: a text whose hash changed under the same doc id', () => {
  const STALE = '2026-01-01 00:00:00'
  const text = (docId: number, hash: string) => ({
    ...buildFixtureBill().texts[0], doc_id: docId, text_hash: hash,
    state_link: `https://docs.legis.wi.gov/ab99-${docId}.html`,
  })
  const ctx = () => ({ waitUntil: () => {}, passThroughOnException: () => {} }) as unknown as ExecutionContext
  const db = () => drizzle(env.DB, { schema })

  async function ingest(texts: unknown[]) {
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts }))
    await processIngestorQueue(makeBatch(9001), makeEnv(), db())
  }
  // Back-dates the bill, so a later ingest that moves it shows.
  const backdate = () => env.DB.prepare('UPDATE bills SET updated_at = ? WHERE bill_id = 9001').bind(STALE).run()
  const updatedAt = async () => (await env.DB.prepare('SELECT updated_at FROM bills WHERE bill_id = 9001').first<{ updated_at: string }>())!.updated_at
  const changeLog = async () => (await env.DB.prepare('SELECT change_type FROM bill_change_log WHERE bill_id = 9001').all()).results.map(r => r.change_type)
  async function sentHashes() {
    const res = await app.request('/api/bills/9001', { headers: { 'x-admin-secret': 'test-secret' } }, env, ctx())
    const body = await res.json() as { texts: { docId: string; textHash: string | null }[] }
    return Object.fromEntries(body.texts.map(t => [t.docId, t.textHash]))
  }

  beforeEach(async () => {
    await db().insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50, yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await ingest([text(1000, 'v1-a'), text(1001, 'v1-b')])
    await backdate()
  })

  it('moves updated_at and sends the new hash when only one document\'s hash changed', async () => {
    await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
    expect(await updatedAt()).not.toBe(STALE)
    expect(await sentHashes()).toEqual({ '1000': 'v1-a', '1001': 'v2-b' })
  })

  it('writes no change record for it', async () => {
    const before = await changeLog()
    await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
    expect(await changeLog()).toEqual(before)
  })

  it('leaves updated_at alone when no hash changed', async () => {
    await ingest([text(1000, 'v1-a'), text(1001, 'v1-b')])
    expect(await updatedAt()).toBe(STALE)
  })

  it.each([['empty', ''], ['missing', undefined as unknown as string]])('leaves updated_at alone when the new hash is %s, which is no signal', async (_l, hash) => {
    await ingest([text(1000, 'v1-a'), text(1001, hash)])
    expect(await updatedAt()).toBe(STALE)
  })

  it('leaves updated_at alone when the stored hash was empty and one arrives', async () => {
    await env.DB.prepare('UPDATE bill_texts SET text_hash = NULL WHERE doc_id = 1001').run()
    await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
    expect(await updatedAt()).toBe(STALE)
  })

  describe('refetching the changed document, so the hash describes the bytes served', () => {
    const html = (body: string) => new Response(`<html>${body}</html>`, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    const link = (docId: number) => `https://docs.legis.wi.gov/ab99-${docId}.html`
    const served = async () => {
      const res = await app.request('/api/bills/9001/text', { headers: { 'x-admin-secret': 'test-secret' } }, env, ctx())
      return await res.json() as { content: string; docId: string; textHash: string }
    }
    const row = (docId: number) => env.DB.prepare('SELECT text_hash, fetch_error FROM bill_texts WHERE doc_id = ?').bind(docId).first<{ text_hash: string; fetch_error: string | null }>()

    beforeEach(async () => {
      // The first ingest stored v1's bytes for both documents.
      fetchMock.mockReset()
      fetchMock.mockImplementation(async () => html('old bytes'))
      await env.DB.prepare('DELETE FROM bills WHERE bill_id = 9001').run()
      await env.DB.prepare('DELETE FROM bill_texts').run()
      await ingest([text(1000, 'v1-a'), text(1001, 'v1-b')])
      await backdate()
      fetchMock.mockClear()
    })

    it('refetches exactly the changed document, and /text serves the new bytes under the new hash', async () => {
      fetchMock.mockImplementation(async () => html('new bytes'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0][0]).toBe(link(1001))
      expect(await served()).toMatchObject({ docId: '1001', textHash: 'v2-b', content: '<html>new bytes</html>' })
      expect(await updatedAt()).not.toBe(STALE)
    })

    it('refetches nothing when no hash changed', async () => {
      await ingest([text(1000, 'v1-a'), text(1001, 'v1-b')])
      expect(fetchMock).not.toHaveBeenCalled()
      expect(await served()).toMatchObject({ textHash: 'v1-b', content: '<html>old bytes</html>' })
    })

    it('refetches nothing for an empty new hash', async () => {
      await ingest([text(1000, 'v1-a'), text(1001, '')])
      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('keeps the old hash and old bytes together, and does not move updated_at, when the refetch fails', async () => {
      fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }))
      vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('quota'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      expect(await served()).toMatchObject({ docId: '1001', textHash: 'v1-b', content: '<html>old bytes</html>' })
      expect((await row(1001))!.fetch_error).toContain('state_link HTTP 500')
      expect(await updatedAt()).toBe(STALE)
      expect(await sentHashes()).toEqual({ '1000': 'v1-a', '1001': 'v1-b' })
    })

    it('retries on the next ingest, and lands the new pair once it succeeds', async () => {
      fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }))
      vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('quota'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      fetchMock.mockImplementation(async () => html('new bytes'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      expect(await served()).toMatchObject({ textHash: 'v2-b', content: '<html>new bytes</html>' })
      expect(await updatedAt()).not.toBe(STALE)
    })

    it('never serves a cached body from before the change: the pair /text returns is the new one', async () => {
      // A request in the cache's five minutes warmed the old pair.
      expect(await served()).toMatchObject({ textHash: 'v1-b', content: '<html>old bytes</html>' })
      fetchMock.mockImplementation(async () => html('new bytes'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      expect(await served()).toMatchObject({ docId: '1001', textHash: 'v2-b', content: '<html>new bytes</html>' })
    })

    it('the stored r2_key points at the new bytes, beside the new hash', async () => {
      fetchMock.mockImplementation(async () => html('new bytes'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      const r = await env.DB.prepare('SELECT r2_key, text_hash FROM bill_texts WHERE doc_id = 1001').first<{ r2_key: string; text_hash: string }>()
      expect(r!.text_hash).toBe('v2-b')
      const obj = await env.BILLS_BUCKET.get(r!.r2_key)
      expect(await obj!.text()).toBe('<html>new bytes</html>')
    })

    it('deletes the old copy once the new one is stored', async () => {
      const oldKey = (await row(1001) && (await env.DB.prepare('SELECT r2_key FROM bill_texts WHERE doc_id = 1001').first<{ r2_key: string }>())!.r2_key)
      expect(await env.BILLS_BUCKET.get(oldKey as string)).not.toBeNull()
      fetchMock.mockImplementation(async () => html('new bytes'))
      await ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])
      const newKey = (await env.DB.prepare('SELECT r2_key FROM bill_texts WHERE doc_id = 1001').first<{ r2_key: string }>())!.r2_key
      expect(newKey).not.toBe(oldKey)
      expect(await env.BILLS_BUCKET.get(oldKey as string)).toBeNull()
      expect(await env.BILLS_BUCKET.get(newKey)).not.toBeNull()
    })

    it('under forceTextRefetch, does not try a failed refetch again in the text loop, which would store new bytes under the old hash', async () => {
      // The changed document's first fetch fails, and any later one would succeed.
      let calls = 0
      fetchMock.mockImplementation(async (url: string) => (url === link(1001) && calls++ === 0) ? new Response('nope', { status: 500 }) : html('new bytes'))
      vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('quota'))
      vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [text(1000, 'v1-a'), text(1001, 'v2-b')] }))
      await processIngestorQueue(makeBatch(9001, { forceTextRefetch: true }), makeEnv(), db())
      expect(fetchMock.mock.calls.filter(c => c[0] === link(1001))).toHaveLength(1)
      expect(await served()).toMatchObject({ textHash: 'v1-b', content: '<html>old bytes</html>' })
    })

    describe('a refetch that keeps failing', () => {
      const changeHash = async () => (await env.DB.prepare('SELECT change_hash, detail_hash FROM bills WHERE bill_id = 9001').first<{ change_hash: string; detail_hash: string }>())!
      const failing = () => {
        fetchMock.mockImplementation(async () => new Response('nope', { status: 500 }))
        vi.mocked(legiscan.getBillText).mockRejectedValue(new Error('quota'))
      }
      const changed = () => ingest([text(1000, 'v1-a'), text(1001, 'v2-b')])

      it('leaves the bill\'s change hash behind, so the next sync pass queues it again', async () => {
        failing()
        await changed()
        expect((await changeHash()).change_hash).toBe('')
      })

      it('counts its attempts, and stops after three: the hash moves on and it is logged once', async () => {
        failing()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        await changed(); await changed()
        expect((await changeHash()).change_hash).toBe('')
        fetchMock.mockClear()
        await changed()
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect((await changeHash()).change_hash).toBe('hash-v1')
        expect(warn.mock.calls.filter(c => String(c[0]).includes('giving up refetching doc 1001'))).toHaveLength(1)
        // Past the cap it does not try again, and does not log again.
        fetchMock.mockClear()
        await changed()
        expect(fetchMock).not.toHaveBeenCalled()
        expect((await changeHash()).change_hash).toBe('hash-v1')
        expect(warn.mock.calls.filter(c => String(c[0]).includes('giving up refetching doc 1001'))).toHaveLength(1)
        expect(await sentHashes()).toEqual({ '1000': 'v1-a', '1001': 'v1-b' })
        warn.mockRestore()
      })

      it('is still tried by forceTextRefetch after the cap, and lands the new pair', async () => {
        failing()
        await changed(); await changed(); await changed()
        fetchMock.mockImplementation(async () => html('new bytes'))
        vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [text(1000, 'v1-a'), text(1001, 'v2-b')] }))
        await processIngestorQueue(makeBatch(9001, { forceTextRefetch: true }), makeEnv(), db())
        expect(await served()).toMatchObject({ textHash: 'v2-b', content: '<html>new bytes</html>' })
      })

      it('moves updated_at when a forced refetch past the cap lands the new pair', async () => {
        failing()
        await changed(); await changed(); await changed()
        expect(await updatedAt()).toBe(STALE)
        fetchMock.mockImplementation(async () => html('new bytes'))
        vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [text(1000, 'v1-a'), text(1001, 'v2-b')] }))
        await processIngestorQueue(makeBatch(9001, { forceTextRefetch: true }), makeEnv(), db())
        expect(await served()).toMatchObject({ textHash: 'v2-b', content: '<html>new bytes</html>' })
        expect(await updatedAt()).not.toBe(STALE)
      })

      it('keeps the old pair, and leaves updated_at, when a forced refetch past the cap fails again', async () => {
        failing()
        await changed(); await changed(); await changed()
        vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [text(1000, 'v1-a'), text(1001, 'v2-b')] }))
        await processIngestorQueue(makeBatch(9001, { forceTextRefetch: true }), makeEnv(), db())
        expect(await served()).toMatchObject({ textHash: 'v1-b', content: '<html>old bytes</html>' })
        expect(await updatedAt()).toBe(STALE)
      })

      it('starts the count over for a newer hash', async () => {
        failing()
        await changed(); await changed(); await changed()
        fetchMock.mockClear()
        await ingest([text(1000, 'v1-a'), text(1001, 'v3-b')])
        expect(fetchMock).toHaveBeenCalledTimes(1)
        expect((await changeHash()).change_hash).toBe('')
      })

      it('keeps the real change hash once a retry succeeds', async () => {
        failing()
        await changed()
        fetchMock.mockImplementation(async () => html('new bytes'))
        await changed()
        expect((await changeHash()).change_hash).toBe('hash-v1')
      })
    })

    it('does not fetch twice under forceTextRefetch', async () => {
      fetchMock.mockImplementation(async () => html('new bytes'))
      vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ texts: [text(1000, 'v1-a'), text(1001, 'v2-b')] }))
      await processIngestorQueue(makeBatch(9001, { forceTextRefetch: true }), makeEnv(), db())
      const urls = fetchMock.mock.calls.map(c => c[0])
      expect(urls.filter(u => u === link(1001))).toHaveLength(1)
    })
  })

  it('still moves updated_at for a new doc id, as before', async () => {
    await ingest([text(1000, 'v1-a'), text(1001, 'v1-b'), text(1002, 'v1-c')])
    expect(await updatedAt()).not.toBe(STALE)
  })
})

// #637: a bill an instance didn't match (a companion it pulled in through its group) is delivered
// the same full message as a tracked one, with its changes and its calendar, and no stub-only flag.
describe('full ingest of a bill an instance did not match', () => {
  it('sends the instance the changes and calendar of the ingest, with a null match type', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.sessions).values({
      sessionId: 2154, state: 'WI', stateId: 50,
      yearStart: 2025, yearEnd: 2026,
      sessionName: '2025-2026 Regular', sessionTitle: '2025-2026 Regular', sessionTag: '',
      prefile: 0, sineDie: 0, prior: 0, special: 0,
    })
    await db.insert(schema.bills).values({
      billId: 9001, changeHash: 'hash-v0', sessionId: 2154, state: 'WI', stateId: 50,
      billNumber: 'AB99', title: 'Original title', status: 1,
    })
    await db.insert(schema.tenants).values({ tenantId: 'prov-a', name: 'prov-a', stateCoverage: '["WI"]', active: true })
    await db.insert(schema.billTenants).values({ billId: 9001, tenantId: 'prov-a', matchType: null })
    vi.mocked(legiscan.getBill).mockResolvedValue(buildFixtureBill({ change_hash: 'hash-v1', title: 'Updated title' }))
    const a = { send: vi.fn().mockResolvedValue(undefined), sendBatch: vi.fn() }

    await processIngestorQueue(makeBatch(9001), { ...makeEnv(), [tenantQueueBindingName('prov-a')]: a }, db)

    const msg = a.send.mock.calls[0][0]
    expect(msg.stubOnly).toBeUndefined()
    expect(msg.matchType).toBeNull()
    expect(msg.changes.map((c: { changeType: string }) => c.changeType)).toContain('title_changed')
    expect(msg.calendar.events).toHaveLength(1)
    expect(msg.calendar.changes[0].changeType).toBe('hearing_added')
  })
})

describe('a sponsor record and the stored Bioguide id', () => {
  const opts = { forceMetadata: false, forceAI: false, interactive: false }
  const sponsorOf = (extra: Record<string, unknown>) => buildFixtureBill({
    sponsors: [{ people_id: 5001, name: 'Sen Alpha', party: 'R', role: 'Senator', role_id: 2, district: '01', sponsor_type_id: 1, sponsor_order: 1, ...extra }],
  })
  const personRowOf = async (db: ReturnType<typeof drizzle>) =>
    db.select().from(schema.people).where(eq(schema.people.peopleId, 5001)).get()

  it('keeps a stored id when the sponsor record carries none', async () => {
    const db = drizzle(env.DB, { schema })
    await ingestMeasure(sponsorOf({ bioguide_id: 'T000001' }), getProvider('legiscan'), makeEnv(), db, opts)
    await ingestMeasure(sponsorOf({}), getProvider('legiscan'), makeEnv(), db, opts)
    expect((await personRowOf(db))?.bioguideId).toBe('T000001')
  })

  it('keeps an id a snapshot provider stored when a later sponsor record carries none', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.people).values({ peopleId: 5001, name: 'Sen Alpha', bioguideId: 'T000002', provider: 'govinfo' })
    await ingestMeasure(sponsorOf({}), getProvider('legiscan'), makeEnv(), db, opts)
    const row = await personRowOf(db)
    expect(row?.bioguideId).toBe('T000002')
    expect(row?.provider).toBe('govinfo')
  })

  it('clears a stored id when the sponsor record says null', async () => {
    const db = drizzle(env.DB, { schema })
    await ingestMeasure(sponsorOf({ bioguide_id: 'T000001' }), getProvider('legiscan'), makeEnv(), db, opts)
    await ingestMeasure(sponsorOf({ bioguide_id: null }), getProvider('legiscan'), makeEnv(), db, opts)
    expect((await personRowOf(db))?.bioguideId).toBeNull()
  })

  it('replaces a stored id with the new one', async () => {
    const db = drizzle(env.DB, { schema })
    await ingestMeasure(sponsorOf({ bioguide_id: 'T000001' }), getProvider('legiscan'), makeEnv(), db, opts)
    await ingestMeasure(sponsorOf({ bioguide_id: 'T000009' }), getProvider('legiscan'), makeEnv(), db, opts)
    expect((await personRowOf(db))?.bioguideId).toBe('T000009')
  })

  it('stores the id of a person it has no row for, and null when there is none', async () => {
    const db = drizzle(env.DB, { schema })
    await ingestMeasure(sponsorOf({ bioguide_id: 'T000003' }), getProvider('legiscan'), makeEnv(), db, opts)
    expect((await personRowOf(db))?.bioguideId).toBe('T000003')
    await db.delete(schema.people).where(eq(schema.people.peopleId, 5001))
    await ingestMeasure(sponsorOf({}), getProvider('legiscan'), makeEnv(), db, opts)
    expect((await personRowOf(db))?.bioguideId).toBeNull()
  })

  it('inserts people the measure names in one batch whether or not each carries an id, and never writes over a row', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.people).values({ peopleId: 5003, name: 'Kept', bioguideId: 'T000005' })
    await ingestMeasure(buildFixtureBill({ people: [
      { people_id: 5002, name: 'With Id', bioguide_id: 'T000006' },
      { people_id: 5003, name: 'Rewritten' },
      { people_id: 5004, name: 'Without Id' },
    ] }), getProvider('legiscan'), makeEnv(), db, opts)
    const rows = await db.select().from(schema.people).all()
    const byId = Object.fromEntries(rows.map(r => [r.peopleId, r]))
    expect(byId[5002]?.bioguideId).toBe('T000006')
    expect(byId[5003]).toMatchObject({ name: 'Kept', bioguideId: 'T000005' })
    expect(byId[5004]?.bioguideId).toBeNull()
  })

  it('still replaces every other column from the sponsor record, and leaves bio_json alone', async () => {
    const db = drizzle(env.DB, { schema })
    await db.insert(schema.people).values({
      peopleId: 5001, name: 'Old Name', party: 'D', role: 'Representative', district: '09', nickname: 'Al',
      ballotpedia: 'Old_Page', bioJson: '{"social":{"biography":"https://example.test/bio"}}',
    })
    await ingestMeasure(sponsorOf({ name: 'Sen Alpha', party: 'R', role: 'Senator', district: '01' }), getProvider('legiscan'), makeEnv(), db, opts)
    expect(await personRowOf(db)).toMatchObject({
      name: 'Sen Alpha', party: 'R', role: 'Senator', district: '01',
      nickname: null, ballotpedia: null,
      bioJson: '{"social":{"biography":"https://example.test/bio"}}',
    })
  })
})

// #1101: a GovInfo text version is stored as the HTML rendered from its XML, and as the PDF it links when there is
// no XML, or the XML won't render without losing a word.
describe('GovInfo texts: stored as rendered XML, with the PDF as the fallback', () => {
  const PKG = 'BILLS-119hr9001ih'
  const GOV = 'https://www.govinfo.gov/content/pkg'
  const pdfLink = `${GOV}/${PKG}/pdf/${PKG}.pdf`
  const xmlLink = `${GOV}/${PKG}/xml/${PKG}.xml`
  const govText = {
    doc_id: 5001, date: '2025-02-03', type: 'Introduced', type_id: 1,
    mime: 'application/pdf', mime_id: 2, url: '', state_link: pdfLink, text_size: 0, text_hash: 'govinfo-hash',
    alt_bill_text: 0, alt_mime: '', alt_mime_id: 0, alt_state_link: '', alt_text_size: 0, alt_text_hash: '',
  }
  const govBill = () => buildFixtureBill({ texts: [govText], votes: [], amendments: [], supplements: [], sasts: [] })
  const ingestOpts = { forceMetadata: false, forceAI: false, interactive: false }
  const row = (db: ReturnType<typeof drizzle>) => db.select().from(schema.billTexts).where(eq(schema.billTexts.docId, 5001)).get()
  const asked = () => fetchMock.mock.calls.map(c => String(c[0]))

  /** GovInfo answers a package it has no XML for with a 302 to its error page. */
  const answers = (xml: Response | (() => Response)) => {
    fetchMock.mockReset()
    fetchMock.mockImplementation(async (url: unknown) => {
      const u = String(url)
      if (u === xmlLink) return typeof xml === 'function' ? xml() : xml
      if (u === pdfLink) return new Response(REAL_PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      return new Response('unexpected', { status: 500 })
    })
  }
  const xmlOk = () => new Response(govinfoBillXml, { status: 200, headers: { 'content-type': 'text/xml' } })
  const noXml = () => new Response('', { status: 302, headers: { location: 'https://www.govinfo.gov/error' } })

  it('stores the HTML rendered from the XML under an .html key, and never downloads the PDF', async () => {
    const db = drizzle(env.DB, { schema })
    answers(xmlOk)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.html')
    expect(r!.fetchError).toBeNull()
    expect(asked()).toEqual([xmlLink])
    const stored = await env.BILLS_BUCKET.get(r!.r2Key!)
    const html = await stored!.text()
    expect(html).toContain('<h1')
    expect(html).toContain('fv-section')
    expect(html).toContain('Ballot Drop Box Access Act')
    expect(stored!.httpMetadata?.contentType).toMatch(/^text\/html/)
  })

  it('tells instances the text is HTML, so they read it as a document and not as a PDF', async () => {
    const db = drizzle(env.DB, { schema })
    answers(xmlOk)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.mime).toBe('text/html')
    expect(r!.mimeId).toBe(1)
    expect(r!.stateLink, 'the link a reader can open stays the official PDF').toBe(pdfLink)
  })

  it('keeps the HTML type through the next sync of the same bill', async () => {
    const db = drizzle(env.DB, { schema })
    answers(xmlOk)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
    fetchMock.mockClear()

    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.mime, 'the provider still lists the PDF; the stored copy is HTML').toBe('text/html')
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.html')
    expect(asked(), 'a stored text is not downloaded again').toEqual([])
  })

  it('stores the PDF when GovInfo has no XML for the version, and logs the fallback', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(noXml)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    expect(r!.mime).toBe('application/pdf')
    expect(r!.fetchError, 'a fallback is not a failure').toBeNull()
    expect(asked()).toEqual([xmlLink, pdfLink])
    const logged = warn.mock.calls.map(c => c.join(' ')).join('\n')
    expect(logged).toContain(PKG)
    expect(logged).toMatch(/no XML|HTTP 302/)
    warn.mockRestore()
  })

  it('stores the PDF when the XML is malformed, and logs why', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(() => new Response('<bill><legis-body><section>cut off', { status: 200 }))
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    expect(r!.mime).toBe('application/pdf')
    const logged = warn.mock.calls.map(c => c.join(' ')).join('\n')
    expect(logged).toContain(PKG)
    expect(logged).toMatch(/never closed|XML/i)
    warn.mockRestore()
  })

  it('stores the PDF when the XML renders but fails the text-preservation check, and logs the check', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const render = await import('../../src/providers/govinfo/render')
    const spy = vi.spyOn(render, 'checkTextPreserved').mockReturnValue('the rendered text is missing "shall report" after character 4,210')
    answers(xmlOk)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
    spy.mockRestore()

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    const logged = warn.mock.calls.map(c => c.join(' ')).join('\n')
    expect(logged).toContain(PKG)
    expect(logged).toContain('missing "shall report"')
    warn.mockRestore()
  })

  it('stores the PDF when the XML request fails outright', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(() => new Response('down', { status: 404 }))
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    expect((await row(db))!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    warn.mockRestore()
  })

  it('goes back to the PDF, and to the PDF type, when a forced refetch finds the XML gone', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(xmlOk)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
    expect((await row(db))!.mime).toBe('text/html')

    answers(noXml)
    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true }), makeEnv(), db)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    expect(r!.mime).toBe('application/pdf')
    expect(r!.mimeId).toBe(2)
    const stored = await env.BILLS_BUCKET.get(r!.r2Key!)
    expect((await stored!.text()).startsWith('%PDF')).toBe(true)
    warn.mockRestore()
  })

  it('turns a PDF already stored into HTML on a forced refetch, under a key of its own', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(noXml)
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
    expect((await row(db))!.r2Key).toMatch(/\.pdf$/)

    answers(xmlOk)
    await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true }), makeEnv(), db)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.html')
    expect(r!.mime).toBe('text/html')
    warn.mockRestore()
  })

  it('stores the PDF when GovInfo answers 200 with a well-formed page that is not a bill, and logs the root', async () => {
    const db = drizzle(env.DB, { schema })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    answers(() => new Response('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Service unavailable, try again later.</p></body></html>', { status: 200, headers: { 'content-type': 'application/xhtml+xml' } }))
    await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)

    const r = await row(db)
    expect(r!.r2Key).toBe('bills/legiscan-9001/texts/5001.pdf')
    expect(r!.mime).toBe('application/pdf')
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/not a bill.*<html>/)
    warn.mockRestore()
  })

  // Instances refetch a bill only when its updated_at moved, and read a text's type from the row, so a refetch that
  // changes the type has to move it, or the instance keeps calling HTML a PDF (or the reverse).
  describe('a refetch that changes a stored text\'s type', () => {
    const STALE = '2020-01-01 00:00:00'
    const backdate = () => env.DB.prepare('UPDATE bills SET updated_at = ? WHERE bill_id = 9001').bind(STALE).run()
    const updatedAt = async () => (await env.DB.prepare('SELECT updated_at FROM bills WHERE bill_id = 9001').first<{ updated_at: string }>())!.updated_at
    const warnQuiet = () => vi.spyOn(console, 'warn').mockImplementation(() => {})

    it('moves updated_at and the type, and deletes the old object, when a forced skipFetch refetch turns a PDF into HTML', async () => {
      const db = drizzle(env.DB, { schema })
      const warn = warnQuiet()
      answers(noXml)
      await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
      const oldKey = (await row(db))!.r2Key!
      expect(oldKey).toMatch(/\.pdf$/)
      await backdate()

      answers(xmlOk)
      await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true }), makeEnv(), db)

      expect((await row(db))!.mime).toBe('text/html')
      expect(await updatedAt()).not.toBe(STALE)
      expect(await env.BILLS_BUCKET.get(oldKey)).toBeNull()
      warn.mockRestore()
    })

    it('moves updated_at and the type, and deletes the old object, when a forced skipFetch refetch turns HTML back into a PDF', async () => {
      const db = drizzle(env.DB, { schema })
      const warn = warnQuiet()
      answers(xmlOk)
      await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
      const oldKey = (await row(db))!.r2Key!
      expect(oldKey).toMatch(/\.html$/)
      await backdate()

      answers(noXml)
      await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true }), makeEnv(), db)

      expect((await row(db))!.mime).toBe('application/pdf')
      expect(await updatedAt()).not.toBe(STALE)
      expect(await env.BILLS_BUCKET.get(oldKey)).toBeNull()
      warn.mockRestore()
    })

    it('moves updated_at when a forced full ingest converts the text', async () => {
      const db = drizzle(env.DB, { schema })
      const warn = warnQuiet()
      answers(noXml)
      await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
      const oldKey = (await row(db))!.r2Key!
      await backdate()

      answers(xmlOk)
      await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, { ...ingestOpts, forceTextRefetch: true })

      expect((await row(db))!.mime).toBe('text/html')
      expect(await updatedAt()).not.toBe(STALE)
      expect(await env.BILLS_BUCKET.get(oldKey)).toBeNull()
      warn.mockRestore()
    })

    it('leaves updated_at alone when a forced refetch stores the same type again', async () => {
      const db = drizzle(env.DB, { schema })
      const warn = warnQuiet()
      answers(noXml)
      await ingestMeasure(govBill(), getProvider('govinfo'), makeEnv(), db, ingestOpts)
      await backdate()

      await processIngestorQueue(makeBatch(9001, { skipFetch: true, forceTextRefetch: true }), makeEnv(), db)

      expect((await row(db))!.mime).toBe('application/pdf')
      expect(await updatedAt()).toBe(STALE)
      warn.mockRestore()
    })
  })

  it('asks GovInfo for XML only, never for another provider\'s text', async () => {
    const db = drizzle(env.DB, { schema })
    fetchMock.mockReset()
    fetchMock.mockResolvedValue(new Response('<html>doc</html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    const text = { ...govText, mime: 'text/html', state_link: 'https://docs.legis.wi.gov/ab99.html', doc_id: 5002 }
    await ingestMeasure(buildFixtureBill({ texts: [text], votes: [], amendments: [], supplements: [], sasts: [] }), getProvider('legiscan'), makeEnv(), db, ingestOpts)

    expect(asked()).toEqual(['https://docs.legis.wi.gov/ab99.html'])
  })
})
