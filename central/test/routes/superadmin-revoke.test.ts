import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { drizzle } from 'drizzle-orm/d1'
import * as schema from '../../src/db/schema'
import { app } from '../../src/index'
import { clearDb } from '../helpers/migrations'
import { createAdminSession } from '../../src/lib/adminAuth'

const TEST_ENV: any = { ...env, ADMIN_SECRET: 'admin-secret', SUPERADMIN_EMAILS: 'a@b.org' }

beforeEach(async () => { await clearDb() })

function post(body: unknown, secret?: string) {
  return app.fetch(
    new Request('http://central/api/admin/superadmin/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(secret ? { 'x-admin-secret': secret } : {}) },
      body: JSON.stringify(body),
    }),
    TEST_ENV,
  )
}

describe('POST /api/admin/superadmin/revoke', () => {
  it('requires the admin secret', async () => {
    const res = await post({ email: 'a@b.org' })
    expect(res.status).toBe(401)
  })

  it('400 when no email is supplied', async () => {
    const res = await post({}, 'admin-secret')
    expect(res.status).toBe(400)
  })

  it('ends the dashboard sessions for an email and reports how many', async () => {
    const db = drizzle(env.DB, { schema })
    await createAdminSession(db, 'a@b.org')
    await createAdminSession(db, 'a@b.org')
    const res = await post({ email: 'a@b.org' }, 'admin-secret')
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true, sessionsEnded: 2 })
    expect(await db.select().from(schema.adminSessions).all()).toHaveLength(0)
  })

  it('stores a sign-out cutoff for the address, keyed by its hash', async () => {
    const db = drizzle(env.DB, { schema })
    const before = Math.floor(Date.now() / 1000)
    await post({ email: 'A@b.org' }, 'admin-secret')
    const rows = await db.select().from(schema.settings).all()
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('a@b.org')))]
      .map((b) => b.toString(16).padStart(2, '0')).join('')
    const row = rows.find((r) => r.key.endsWith(hash))
    expect(row).toBeTruthy()
    expect(Number(row!.value)).toBeGreaterThanOrEqual(before)
    expect(Number(row!.value)).toBeLessThanOrEqual(Math.floor(Date.now() / 1000))
  })

  it('stores no cutoff for the older { jti } body', async () => {
    const db = drizzle(env.DB, { schema })
    const count = (await db.select().from(schema.settings).all()).length
    await post({ jti: 'x' }, 'admin-secret')
    expect(await db.select().from(schema.settings).all()).toHaveLength(count)
  })

  it('accepts the older { jti } and { token } bodies and changes nothing', async () => {
    const db = drizzle(env.DB, { schema })
    await createAdminSession(db, 'a@b.org')
    expect((await post({ jti: 'jti-123', exp: 9999999999 }, 'admin-secret')).status).toBe(200)
    expect((await post({ token: 'aaa.bbb.ccc' }, 'admin-secret')).status).toBe(200)
    expect(await db.select().from(schema.adminSessions).all()).toHaveLength(1)
  })

  it('is NOT on the tenant-reachable surface', async () => {
    const { isTenantSurfaceAllowed } = await import('../../src/lib/tenantSurface')
    expect(isTenantSurfaceAllowed('POST', '/api/admin/superadmin/revoke')).toBe(false)
  })
})
