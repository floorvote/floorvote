import { Hono } from 'hono'
import { eq, asc } from 'drizzle-orm'
import { requireAuth } from '../middleware/auth'
import { getDb } from '../db/client'
import { associationConfig, customFieldDefinitions } from '../db/schema'
import { ensureAssociationName, associationNameFrom } from '../lib/associationName'
import { getAccountDeletionEnabled } from '../lib/accountDeletion'
import { notificationEmailsEnabled, readWeekAheadDay } from '../lib/notificationEmails'
import { attachmentsEnabled, discussionOn, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_COMMENT } from '../discussion'
import { loadEffectiveTaxonomy } from '../lib/taxonomy'
import { centralFetch } from '../lib/centralFetch'
import { readCentralDashboardUrl, readStateAttribution, readStateCapabilities } from '../lib/bodyEvents'
import { resolveOrgNoun } from '../../../shared/orgNoun'
import { parseEmailList } from '../../../shared/operator'
import type { AppEnv } from '../types'
import { errorText } from '../../../shared/errorText'
import { datedDemo, datedDemoGuide } from '../lib/demoClock'

export const configRouter = new Hono<AppEnv>()

function safeJsonParse(raw: string | null): string[] | null {
  if (!raw) return null
  try { return JSON.parse(raw) } catch { return null }
}

// Whether the UI should show per-bill state labels, derived from coverage intent.
// STATE-scoped instance ⇒ always single-state. A STATE="" instance with no coverage
// row — or an unparseable one — is treated as wildcard ("*"), matching
// registerWithCentral (api/src/cron/sync.ts), which defaults missing coverage to ['*'].
export function computeMultiState(state: string | undefined, coverageRaw: string | undefined): boolean {
  if (state) return false
  if (coverageRaw == null) return true
  let coverage: string[]
  try {
    coverage = JSON.parse(coverageRaw) as string[]
  } catch {
    return true // unparseable coverage ⇒ same "unknown" default as a missing row
  }
  return coverage.includes('*') || coverage.length > 1
}

configRouter.use('*', requireAuth)

const DEFAULT_POSITION_VOCABULARY = ['Support', 'Oppose', 'Amend', 'Monitor', 'No Position']

