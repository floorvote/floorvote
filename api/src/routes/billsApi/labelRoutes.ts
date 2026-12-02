import { Hono } from 'hono'
import { centralFetch } from '../../lib/centralFetch'
import type { AppEnv } from '../../types'

export function registerLabelRoutes(router: Hono<AppEnv>) {
  // GET /bills/labels?state=XX — labels for a state's statuses, bill types, and
  // event types, plus its display details (calendar name, whether it has
  // events), from the vocabulary of the provider central reads the state from.
  // None carries an explainer: FloorVote writes no text about what they mean.
  // The web app no longer calls it.
  router.get('/labels', async (c) => {
    const state = c.req.query('state')?.toUpperCase() ?? ''
    if (!/^[A-Z]{2}$/.test(state)) return c.json({ error: 'state is required' }, 400)

    const upstream = await centralFetch(c.env, `/bills/labels?state=${state}`)
    if (!upstream.ok) return c.json({ error: 'Labels not available' }, 502)

    // Vocabularies change only when central is deployed.
    return c.json(await upstream.json(), 200, { 'Cache-Control': 'private, max-age=3600' })
  })
}
