import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { eq } from 'drizzle-orm'
import { clearDb, seedUser, seedSession, appFetch, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { users } from '../../src/db/schema'

beforeEach(() => { stubFetch() })

async function patchMe(token: string, body: unknown) {
  return appFetch('/api/users/me', {
    method: 'PATCH',
    headers: { Cookie: `session=${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

async function me(token: string) {
  const res = await appFetch('/api/auth/me', { headers: { Cookie: `session=${token}` } })
  return await res.json() as Record<string, unknown>
}

describe('Profile prompt dismissal', () => {
  let id: string
  let token: string

  beforeEach(async () => {
    await clearDb()
    id = await seedUser({ name: '' })
    token = await seedSession(id)
  })

  it('reports the prompt as not dismissed for a new member', async () => {
    expect((await me(token)).profilePromptDismissed).toBe(false)
  })

  it('stores the dismissal time when the member dismisses it', async () => {
    const res = await patchMe(token, { profilePromptDismissed: true })
    expect(res.status).toBe(200)
    const row = await getDb(env.DB).select({ at: users.profilePromptDismissedAt }).from(users).where(eq(users.id, id)).get()
    expect(row?.at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  it('reports the prompt as dismissed on a fresh load after dismissal', async () => {
    await patchMe(token, { profilePromptDismissed: true })
    expect((await me(token)).profilePromptDismissed).toBe(true)
  })

  it('leaves the name and title alone when only dismissing', async () => {
    await patchMe(token, { title: 'Clerk' })
    await patchMe(token, { profilePromptDismissed: true })
    expect((await me(token)).title).toBe('Clerk')
  })
})
