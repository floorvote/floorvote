import { Hono } from 'hono'
import { eq } from 'drizzle-orm'
import { getDb } from '../../db/client'
import { bills } from '../../db/schema'
import { centralFetch } from '../../lib/centralFetch'
import { legacyHandle } from '../../../../shared/billHandle'
import type { AppEnv } from '../../types'

// Central's document ids are positive integers (LegiScan's, and the offset ids the
// other providers mint), so anything else is not a document and never reaches central.
const DOC_ID = /^\d{1,15}$/

// Central stores bill text as HTML or PDF and serves it as exactly those two types.
function textContentType(upstream: Response): string | null {
  const type = (upstream.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase()
  if (type === 'application/pdf') return 'application/pdf'
  if (type === 'text/html') return 'text/html; charset=utf-8'
  return null
}

export function registerTextRoutes(router: Hono<AppEnv>) {
  // GET /bills/:id/text/:docId — proxy to central R2 via Service Binding
  router.get('/:id/text/:docId', async (c) => {
    const db = getDb(c.env.DB)
    const { id, docId } = c.req.param()
    if (!DOC_ID.test(docId)) return c.json({ error: 'invalid doc id' }, 400)

    const bill = await db.select({ externalId: bills.externalId }).from(bills).where(eq(bills.id, id)).get()
    if (!bill?.externalId) return c.json({ error: 'Text not available' }, 404)

    const upstream = await centralFetch(c.env, `/bills/${legacyHandle(bill.externalId)}/text/${docId}`)

    if (!upstream.ok) return c.json({ error: 'Text not available' }, 404)

    const contentType = textContentType(upstream)
    if (!contentType) return c.json({ error: 'Text not available' }, 404)

    // Opened as its own tab, provider HTML must not act as a page of this instance:
    // `sandbox` gives it an opaque origin with no forms or top navigation. c.header
    // replaces the app-wide CSP that the security middleware set (a fresh Response
    // would be overwritten by it). A PDF is not sandboxed, since browsers refuse to
    // show a PDF under `sandbox`, and it has no markup to run.
    c.header('X-Content-Type-Options', 'nosniff')
    if (contentType !== 'application/pdf') c.header('Content-Security-Policy', 'sandbox')
    c.header('Content-Disposition', 'inline')
    c.header('Content-Type', contentType)
    return c.newResponse(upstream.body as ReadableStream, 200)
  })
}
