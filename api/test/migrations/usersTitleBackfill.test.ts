import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations } from '../helpers'

// Migration 0120 is the first half of finishing the rename of users.subtitle to
// users.title (#539, #564). 0105 added `title` and kept `subtitle`. 0120 copies
// any `subtitle` that has no `title` across and KEEPS `subtitle`, because a
// deploy applies migrations before it swaps the Worker, and the build still
// serving selects every users column. Migration 0128 drops the column (#564),
// so these tests stop just before it (test/migrations/usersSubtitleDrop.test.ts
// covers the drop).
const UP_TO_THE_DROP = { before: '0128' }

describe('migration 0120_users_title_backfill', () => {
  beforeEach(async () => {
    await resetDb()
    // The database as it stands before the backfill: both columns exist.
    await applyMigrations({ before: '0120' })
  })

  const insert = (id: string, { title, subtitle }: { title: string | null; subtitle: string | null }) =>
    env.DB.prepare('INSERT INTO users (id, email, name, title, subtitle) VALUES (?, ?, ?, ?, ?)')
      .bind(id, `${id}@example.com`, id, title, subtitle).run()
  const columns = async () => (await env.DB.prepare('PRAGMA table_info(users)').all<{ name: string }>()).results.map(c => c.name)
  const titles = async () => (await env.DB.prepare('SELECT id, title FROM users ORDER BY id').all()).results
  const subtitles = async () => (await env.DB.prepare('SELECT id, subtitle FROM users ORDER BY id').all()).results

  it('keeps both users.title and users.subtitle, so the build still serving keeps working', async () => {
    await applyMigrations(UP_TO_THE_DROP)
    expect(await columns()).toEqual(expect.arrayContaining(['title', 'subtitle']))
  })

  it('loses no value: a member with only a subtitle, only a title, and both each end with one title', async () => {
    await insert('only-subtitle', { title: null, subtitle: 'Written by an older build' })
    await insert('only-title', { title: 'Senior Policy Analyst, Elections', subtitle: null })
    await insert('both-same', { title: 'Registrar', subtitle: 'Registrar' })

    await applyMigrations(UP_TO_THE_DROP)

    expect(await titles()).toEqual([
      { id: 'both-same', title: 'Registrar' },
      { id: 'only-subtitle', title: 'Written by an older build' },
      { id: 'only-title', title: 'Senior Policy Analyst, Elections' },
    ])
  })

  it('never overwrites a title with a different subtitle: the title wins', async () => {
    await insert('differ', { title: 'Current', subtitle: 'Stale' })
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([{ id: 'differ', title: 'Current' }])
  })

  it('leaves every subtitle as it was, since the drop is a later migration', async () => {
    await insert('only-subtitle', { title: null, subtitle: 'Written by an older build' })
    await insert('differ', { title: 'Current', subtitle: 'Stale' })
    await insert('neither', { title: null, subtitle: null })
    await applyMigrations(UP_TO_THE_DROP)
    expect(await subtitles()).toEqual([
      { id: 'differ', subtitle: 'Stale' },
      { id: 'neither', subtitle: null },
      { id: 'only-subtitle', subtitle: 'Written by an older build' },
    ])
  })

  it('leaves a member with neither a title nor a subtitle with a null title', async () => {
    await insert('neither', { title: null, subtitle: null })
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([{ id: 'neither', title: null }])
  })

  it('copies an empty-string subtitle into a null title verbatim, and leaves an empty title alone', async () => {
    await insert('blank-subtitle', { title: null, subtitle: '' })
    await insert('blank-title', { title: '', subtitle: 'Ignored' })
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([
      { id: 'blank-subtitle', title: '' },
      { id: 'blank-title', title: '' },
    ])
  })

  it('carries non-ASCII and long titles across unchanged', async () => {
    const long = 'x'.repeat(200)
    await insert('unicode', { title: null, subtitle: 'Clerk · Cranston — Ward 5' })
    await insert('long', { title: null, subtitle: long })
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([
      { id: 'long', title: long },
      { id: 'unicode', title: 'Clerk · Cranston — Ward 5' },
    ])
  })

  it('runs on a database with no users', async () => {
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([])
    expect(await columns()).toEqual(expect.arrayContaining(['title', 'subtitle']))
  })

  it('keeps every other column of a member, and the rows that point at them', async () => {
    await env.DB.prepare('INSERT INTO users (id, email, name, role, subtitle, can_vote) VALUES (?, ?, ?, ?, ?, ?)')
      .bind('u1', 'u1@example.com', 'Una', 'admin', 'Town Clerk', 0).run()
    // Before 0130 the login table is still called sessions.
    await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES ('s1', 'u1', 'hash-u1', '2999-01-01')").run()
    const before = await env.DB.prepare('SELECT id, email, name, role, can_vote, created_at, last_active FROM users WHERE id = ?').bind('u1').first()

    await applyMigrations(UP_TO_THE_DROP)

    expect(await env.DB.prepare('SELECT id, email, name, role, can_vote, created_at, last_active FROM users WHERE id = ?').bind('u1').first()).toEqual(before)
    expect(await env.DB.prepare('SELECT title FROM users WHERE id = ?').bind('u1').first()).toEqual({ title: 'Town Clerk' })
    expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind('u1').first()).toEqual({ n: 1 })
  })

  it('is recorded as applied once, so a second run changes nothing', async () => {
    await insert('u', { title: null, subtitle: 'Once' })
    await applyMigrations(UP_TO_THE_DROP)
    // A title cleared after the backfill stays cleared: the migration does not run again.
    await env.DB.prepare('UPDATE users SET title = NULL WHERE id = ?').bind('u').run()
    await applyMigrations(UP_TO_THE_DROP)
    expect(await titles()).toEqual([{ id: 'u', title: null }])
    const applied = (await env.DB.prepare('SELECT name FROM d1_migrations WHERE name = ?').bind('0120_users_title_backfill').all()).results
    expect(applied).toHaveLength(1)
  })

  it('still accepts the previous build\'s inserts and updates of subtitle after the migration', async () => {
    await applyMigrations(UP_TO_THE_DROP)
    await env.DB.prepare('INSERT INTO users (id, email, name, subtitle) VALUES (?, ?, ?, ?)').bind('late', 'late@example.com', 'late', 'Written by the previous build').run()
    await env.DB.prepare('UPDATE users SET subtitle = ? WHERE id = ?').bind('Edited', 'late').run()
    expect(await subtitles()).toEqual([{ id: 'late', subtitle: 'Edited' }])
  })
})
