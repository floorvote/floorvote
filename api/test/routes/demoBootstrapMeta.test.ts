import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, appFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { associationConfig } from '../../src/db/schema'
import { demoOffsetDays } from '../../src/lib/demoClock'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { withDemoBootstrap } from '../../src/lib/demoBootstrap'
import type { Env } from '../../src/types'

// A dated demo (#1139) writes its date, offset, and organization into the app's HTML as <meta>
// tags so the first render needs no /config. Everything else returns the asset's bytes untouched.
const HTML = '<!doctype html><html><head><title>FloorVote</title></head><body><div id="root"></div></body></html>'
const withAssets = (bindings: object) => ({
  ...env,
  ...bindings,
  ASSETS: { fetch: async () => new Response(HTML, { headers: { 'content-type': 'text/html; charset=utf-8' } }) } as unknown as Fetcher,
})
const DATED = { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan-2026-03' }

beforeEach(async () => {
  await clearDb()
  // The demo's auto-login session belongs to this user.
  await env.DB.prepare("INSERT OR IGNORE INTO users (id, email, name, role) VALUES ('demo-user', 'demo@example.com', 'Demo User', 'admin')").run()
})

describe('demo HTML bootstrap meta', () => {
  it('injects the date, offset, and organization on a dated demo, and never caches the page', async () => {
    await getDb(env.DB).insert(associationConfig).values({ key: 'association_name', value: JSON.stringify('Demo — Lake "Michigan" Alliance') }).onConflictDoUpdate({ target: associationConfig.key, set: { value: JSON.stringify('Demo — Lake "Michigan" Alliance') } })
    const res = await appFetch('http://x/bills', {}, withAssets(DATED))
    const body = await res.text()
    const seed = DEMO_SEEDS['lake-michigan-2026-03']
    expect(body).toContain('<meta name="fv-demo-date" content="2026-03-06">')
    expect(body).toContain(`<meta name="fv-demo-offset-days" content="${demoOffsetDays(seed)}">`)
    expect(body).toContain('<meta name="fv-demo-org" content="Demo — Lake &quot;Michigan&quot; Alliance">')
    expect(body).toContain('<div id="root">')
    expect(res.headers.get('cache-control')).toBe('no-store, no-cache')
  })

  it('carries the welcome line and tour stops as one JSON tag, so the welcome needs no /config either (#1284)', async () => {
    const res = await appFetch('http://x/bills', {}, withAssets(DATED))
    const body = await res.text()
    const seed = DEMO_SEEDS['lake-michigan-2026-03']
    const m = body.match(/<meta name="fv-demo-guide" content="([^"]*)">/)
    expect(m).not.toBeNull()
    const json = m![1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
    expect(seed.tourClosing).toBeDefined()
    expect(JSON.parse(json)).toEqual({ welcome: seed.welcome, tour: seed.tour, tourClosing: seed.tourClosing })
  })

  it.each([
    ['a non-demo instance', {}],
    ['an undated demo', { DEMO_MODE: 'true', DEMO_SEED: 'lake-michigan' }],
  ])('leaves the HTML byte for byte alone on %s', async (_n, bindings) => {
    const res = await appFetch('http://x/bills', {}, withAssets(bindings))
    expect(await res.text()).toBe(HTML)
  })

  it('does not touch a non-HTML asset on a dated demo', async () => {
    const js = 'console.log(1)'
    const b = { ...withAssets(DATED), ASSETS: { fetch: async () => new Response(js, { headers: { 'content-type': 'text/javascript' } }) } as unknown as Fetcher }
    const res = await appFetch('http://x/assets/a.js', {}, b)
    expect(await res.text()).toBe(js)
  })

  // The tags are a head start, not the source: /config still answers. A failed read must not cost the page.
  it('serves the page untouched when the organization name cannot be read', async () => {
    const broken = { ...env, ...DATED, DB: { prepare: () => { throw new Error('D1 is down') } } } as unknown as Env
    const res = await withDemoBootstrap(new Response(HTML, { headers: { 'content-type': 'text/html' } }), broken)
    expect(await res.text()).toBe(HTML)
  })
})
