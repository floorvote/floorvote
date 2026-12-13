import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations, appFetch, stubFetch } from '../helpers'
import { generateToken, hashToken } from '../../src/lib/crypto'

// Migration 0130 renames the tenant login table `sessions` to `user_sessions`
// (#1211), so it can't be misread beside `legislative_sessions`. The rename
// keeps every row and the user_id index, and nobody is signed out.
describe('migration 0130_rename_sessions_to_user_sessions', () => {
  beforeEach(async () => {
    await resetDb()
    stubFetch()
  })

  const tables = async () =>
    (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results.map(t => t.name)

  async function seedOldLogin(userId: string, expiresAt = '2999-01-01T00:00:00.000Z'): Promise<string> {
    const raw = await generateToken()
    await env.DB.prepare('INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)')
      .bind(userId, `${userId}@example.com`, userId, 'member').run()
    await env.DB.prepare('INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)')
      .bind(`s-${userId}`, userId, await hashToken(raw), expiresAt).run()
    return raw
  }

  it('leaves user_sessions and no tenant sessions table', async () => {
    await applyMigrations()
    const names = await tables()
    expect(names).toContain('user_sessions')
    expect(names).not.toContain('sessions')
  })

  it('a login created before the migration still signs in after it', async () => {
    await applyMigrations({ before: '0130' })
    const raw = await seedOldLogin('u1')

    await applyMigrations()

    const res = await appFetch('/api/auth/me', { headers: { Cookie: `session=${raw}` } })
    expect(res.status).toBe(200)
    expect(((await res.json()) as { id: string }).id).toBe('u1')
  })

  it('keeps every row, and still signs out through the renamed table', async () => {
    await applyMigrations({ before: '0130' })
    const a = await seedOldLogin('a')
    await seedOldLogin('b')

    await applyMigrations()

    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions').first()).toEqual({ n: 2 })
    const out = await appFetch('/api/auth/logout', { method: 'POST', headers: { Cookie: `session=${a}` } })
    expect(out.status).toBeLessThan(400)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions').first()).toEqual({ n: 1 })
  })

  it('keeps the user_id index on the renamed table', async () => {
    await applyMigrations()
    const idx = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'user_sessions'").all<{ name: string }>()).results.map(i => i.name)
    expect(idx).toContain('idx_sessions_user_id')
  })

  it('runs on a database with no logins', async () => {
    await applyMigrations()
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions').first()).toEqual({ n: 0 })
  })

  it('a session past its expiry is still rejected after the migration', async () => {
    await applyMigrations({ before: '0130' })
    const raw = await seedOldLogin('old', '2000-01-01T00:00:00.000Z')
    await applyMigrations()
    const res = await appFetch('/api/auth/me', { headers: { Cookie: `session=${raw}` } })
    expect(res.status).toBe(401)
  })
})
