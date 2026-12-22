import { expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { resetDb, applyMigrations, seedUser, seedSession, stubFetch } from '../helpers'
import { app } from '../../src/index'

it('upgrades a live date-only gate without changing who needs to accept', async () => {
  stubFetch()
  await resetDb()
  await applyMigrations({ before: '0137' })
  const cookies: string[] = []
  for (const [i, date] of ['2026-01-01', '2025-12-01', null].entries()) {
    const id = await seedUser({ email: 'member' + i + '@example.org', role: 'member' })
    cookies.push('session=' + await seedSession(id))
    if (date) await env.DB.prepare('INSERT INTO terms_acceptances (id, user_id, terms_updated) VALUES (?, ?, ?)')
      .bind(crypto.randomUUID(), id, date).run()
  }
  const statuses = () => Promise.all(cookies.map(async Cookie => (await app.request('/api/stats/sidebar',
    { headers: { Cookie } }, { ...env, LEGAL_TERMS_UPDATED: '2026-01-01' })).status))
  const before = await statuses()
  expect(before).toEqual([200, 403, 403])
  const history = await env.DB.prepare('SELECT * FROM terms_acceptances ORDER BY id').all()
  await applyMigrations()
  await env.DB.prepare("INSERT INTO legal_revisions VALUES (?, 'Terms'), (?, 'Privacy')")
    .bind('a'.repeat(64), 'b'.repeat(64)).run()
  await env.DB.prepare('INSERT INTO legal_publications (terms_hash, privacy_hash, terms_updated) VALUES (?, ?, ?)')
    .bind('a'.repeat(64), 'b'.repeat(64), '2026-01-01').run()
  expect(await statuses()).toEqual(before)
  const after = await env.DB.prepare('SELECT * FROM terms_acceptances ORDER BY id').all()
  expect(after.results).toEqual(history.results.map(row => ({ ...row, terms_hash: null, privacy_hash: null })))
})
