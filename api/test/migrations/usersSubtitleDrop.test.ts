import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations } from '../helpers'

// Migration 0128 finishes the rename of users.subtitle to users.title (#539,
// #564). 0105 added `title` and copied every `subtitle` into it, and 0120
// copied any `subtitle` still missing a `title`. 0128 only drops the column. It
// must not copy again, or a title a member cleared after 0120 would come back.
describe('migration 0128_drop_users_subtitle', () => {
  beforeEach(async () => {
    await resetDb()
  })

  const columns = async () => (await env.DB.prepare('PRAGMA table_info(users)').all<{ name: string }>()).results.map(c => c.name)
  const titles = async () => (await env.DB.prepare('SELECT id, title FROM users ORDER BY id').all()).results
  const insertBoth = (id: string, { title, subtitle }: { title: string | null; subtitle: string | null }) =>
    env.DB.prepare('INSERT INTO users (id, email, name, title, subtitle) VALUES (?, ?, ?, ?, ?)')
      .bind(id, `${id}@example.com`, id, title, subtitle).run()

  it('drops users.subtitle and keeps users.title', async () => {
    await applyMigrations()
    const cols = await columns()
    expect(cols).toContain('title')
    expect(cols).not.toContain('subtitle')
  })

  it('loses no value: a member with only a subtitle, only a title, and both each keep one title', async () => {
    // Seeded before 0120, as an older build left them: both columns exist.
    await applyMigrations({ before: '0120' })
    await insertBoth('only-subtitle', { title: null, subtitle: 'Written by an older build' })
    await insertBoth('only-title', { title: 'Senior Policy Analyst, Elections', subtitle: null })
    await insertBoth('both-same', { title: 'Registrar', subtitle: 'Registrar' })
    await insertBoth('both-differ', { title: 'Current', subtitle: 'Stale' })
    await insertBoth('neither', { title: null, subtitle: null })

    await applyMigrations()

    expect(await columns()).not.toContain('subtitle')
    expect(await titles()).toEqual([
      { id: 'both-differ', title: 'Current' },
      { id: 'both-same', title: 'Registrar' },
      { id: 'neither', title: null },
      { id: 'only-subtitle', title: 'Written by an older build' },
      { id: 'only-title', title: 'Senior Policy Analyst, Elections' },
    ])
  })

  it('does not copy again: a title cleared after the backfill stays cleared', async () => {
    await applyMigrations({ before: '0128' })
    // After 0120, a member clears their title in the current build, which never
    // touches subtitle, so the old value is still sitting in subtitle.
    await insertBoth('cleared', { title: null, subtitle: 'Old title' })

    await applyMigrations()

    expect(await columns()).not.toContain('subtitle')
    expect(await titles()).toEqual([{ id: 'cleared', title: null }])
  })

  it('runs on a database with no users', async () => {
    await applyMigrations()
    expect(await titles()).toEqual([])
    expect(await columns()).not.toContain('subtitle')
  })

  it('keeps every other column of a member, and the rows that point at them', async () => {
    await applyMigrations({ before: '0128' })
    await env.DB.prepare('INSERT INTO users (id, email, name, role, title, subtitle, can_vote) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind('u1', 'u1@example.com', 'Una', 'admin', 'Town Clerk', 'Town Clerk', 0).run()
    // Before 0130 the login table is still called sessions.
    await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1', 'u1', 'hash-u1', '2999-01-01')").run()
    const otherColumns = (await columns()).filter(c => c !== 'subtitle').join(', ')
    const before = await env.DB.prepare(`SELECT ${otherColumns} FROM users WHERE id = ?`).bind('u1').first()

    await applyMigrations()

    expect(await env.DB.prepare(`SELECT ${otherColumns} FROM users WHERE id = ?`).bind('u1').first()).toEqual(before)
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ?').bind('u1').first()).toEqual({ n: 1 })
  })

  it('refuses a write that still names subtitle, so a stray old query fails loudly instead of writing nowhere', async () => {
    await applyMigrations()
    await expect(
      env.DB.prepare('INSERT INTO users (id, email, name, subtitle) VALUES (?, ?, ?, ?)').bind('late', 'late@example.com', 'late', 'x').run(),
    ).rejects.toThrow(/subtitle/)
  })
})
