import { describe, it, expect, vi, afterEach } from 'vitest'
import { centralFetch } from '../../src/lib/centralFetch'
import type { Env } from '../../src/types'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('centralFetch', () => {
  it('does NOT attach x-admin-secret on the service-binding path', async () => {
    let captured: Request | undefined
    const env = {
      CENTRAL: {
        fetch: (req: Request) => {
          captured = req
          return Promise.resolve(new Response('ok'))
        },
      },
      CENTRAL_ADMIN_SECRET: 'should-not-be-sent',
      CENTRAL_API_URL: 'http://unused',
    } as unknown as Env

    await centralFetch(env, '/tenants/seed-session/ri', { method: 'POST' })

    expect(captured).toBeDefined()
    expect(captured!.headers.get('x-admin-secret')).toBeNull()
    // Machine API now lives under /api/* on central (callers still pass the bare path).
    expect(new URL(captured!.url).pathname).toBe('/api/tenants/seed-session/ri')
  })

  it('attaches x-admin-secret on the HTTP fallback path (local dev, no binding)', async () => {
    let capturedInit: RequestInit | undefined
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      capturedInit = init
      return Promise.resolve(new Response('ok'))
    })
    vi.stubGlobal('fetch', fetchMock)

    const env = {
      CENTRAL: undefined,
      CENTRAL_ADMIN_SECRET: 'local-secret',
      CENTRAL_API_URL: 'http://localhost:8788',
    } as unknown as Env

    await centralFetch(env, '/bills/abc', { method: 'GET' })

    const headers = capturedInit?.headers as Record<string, string>
    expect(headers['x-admin-secret']).toBe('local-secret')
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:8788/api/bills/abc', expect.anything())
  })

  // Release 2 of the neutral handle rename (#305): every request says the
  // instance reads neutral handles, so central names bills to it as `bill:<n>`
  // in what it answers. An older instance sends no header and gets `legiscan:<n>`.
  it('says it reads neutral handles on the service-binding path', async () => {
    let captured: Request | undefined
    const env = { CENTRAL: { fetch: (req: Request) => { captured = req; return Promise.resolve(new Response('ok')) } } } as unknown as Env
    await centralFetch(env, '/bills/legiscan:1')
    expect(captured!.headers.get('x-handle-form')).toBe('neutral')
  })

  it('keeps the caller\'s own headers beside it on the service-binding path', async () => {
    let captured: Request | undefined
    const env = { CENTRAL: { fetch: (req: Request) => { captured = req; return Promise.resolve(new Response('ok')) } } } as unknown as Env
    await centralFetch(env, '/tenants/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    expect(captured!.headers.get('content-type')).toBe('application/json')
    expect(captured!.headers.get('x-handle-form')).toBe('neutral')
    expect(captured!.method).toBe('POST')
  })

  it('says it reads neutral handles on the HTTP fallback path, beside the secret and the caller\'s headers', async () => {
    let capturedInit: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => { capturedInit = init; return Promise.resolve(new Response('ok')) }))
    const env = { CENTRAL: undefined, CENTRAL_ADMIN_SECRET: 's', CENTRAL_API_URL: 'http://localhost:8788' } as unknown as Env
    await centralFetch(env, '/tenants/register', { method: 'POST', headers: { 'Content-Type': 'application/json' } })
    const headers = new Headers(capturedInit?.headers)
    expect(headers.get('x-handle-form')).toBe('neutral')
    expect(headers.get('x-admin-secret')).toBe('s')
    expect(headers.get('content-type')).toBe('application/json')
  })

  describe('refuses a path that could leave the route the caller meant', () => {
    const refused = [
      '/bills/../admin/superadmin/emails',
      '/bills/./x',
      '/bills/x/..',
      '/..',
      '/bills/..?x=1',
      '/bills/%2e%2e/admin',
      '/bills/%2E%2e/admin',
      '/bills/.%2e/admin',
      '/bills/..%2fadmin/superadmin/emails',
      '/bills/..%2Fadmin',
      '/bills/a%2fb',
      '/bills/a%2Fb',
      '/bills/x%2e',
      '/bills\\..\\admin',
      '/bills/a\nb',
      '/bills/a\rb',
      '/bills/a\u0000b',
      '/bills/a\tb',
      '/bills/a\u007fb',
      '/bills/x?q=a\nb',
    ]

    it.each(refused)('%j: throws and sends nothing, on either path', async (path) => {
      const bound = vi.fn(() => Promise.resolve(new Response('ok')))
      const global = vi.fn(() => Promise.resolve(new Response('ok')))
      vi.stubGlobal('fetch', global)
      const withBinding = { CENTRAL: { fetch: bound } } as unknown as Env
      const withUrl = { CENTRAL: undefined, CENTRAL_ADMIN_SECRET: 's', CENTRAL_API_URL: 'http://localhost:8788' } as unknown as Env
      await expect(centralFetch(withBinding, path)).rejects.toThrow(/central path/)
      await expect(centralFetch(withUrl, path)).rejects.toThrow(/central path/)
      expect(bound).not.toHaveBeenCalled()
      expect(global).not.toHaveBeenCalled()
    })

    it('keeps the refused path, and any control character in it, out of the error message', async () => {
      const env = { CENTRAL: { fetch: vi.fn() } } as unknown as Env
      await expect(centralFetch(env, '/bills/a\nb')).rejects.toThrow(/^[^\n]*$/)
    })

    const allowed = [
      '/bills/legiscan:1',
      '/bills/legiscan:1/text/12?view=1',
      '/bills/sessions?state=N%2FJ',
      '/bills/labels?state=NJ&q=..',
      '/tenants/acme.v2/body-events?from=2025-01-01&to=2025-02-01',
      '/tenants/current-session/TX',
      '/bills/a.b/c..d',
      '/admin/superadmin/check',
    ]

    it.each(allowed)('%j: still goes through', async (path) => {
      const bound = vi.fn((_req: Request) => Promise.resolve(new Response('ok')))
      const env = { CENTRAL: { fetch: bound } } as unknown as Env
      await centralFetch(env, path)
      expect(bound).toHaveBeenCalledTimes(1)
      expect(new URL(bound.mock.calls[0][0].url).pathname.startsWith('/api/')).toBe(true)
    })
  })
})
