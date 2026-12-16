import { describe, it, expect, beforeEach } from 'vitest'
import { SELF, env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedUser, seedSession } from '../helpers'
import { getDb } from '../../src/db/client'
import { calendarEvents } from '../../src/db/schema'

async function adminPost(path: string, body: unknown, token: string) {
  return SELF.fetch(`http://localhost${path}`, {
    method: 'POST',
    headers: { Cookie: `session=${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /calendar/import', () => {
  let adminToken: string

  beforeEach(async () => {
    await clearDb()
    const admin = await seedUser({ email: 'admin@b.com', role: 'admin' })
    adminToken = await seedSession(admin)
  })

  const rows = [
    { title: 'Filing period', date: '2026-05-14', details: 'Through May 29', time: null, location: null, url: null },
    { title: 'No date row', date: '', details: null, time: null, location: null, url: null },
  ]

  it('requires auth', async () => {
    const r = await SELF.fetch('http://localhost/api/calendar/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rows }),
    })
    expect(r.status).toBe(401)
  })

  it('requires admin', async () => {
    const member = await seedUser({ email: 'm@b.com', role: 'member' })
    const memberToken = await seedSession(member)
    const r = await SELF.fetch('http://localhost/api/calendar/import', {
      method: 'POST',
      headers: { Cookie: `session=${memberToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ rows }),
    })
    expect(r.status).toBe(403)
  })

  it('does not crash on a non-string or invalid url', async () => {
    const res = await adminPost('/api/calendar/import', { rows: [
      { title: 'Numeric url', date: '2026-06-01', details: null, time: null, location: null, url: 12345 },
      { title: 'Bad scheme', date: '2026-06-02', details: null, time: null, location: null, url: 'ftp://x' },
    ] }, adminToken)
    expect(res.status).toBe(200)
    const j = await res.json() as any
    expect(j.created).toBe(2)   // both rows created; bad urls just dropped to null
  })

  it('rejects payloads with more than 1000 rows with 413', async () => {
    const bigRows = Array.from({ length: 1001 }, (_, i) => ({
      title: `Event ${i}`, date: '2026-05-14', details: null, time: null, location: null, url: null,
    }))
    const r = await adminPost('/api/calendar/import', { rows: bigRows }, adminToken)
    expect(r.status).toBe(413)
    const j = await r.json() as any
    expect(j.ok).toBe(false)
    expect(j.error).toMatch(/1000/)
  })

  // Inserts the full 1000-row batch, so it does real D1 work — the default 5s
  // vitest timeout is too tight under loaded CI and flakes. Give it headroom.
  it('accepts a payload with exactly 1000 rows without 413', async () => {
    const exactRows = Array.from({ length: 1000 }, (_, i) => ({
      title: `Event ${i}`, date: '2026-05-14', details: null, time: null, location: null, url: null,
    }))
    const r = await adminPost('/api/calendar/import', { rows: exactRows }, adminToken)
    expect(r.status).toBe(200)
  }, 30_000)

  it('creates valid rows, skips invalid, and is idempotent', async () => {
    const r1 = await adminPost('/api/calendar/import', { rows }, adminToken)
    expect(r1.status).toBe(200)
    const j1 = await r1.json() as any
    expect(j1.created).toBe(1)
    expect(j1.skipped).toBe(1)

    const r2 = await adminPost('/api/calendar/import', { rows }, adminToken)
    const j2 = await r2.json() as any
    expect(j2.created).toBe(0)       // same content → no new row
    expect(j2.unchanged).toBe(1)     // valid row with matching hash
    expect(j2.skipped).toBe(1)

    const r3 = await adminPost('/api/calendar/import', { rows: [{ ...rows[0], details: 'Through May 30' }] }, adminToken)
    const j3 = await r3.json() as any
    expect(j3.updated).toBe(1)   // content changed → updated
  })

  it('uses a supplied uid instead of deriving one, and stores the timezone', async () => {
    const res = await adminPost('/api/calendar/import', {
      rows: [{
        title: 'Filing deadline', date: '2026-05-04', time: '17:00',
        details: null, location: null, url: null,
        uid: 'ics-outlook-123@example.com', timezone: 'America/Chicago',
      }],
    }, adminToken)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ created: 1 })

    const db = getDb(env.DB)
    const row = await db.select().from(calendarEvents)
      .where(eq(calendarEvents.uid, 'ics-outlook-123@example.com')).get()
    expect(row).toBeTruthy()
    expect(row!.timezone).toBe('America/Chicago')
  })

  it('re-importing the same uid with a changed title updates rather than duplicating', async () => {
    const body = (title: string) => ({
      rows: [{ title, date: '2026-05-04', time: null, details: null, location: null, url: null, uid: 'ics-stable@example.com', timezone: null }],
    })
    expect(await (await adminPost('/api/calendar/import', body('First name'), adminToken)).json()).toMatchObject({ created: 1 })
    expect(await (await adminPost('/api/calendar/import', body('Renamed'), adminToken)).json()).toMatchObject({ updated: 1 })

    const db = getDb(env.DB)
    const rows2 = await db.select().from(calendarEvents).where(eq(calendarEvents.uid, 'ics-stable@example.com')).all()
    expect(rows2).toHaveLength(1)
    expect(rows2[0].description).toBe('Renamed')
  })

  it('rejects a malformed timezone rather than storing it', async () => {
    await adminPost('/api/calendar/import', {
      rows: [{ title: 'Bad tz', date: '2026-05-04', time: '09:00', details: null, location: null, url: null, uid: 'ics-badtz@example.com', timezone: 'Not/A Zone!!' }],
    }, adminToken)
    const db = getDb(env.DB)
    const row = await db.select().from(calendarEvents).where(eq(calendarEvents.uid, 'ics-badtz@example.com')).get()
    expect(row!.timezone).toBeNull()
  })

  it('skips a row whose uid belongs to an event from another source, leaving it unchanged', async () => {
    const db = getDb(env.DB)
    await db.insert(calendarEvents).values([
      { id: 'h1', uid: 'hearing-x@t', billId: null, source: 'hearing', sequence: 0, date: '2026-07-01', description: 'Real hearing', status: 'confirmed', eventHash: 'abc' },
      { id: 'b1', uid: 'body-x@t', billId: null, source: 'body', sequence: 0, date: '2026-07-02', description: 'Real meeting', status: 'confirmed', eventHash: 'def' },
    ])
    const res = await adminPost('/api/calendar/import', { rows: [
      { title: 'Forged', date: '2026-08-01', details: null, time: null, location: null, url: null, uid: 'hearing-x@t' },
      { title: 'Forged too', date: '2026-08-02', details: null, time: null, location: null, url: null, uid: 'body-x@t' },
    ] }, adminToken)
    expect(await res.json()).toMatchObject({ created: 0, updated: 0, skipped: 2 })
    const h = await db.select().from(calendarEvents).where(eq(calendarEvents.uid, 'hearing-x@t')).get()
    expect(h).toMatchObject({ description: 'Real hearing', date: '2026-07-01', sequence: 0, source: 'hearing' })
    const b = await db.select().from(calendarEvents).where(eq(calendarEvents.uid, 'body-x@t')).get()
    expect(b).toMatchObject({ description: 'Real meeting', date: '2026-07-02', sequence: 0 })
  })

  it('skips a row whose uid matches a custom event that was not created by import', async () => {
    const db = getDb(env.DB)
    await db.insert(calendarEvents).values({ id: 'c1', uid: 'typed-by-hand@t', billId: null, source: 'custom', sequence: 0, date: '2026-07-03', description: 'Board call', status: 'confirmed', eventHash: null })
    const res = await adminPost('/api/calendar/import', { rows: [
      { title: 'Replaced', date: '2026-08-03', details: null, time: null, location: null, url: null, uid: 'typed-by-hand@t' },
    ] }, adminToken)
    expect(await res.json()).toMatchObject({ updated: 0, skipped: 1 })
    const c = await db.select().from(calendarEvents).where(eq(calendarEvents.uid, 'typed-by-hand@t')).get()
    expect(c).toMatchObject({ description: 'Board call', sequence: 0 })
  })

})
