import { describe, it, expect, vi, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig } from '../../src/db/schema'
import { eq } from 'drizzle-orm'

vi.mock('../../src/lib/centralFetch', () => ({
  centralFetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }),
}))

vi.mock('../../src/lib/email', async (importOriginal) =>
  (await import('../mail')).withFakeSender(await importOriginal<typeof import('../../src/lib/email')>()))

vi.mock('../../src/cron/sync', () => ({
  registerWithCentral: vi.fn().mockResolvedValue(undefined),
}))

const OVER_LENGTH = 'a'.repeat(61)
const OVER_WILDCARDS = 'a*b*c*d*e'

describe('keyword limits on the instance routes', () => {
  let cookie: string

  beforeEach(async () => {
    await clearDb()
    vi.clearAllMocks()
    await getDb(env.DB).delete(associationConfig)
    const adminId = await seedUser({ role: 'admin', email: 'admin@example.com', name: 'Admin User' })
    cookie = `session=${await seedSession(adminId)}`
  })

  function post(path: string, body: unknown, bindings: typeof env = env) {
    return app.request(path, {
      method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }, bindings)
  }

  async function saveKeywordsDirectly(keywords: string[]) {
    await getDb(env.DB).insert(associationConfig).values({ key: 'keywords', value: JSON.stringify(keywords) })
  }

  function limitMessage(...kws: string[]) {
    return `Each new keyword can be at most 60 characters with at most 3 wildcards (* or #): ${kws.map(k => `"${k}"`).join(', ')}.`
  }

  async function savedKeywords() {
    const row = await getDb(env.DB).select().from(associationConfig).where(eq(associationConfig.key, 'keywords')).get()
    return row ? JSON.parse(row.value) : null
  }

  describe('PUT /admin/config', () => {
    function put(keywords: unknown, extra: Record<string, unknown> = {}) {
      return app.request('/api/admin/config', {
        method: 'PUT', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ keywords, ...extra }),
      }, env)
    }

    it.each([OVER_LENGTH, OVER_WILDCARDS])('refuses a new %s, names it, and saves nothing', async (kw) => {
      const res = await put(['election', kw])
      expect(res.status).toBe(400)
      expect((await res.json() as { error: string }).error).toBe(limitMessage(kw))
      expect(await savedKeywords()).toBeNull()
    })

    it('accepts an over-cap keyword that is already saved, alongside an unrelated edit', async () => {
      await saveKeywordsDirectly(['election', OVER_WILDCARDS, OVER_LENGTH])
      const next = ['election', OVER_WILDCARDS, OVER_LENGTH, 'ballot*']
      const res = await put(next, { notification_emails_enabled: false })
      expect(res.status).toBe(200)
      expect(await savedKeywords()).toEqual(next)
    })

    it('refuses a new over-cap keyword beside saved over-cap ones, naming only the new one', async () => {
      await saveKeywordsDirectly(['election', OVER_WILDCARDS])
      const added = 'x*y*z*w*v'
      const res = await put(['election', OVER_WILDCARDS, added])
      expect(res.status).toBe(400)
      expect((await res.json() as { error: string }).error).toBe(limitMessage(added))
      expect(await savedKeywords()).toEqual(['election', OVER_WILDCARDS])
    })

    it('refuses more than 500 keywords and saves nothing', async () => {
      const res = await put(Array.from({ length: 501 }, (_, i) => `kw${i}`))
      expect(res.status).toBe(400)
      expect((await res.json() as { error: string }).error).toBe('A keyword list can hold at most 500 keywords.')
      expect(await savedKeywords()).toBeNull()
    })

    it('refuses a keyword list that is not a list of strings', async () => {
      expect((await put('election')).status).toBe(400)
      expect((await put([1, 2])).status).toBe(400)
      expect(await savedKeywords()).toBeNull()
    })

    it('saves keywords at the limits', async () => {
      const atLimits = ['a'.repeat(60), '*a*b*c']
      expect((await put(atLimits)).status).toBe(200)
      expect(await savedKeywords()).toEqual(atLimits)
    })
  })

  it('POST /admin/keyword-resync-preview refuses an over-cap keyword', async () => {
    await seedBill({ externalId: 'legiscan:1', title: 'Election Reform', matchType: null })
    for (const kw of [OVER_LENGTH, OVER_WILDCARDS]) {
      expect((await post('/api/admin/keyword-resync-preview', { keywords: ['election', kw] })).status).toBe(400)
    }
    expect((await post('/api/admin/keyword-resync-preview', { keywords: ['election'] })).status).toBe(200)
  })

  it('preview and summary accept an over-cap keyword that is already saved, and name a new one', async () => {
    await saveKeywordsDirectly(['election', OVER_WILDCARDS])
    for (const path of ['/api/admin/keyword-resync-preview', '/api/admin/keyword-match-summary']) {
      expect((await post(path, { keywords: ['election', OVER_WILDCARDS] })).status).toBe(200)
      const res = await post(path, { keywords: ['election', OVER_WILDCARDS, OVER_LENGTH] })
      expect(res.status).toBe(400)
      expect((await res.json() as { error: string }).error).toBe(limitMessage(OVER_LENGTH))
    }
  })

  it('refuses more than 500 keywords on the preview and summary routes, on a demo instance too', async () => {
    const many = Array.from({ length: 501 }, (_, i) => `kw${i}`)
    const demo = { ...env, DEMO_MODE: 'true' } as typeof env
    expect((await post('/api/admin/keyword-resync-preview', { keywords: many })).status).toBe(400)
    for (const bindings of [env, demo]) {
      const res = await post('/api/admin/keyword-match-summary', { keywords: many }, bindings)
      expect(res.status).toBe(400)
      expect((await res.json() as { error: string }).error).toContain('at most 500')
    }
    const ok = many.slice(0, 500)
    expect((await post('/api/admin/keyword-match-summary', { keywords: ok }, demo)).status).toBe(200)
  })

  it('POST /admin/keyword-match-summary refuses an over-cap keyword, on a demo instance too', async () => {
    const demo = { ...env, DEMO_MODE: 'true' } as typeof env
    for (const bindings of [env, demo]) {
      for (const kw of [OVER_LENGTH, OVER_WILDCARDS]) {
        const res = await post('/api/admin/keyword-match-summary', { keywords: ['election', kw] }, bindings)
        expect(res.status).toBe(400)
        expect((await res.json() as { error: string }).error).toContain('at most 60 characters')
      }
    }
    expect((await post('/api/admin/keyword-match-summary', { keywords: ['election'] })).status).toBe(200)
  })
})
