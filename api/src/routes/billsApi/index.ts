import { Hono } from 'hono'
import { requireAuth } from '../../middleware/auth'
import type { AppEnv } from '../../types'
import { registerBulkRoutes } from './bulkRoutes'
import { registerListRoutes } from './listRoutes'
import { registerLabelRoutes } from './labelRoutes'
import { registerLookupRoutes } from './lookupRoutes'
import { registerEngagementRoutes } from './engagementRoutes'
import { registerBillDiscussionRoutes } from '../../discussion/routes/billDiscussion'
import { registerDraftRoutes } from './draftRoutes'
import { registerTextRoutes } from './textRoutes'
import { registerGroupRoutes } from './groupRoutes'

export const billsApiRouter = new Hono<AppEnv>()

billsApiRouter.use('*', requireAuth)

// Route map (which module owns what). Registration order preserves the original
// single-file order: static GET routes (/bulk-values, /facets, /labels, /drafts,
// /draft-defaults, /draft-states, /resolve/*) are registered before the catch-all GET /:id so
// they can never be captured as an :id param. /drafts, /draft-defaults, and
// /draft-states all live in lookupRoutes.ts, next to /:id, so that ordering constraint stays
// local to one file instead of depending on module registration order here.
// Shared helpers: query.ts (filter/sort WHERE + ORDER BY), detail.ts
// (buildBillDetail — the composite bill payload).
registerBulkRoutes(billsApiRouter)        // POST /bulk, /bulk-dismiss, /bulk-delete, GET /bulk-values
registerListRoutes(billsApiRouter)        // GET / (list), GET /facets
registerLabelRoutes(billsApiRouter)       // GET /labels
registerLookupRoutes(billsApiRouter)      // GET /:id, GET /resolve/*, GET /drafts, GET /draft-defaults, GET /draft-states, GET /:id/changes
registerEngagementRoutes(billsApiRouter)  // position, note, custom-fields
registerBillDiscussionRoutes(billsApiRouter)  // votes, comments, mute
registerDraftRoutes(billsApiRouter)       // DELETE /:id, POST /draft, POST /:id/link, PATCH /:id/{draft,priority}
registerTextRoutes(billsApiRouter)        // GET /:id/text/:docId
registerGroupRoutes(billsApiRouter)       // POST /:id/group, POST /:id/split, GET /:id/split-preview (admins)
