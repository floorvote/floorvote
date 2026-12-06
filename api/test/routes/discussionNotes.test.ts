import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig, notes } from '../../src/db/schema'
import { computeEngagementSnapshot } from '../../src/lib/engagementSnapshot'

// The private notes switch, the first of the team discussion switches (#1172).
describe('private notes switch', () => {
  let adminCookie: string
  let memberCookie: string
  let memberId: string
  let billId: string
  const locked = { ...env, DISCUSSION_FEATURES: 'off' }

  beforeEach(async () => {
    await clearDb()
    const adminId = await seedUser({ role: 'admin', email: 'admin@example.com' })
    adminCookie = `session=${await seedSession(adminId)}`
    memberId = await seedUser({ role: 'member', email: 'member@example.com' })
    memberCookie = `session=${await seedSession(memberId)}`
    billId = await seedBill({ billNumber: 'HB 1', matchType: 'keyword' })
    await getDb(env.DB).insert(notes).values({ id: crypto.randomUUID(), billId, userId: memberId, content: 'Call the sponsor' })
  })

  const turnOff = () => getDb(env.DB).insert(associationConfig).values({ key: 'notes_enabled', value: 'false' })
  const putConfig = (body: unknown, bindings: object = env) =>
    app.request('/api/admin/config', { method: 'PUT', headers: { Cookie: adminCookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, bindings)
  const getJson = async (path: string, bindings: object = env) => {
    const res = await app.request(path, { headers: { Cookie: memberCookie } }, bindings)
    return { status: res.status, body: await res.json() as Record<string, unknown> }
  }

  describe('settings', () => {
    it('is on when nothing is saved', async () => {
      const res = await app.request('/api/admin/config', { headers: { Cookie: adminCookie } }, env)
      const body = await res.json() as Record<string, unknown>
      expect(body.notes_enabled).toBe(true)
      expect(body.discussion_locked).toBe(false)
      expect((await getJson('/api/config')).body.discussion).toEqual({ notes: true })
    })

    it('saves the switch as a boolean and the app sees it', async () => {
      expect((await putConfig({ notes_enabled: false })).status).toBe(200)
      const row = await getDb(env.DB).select().from(associationConfig).where(eq(associationConfig.key, 'notes_enabled')).get()
      expect(row?.value).toBe('false')
      expect((await getJson('/api/config')).body.discussion).toEqual({ notes: false })
    })

    it.each(['no', 0, null])('refuses %j as the switch', async (value) => {
      expect((await putConfig({ notes_enabled: value })).status).toBe(400)
    })

    it("turns every feature off under the operator's lock, and refuses the switch", async () => {
      const res = await app.request('/api/admin/config', { headers: { Cookie: adminCookie } }, locked)
      expect((await res.json() as Record<string, unknown>).discussion_locked).toBe(true)
      expect((await getJson('/api/config', locked)).body.discussion).toEqual({ notes: false })
      expect((await putConfig({ notes_enabled: true }, locked)).status).toBe(403)
    })

    it('keeps every feature on for a demo, whatever is saved, and its Config shows that', async () => {
      await turnOff()
      const demo = { ...env, DEMO_MODE: 'true', DISCUSSION_FEATURES: 'off' }
      expect((await getJson('/api/config', demo)).body.discussion).toEqual({ notes: true })
      const res = await app.request('/api/admin/config', { headers: { Cookie: adminCookie } }, demo)
      const body = await res.json() as Record<string, unknown>
      expect(body.notes_enabled).toBe(true)
      expect(body.discussion_locked).toBe(false)
    })
  })

  describe('with notes off', () => {
    beforeEach(turnOff)

    it('refuses to read or save a note, and keeps the stored one', async () => {
      expect((await getJson(`/api/bills/${billId}/note`)).status).toBe(403)
      const put = await app.request(`/api/bills/${billId}/note`, {
        method: 'PUT', headers: { Cookie: memberCookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ content: 'New' }),
      }, env)
      expect(put.status).toBe(403)
      const stored = await getDb(env.DB).select().from(notes).where(eq(notes.userId, memberId)).all()
      expect(stored.map(n => n.content)).toEqual(['Call the sponsor'])
    })

    it('leaves the note off the bill page and says notes are off', async () => {
      const { body } = await getJson(`/api/bills/${billId}`)
      expect(body.myNote).toBeNull()
      expect(body.myNotes).toEqual([])
      expect(body.discussion).toEqual({ notes: false })
    })

    it("doesn't count a hidden note toward the member's bills", async () => {
      expect((await getJson('/api/users/me/bills')).body).toEqual([])
      const list = await getJson('/api/bills?myBills=1')
      expect(list.body.bills).toEqual([])
    })

    it('leaves notes, and bills kept only for a note, out of the admin export', async () => {
      const noteOnly = await seedBill({ billNumber: 'HB 2', matchType: null })
      await getDb(env.DB).insert(notes).values({ id: crypto.randomUUID(), billId: noteOnly, userId: memberId, content: 'Hidden' })
      const exp = async (table: string) => {
        const res = await app.request(`/api/admin/export/${table}`, { headers: { Cookie: adminCookie } }, env)
        return (await res.json() as { rows: { id: string }[] }).rows
      }
      expect(await exp('notes')).toEqual([])
      expect((await exp('bills')).map(b => b.id)).toEqual([billId])
    })

    it('reports no notes to central', async () => {
      const snap = await computeEngagementSnapshot(env, getDb(env.DB))
      expect(snap.metrics.notes_created).toBe(0)
    })

    it('shows the stored note again once turned back on', async () => {
      expect((await putConfig({ notes_enabled: true })).status).toBe(200)
      const { body } = await getJson(`/api/bills/${billId}`)
      expect(body.myNote).toBe('Call the sponsor')
      const snap = await computeEngagementSnapshot(env, getDb(env.DB))
      expect(snap.metrics.notes_created).toBe(1)
    })
  })
})