// GET /config — public (auth required, not admin)
configRouter.get('/', async (c) => {
  const db = getDb(c.env.DB)
  await ensureAssociationName(c.env, db)
  const accountDeletionEnabled = await getAccountDeletionEnabled(db)

  const [nameRow, sessionsRow, posLabelRow, coverageRow, posVocabRow, modulesRow, orgNounRow, demoBannerRow, demoResetAtRow, taxonomyItems, knownCapabilities, knownAttribution, centralDashboardUrl, emailsOn, weekAheadDay, sidebarLinksRow] = await Promise.all([
    db.select().from(associationConfig).where(eq(associationConfig.key, 'association_name')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'sessions')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'position_label')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'state_coverage')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'position_vocabulary')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'modules')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'org_noun')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'demo_banner')).get(),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'demo_reset_at')).get(),
    loadEffectiveTaxonomy(db),
    readStateCapabilities(db),
    readStateAttribution(db),
    readCentralDashboardUrl(db),
    // Every signed-in person's Notifications page shows the admin's switch and the week ahead day.
    notificationEmailsEnabled(db),
    readWeekAheadDay(db),
    db.select().from(associationConfig).where(eq(associationConfig.key, 'sidebar_links')).get(),
  ])

  const associationName = associationNameFrom(nameRow, c.env)

  const positionVocabulary: string[] = safeJsonParse(posVocabRow?.value ?? null) ?? DEFAULT_POSITION_VOCABULARY

  type NormalizedSession = {
    identifier: string
    name: string
    classification: string
    startDate: string
    endDate: string
  }
  type SessionsCache = { data: NormalizedSession[]; cachedAt: string }
  const SESSION_TTL_MS = 24 * 60 * 60 * 1000
  let sessions: NormalizedSession[] = []
  let shouldRefreshSessions = false
  if (sessionsRow) {
    try {
      const parsed = JSON.parse(sessionsRow.value) as SessionsCache | NormalizedSession[]
      if (Array.isArray(parsed)) {
        // Legacy format — missing cachedAt, force refresh
        sessions = parsed
        shouldRefreshSessions = true
      } else {
        sessions = parsed.data
        shouldRefreshSessions = Date.now() - new Date(parsed.cachedAt).getTime() > SESSION_TTL_MS
      }
    } catch {
      sessions = []
      shouldRefreshSessions = true
    }
  } else {
    shouldRefreshSessions = true
  }

  if (shouldRefreshSessions && c.env.STATE && c.env.CENTRAL_API_URL) {
    // Sessions stale or missing — fetch from central and cache for 24h
    try {
      const res = await centralFetch(c.env, `/bills/sessions?state=${encodeURIComponent(c.env.STATE)}`)
      if (res.ok) {
        const data = await res.json<{ sessions: NormalizedSession[] }>()
        sessions = data.sessions ?? []
        if (sessions.length > 0) {
          const cache: SessionsCache = { data: sessions, cachedAt: new Date().toISOString() } // ts-write-ok: cache metadata inside a JSON config blob, never SQL-sorted
          await db.insert(associationConfig)
            .values({ key: 'sessions', value: JSON.stringify(cache) })
            .onConflictDoUpdate({ target: associationConfig.key, set: { value: JSON.stringify(cache) } })
        }
      } else {
        console.error(`[config] central sessions returned ${res.status}: ${await res.text().catch(() => '(no body)')}`)
      }
    } catch (err) {
      console.error('[config] central sessions fetch failed:', errorText(err), err)
    }
  }

  // Derive covered states
  let states: string[] = []
  if (c.env.STATE) {
    states = [c.env.STATE]
  } else if (coverageRow) {
    try {
      states = JSON.parse(coverageRow.value) as string[]
    } catch {
      states = []
    }
  }

  const multiState = computeMultiState(c.env.STATE, coverageRow?.value)

  // What each covered state's data can do, by state, from central's provider
  // for it (lib/bodyEvents.ts keeps it fresh): gate features on these, never on
  // a state's name. A state left out has none.
  const coversAll = !c.env.STATE && (!coverageRow || states.includes('*'))
  const capabilities = Object.fromEntries(Object.entries(knownCapabilities?.data ?? {})
    .filter(([state]) => coversAll || states.includes(state)))

  const orgNoun = resolveOrgNoun(
    orgNounRow?.value ? JSON.parse(orgNounRow.value) as string : null,
    posLabelRow?.value ? JSON.parse(posLabelRow.value) as string : null,
  )

  let instanceDomains: Record<string, string> = {}
  if (c.env.INSTANCE_DOMAINS) {
    try {
      instanceDomains = JSON.parse(c.env.INSTANCE_DOMAINS) as Record<string, string>
    } catch {
      console.error('[config] invalid INSTANCE_DOMAINS JSON')
    }
  }

  const demoMode = c.env.DEMO_MODE === 'true'
  // No superadmin exemption: nobody edits a demo through the GUI, and
  // POST /api/internal/demo-reset is the repair mechanism.
  const demoLocked = demoMode

  // Modules can be `Record<string, boolean>` (legacy) or
  // `Record<string, { enabled: boolean, settings?: Record<string, unknown> }>` (new).
  // Pass through opaquely — clients handle both shapes.
  let modules: Record<string, unknown> = {}
  if (modulesRow) {
    try {
      const parsed = JSON.parse(modulesRow.value) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        modules = parsed as Record<string, unknown>
      }
    } catch {
      // malformed JSON — fall through with modules = {}
    }
  }

  // NOTE: sourceUrl is deliberately NOT normalized to '' like its neighbours
  // above. It carries three states and the frontend needs all three: absent
  // means "operator said nothing, use the built-in default", '' means "operator
  // has no source to offer, show the license notice without a link", and a URL
  // overrides. Collapsing unset into '' here would silently turn every
  // unconfigured tenant into the suppressed case and strip its source offer,
  // with every test still green. Leave it un-normalized.
  const operator = {
    name: c.env.OPERATOR_NAME ?? '',
    url: c.env.OPERATOR_URL ?? '',
    contactEmails: parseEmailList(c.env.OPERATOR_CONTACT_EMAILS),
    sourceUrl: c.env.OPERATOR_SOURCE_URL,
  }

  // Which data providers the footer credits. Central decides the source per
  // state (lib/stateProviders.ts) and each provider declares its own credit, so
  // the instance is told (lib/bodyEvents.ts keeps it fresh). Until central has
  // answered, or when it names no provider, it is left out, so the client can
  // tell "not known yet" from "LegiScan only": the footer then credits LegiScan,
  // the default provider (OperatorBranding.tsx), so the CC BY credit never
  // lapses, and the Stage filter stays offered (web/src/lib/capabilities.ts).
  const attribution = knownAttribution && knownAttribution.providers.length > 0 ? knownAttribution : undefined

  let sidebarLinks: { label: string; url: string }[] = []
  if (sidebarLinksRow) {
    try {
      const parsed = JSON.parse(sidebarLinksRow.value) as unknown
      if (Array.isArray(parsed)) {
        sidebarLinks = parsed.filter((l): l is { label: string; url: string } =>
          !!l && typeof l.label === 'string' && typeof l.url === 'string' && l.url.startsWith('https://'))
      }
    } catch {
      // malformed JSON: fall through with no links
    }
  }

  const tagTaxonomy = taxonomyItems.map(t => t.name)

  let demoBanner: string | undefined
  if (demoBannerRow) {
    try {
      demoBanner = JSON.parse(demoBannerRow.value) as string
    } catch {
      demoBanner = demoBannerRow.value
    }
  }

  // Stamped by runDemoReset on every reset. The client uses it purely as an
  // opaque epoch to namespace per-browser demo read state, so that the four-a-day
  // reset — which re-lights the seeded mentions server-side — also clears the
  // local record of having read them. Undefined on a tenant that has never been
  // reset, and on every non-demo tenant.
  const demoResetAt = demoResetAtRow?.value

  // The Demo date and its offset from the real day, only on a demo whose seed declares one. The
  // client measures its relative times from the real clock minus the offset; every other
  // instance leaves both out and reads the real clock.
  const dated = datedDemo(c.env)
  // What the welcome and the tour of a dated demo say (#1284); a seed with neither sends neither.
  const guide = datedDemoGuide(c.env)

  return c.json({ associationName, positionVocabulary, state: c.env.STATE ?? '', states, multiState, sessions, orgNoun, instanceDomains, demoMode, demoLocked, demoResetAt, ...(dated ? { demoDate: dated.date, demoOffsetDays: dated.offsetDays } : {}), ...(dated ? { demoWelcome: guide.welcome, demoTour: guide.tour, demoTourClosing: guide.tourClosing } : {}), modules, operator, attribution, centralDashboardUrl: centralDashboardUrl ?? undefined, accountDeletionEnabled, notificationEmailsEnabled: emailsOn, weekAheadDay, sidebarLinks, tagTaxonomy, demoBanner, capabilities,
    // Whether the instance shows team discussion, comments and member votes (#1172). The app hides them when false.
    discussion: discussionOn(c.env),
    // Comment attachments (#465): their limits, or null while they are off.
    attachments: attachmentsEnabled(c.env) ? { maxBytes: MAX_ATTACHMENT_BYTES, maxPerComment: MAX_ATTACHMENTS_PER_COMMENT } : null,
  })
})

// GET /config/sessions?state=NJ — per-state session list, proxied from central
configRouter.get('/sessions', async (c) => {
  const state = c.req.query('state')
  if (!state) return c.json({ error: 'state is required' }, 400)
  try {
    const res = await centralFetch(c.env, `/bills/sessions?state=${encodeURIComponent(state)}`)
    if (!res.ok) {
      console.error(`[config/sessions] central returned ${res.status}: ${await res.text().catch(() => '(no body)')}`)
      return c.json({ sessions: [] })
    }
    return c.json(await res.json())
  } catch (err) {
    console.error('[config/sessions] central fetch failed:', errorText(err), err)
    return c.json({ sessions: [] })
  }
})

// GET /config/custom-fields — public (authenticated) list of field definitions
configRouter.get('/custom-fields', async (c) => {
  const db = getDb(c.env.DB)
  const fields = await db
    .select()
    .from(customFieldDefinitions)
    .orderBy(asc(customFieldDefinitions.displayOrder))
    .all()
  return c.json(fields.map(f => ({
    ...f,
    options: safeJsonParse(f.options),
  })))
})
