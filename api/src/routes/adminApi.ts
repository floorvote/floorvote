import { Hono, type Context } from 'hono'
import { engagedKeywordBillIds, staleKeywordOutcome, settleStaleKeywordBill, tellCentralMatchTypes } from '../lib/staleKeywordMatch'
import { groupsOf, settleUntrackedCompanions } from '../lib/untrackedAnalysis'
import { chunk } from '../lib/chunk'
import { eq, desc, sql, and, or, isNull, isNotNull, inArray, ne, gt, like } from 'drizzle-orm'
import { requireAuth, requireAdmin, requireOwner } from '../middleware/auth'
import { getDb } from '../db/client'
import { hasLoggedInSelect } from '../lib/loginHistory'
import { pendingInviteBounces } from '../lib/inviteBounces'
import { users, userSessions, magicLinks, associationConfig, bills, comments, commentReactions, memberVotes, notes, feedEvents, officialPositions, roles, userRoles, authEvents } from '../db/schema'
import { generateToken, hashToken } from '../lib/crypto'
import { sendSignInLinkLogged } from '../lib/signInLink'
import { notificationEmailsEnabled, readWeekAheadDay, digestDayForNewPeople } from '../lib/notificationEmails'
import { registerWithCentral } from '../cron/sync'
import { matchesKeywords, billMatchText } from '../lib/keywords'
import { summarizeKeywordMatches } from '../lib/keywordMatchSummary'
import { centralFetch } from '../lib/centralFetch'
import { legacyHandle, parseHandle } from '../../../shared/billHandle'
import { resolveStoredHandle } from '../lib/storedHandle'
import { isWildcardKeyword, keywordsOverLimit, keywordLimitMessage, MAX_KEYWORDS, keywordCountMessage } from '../../../shared/keywords'
import { ensureAssociationName } from '../lib/associationName'
import { parseTaxonomyItems } from '../lib/taxonomy'
import { resolveOrgNoun } from '../../../shared/orgNoun'
import { nowDb } from '../lib/dbTime'
import { recordAuthEvent, authReqContext, authEventActor, authEventActorName } from '../lib/authEvents'
import { getAccountDeletionEnabled, ACCOUNT_DELETION_KEY } from '../lib/accountDeletion'
import { countActiveOwners } from '../lib/owners'
import { healStalledAiBills } from '../lib/healStalledAi'
import { isPulledByGroup } from '../lib/companionAnalysis'
import { exportApiRouter } from './exportApi'
import { customFieldsApiRouter } from './customFieldsApi'
import { adminSavedViewsRouter } from './savedViewsApi'
import { eventRulesAdminRouter } from './eventRulesAdmin'
import type { AppDb, AppEnv } from '../types'
import { MEMBER_TITLE_MAX, readMemberProfile } from '../lib/memberProfile'
import { checkMemberAddresses, normalizeMemberAddress } from '../lib/memberAddress'
import { isPendingInvite, pendingInviteWhere } from '../lib/pendingInvite'
import { isPreviouslyBounced, previouslyBouncedAddresses } from '../lib/bouncedAddresses'
import { adminSendChecks, claimSend, releaseSend } from '../lib/adminSendLimits'
import { mayChangeEmail, refuseSuperadmin, requestEmailChange } from '../lib/emailChange'
import { superadminEmailStatus } from '../lib/superadminCentral'
import { MEMBER_PROFILE_MANAGED_ERROR } from '../lib/superadminProfile'
import { centralEmail, type DeliveryStatus, type SuppressionStatus } from '../lib/centralEmail'
import { AI_SETTING_KEYS, changedAiSettings, readAiSettingRecordFields, recordStatements } from '../lib/aiSettingAudit'
import { readClaimLinksSetting, writeClaimLinksSetting } from '../lib/claimLinksSetting'
import { errorText } from '../../../shared/errorText'

export const adminApiRouter = new Hono<AppEnv>()

adminApiRouter.use('*', requireAuth, requireAdmin)

adminApiRouter.route('/export', exportApiRouter)
adminApiRouter.route('/custom-fields', customFieldsApiRouter)
adminApiRouter.route('/views', adminSavedViewsRouter)
adminApiRouter.route('/event-rules', eventRulesAdminRouter)

// GET /admin/members
adminApiRouter.get('/members', async (c) => {
  const db = getDb(c.env.DB)
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      role: users.role,
      title: users.title,
      createdAt: users.createdAt,
      lastActive: users.lastActive,
      deactivatedAt: users.deactivatedAt,
      canVote: users.canVote,
      invitedBy: users.invitedBy,
      hasLoggedIn: hasLoggedInSelect,
      superadminProvisioned: users.superadminProvisioned,
    })
    .from(users)
    .orderBy(desc(users.createdAt))
    .all()

  // Resolve invitedBy IDs to names/emails in one extra query
  const inviterIds = [...new Set(rows.map(u => u.invitedBy).filter(Boolean))] as string[]
  const inviters = inviterIds.length > 0
    ? await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, inviterIds)).all()
    : []
  const inviterMap = Object.fromEntries(inviters.map(i => [i.id, i]))

  // Fetch roles for all members in one query
  const userIds = rows.map(u => u.id)
  const roleRows = userIds.length > 0
    ? await db
        .select({ userId: userRoles.userId, roleId: roles.id, roleName: roles.name })
        .from(userRoles)
        .innerJoin(roles, and(eq(userRoles.roleId, roles.id), isNull(roles.deletedAt)))
        .where(inArray(userRoles.userId, userIds))
        .all()
    : []
  const rolesByUser = new Map<string, { id: string; name: string }[]>()
  for (const row of roleRows) {
    if (!rolesByUser.has(row.userId)) rolesByUser.set(row.userId, [])
    rolesByUser.get(row.userId)!.push({ id: row.roleId, name: row.roleName })
  }

  // Fetch vote counts per user
  const voteCountRows = userIds.length > 0
    ? await db
        .select({ userId: memberVotes.userId, count: sql<number>`COUNT(*)` })
        .from(memberVotes)
        .where(inArray(memberVotes.userId, userIds))
        .groupBy(memberVotes.userId)
        .all()
    : []
  const voteCountByUser = new Map(voteCountRows.map(r => [r.userId, r.count]))

  // Per-user login-trouble signal (last 14 days): >=2 *login* link requests AND the most
  // recent login request is more recent than the last successful sign-in (i.e. they've been
  // asking for links since they last got in, or never got in). This catches the "accepted
  // once, now locked out" case — not just never-logged-in users — while ignoring invite
  // links (a normal pending/resent invite shouldn't read as login trouble).
  // Predicate compares the bare column (space-format UTC) to a literal so the
  // (user_id, created_at) index stays sargable — no datetime() wrapper on the column.
  const troubleRows = await db
    .select({
      userId: authEvents.userId,
      loginRequests: sql<number>`SUM(CASE WHEN ${authEvents.event} = 'link_requested' AND ${authEvents.linkType} = 'login' THEN 1 ELSE 0 END)`,
      lastSuccess: sql<string | null>`MAX(CASE WHEN ${authEvents.event} = 'verify_success' THEN ${authEvents.createdAt} END)`,
      lastLoginRequest: sql<string | null>`MAX(CASE WHEN ${authEvents.event} = 'link_requested' AND ${authEvents.linkType} = 'login' THEN ${authEvents.createdAt} END)`,
    })
    .from(authEvents)
    .where(gt(authEvents.createdAt, sql`datetime('now', '-14 days')`))
    .groupBy(authEvents.userId)
    .all()
  const troubleByUser = new Map(troubleRows.map(r => [
    r.userId,
    (r.loginRequests ?? 0) >= 2 && (!r.lastSuccess || (r.lastLoginRequest ?? '') > r.lastSuccess),
  ]))

  // Pending invites whose latest invite or sign-in email bounced.
  const bounceByUser = await pendingInviteBounces(db)

  // A superadmin's and a superadmin-provisioned account's name and title come
  // from central, so the members page offers no editor for them. When central
  // can't say, the row is not marked, and PATCH /members/:id still refuses.
  // A superadmin's address can't be changed here either, though a provisioned account's can.
  const superadminIds = new Set<string>()
  for (const u of rows) {
    if ((await superadminEmailStatus(c.env, u.email)) === 'yes') superadminIds.add(u.id)
  }

  return c.json(
    rows.map((u) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      title: u.title,
      createdAt: u.createdAt,
      lastActive: u.lastActive,
      deactivatedAt: u.deactivatedAt,
      hasLoggedIn: !!u.hasLoggedIn,
      canVote: !!u.canVote,
      voteCount: voteCountByUser.get(u.id) ?? 0,
      invitedBy: u.invitedBy ? (inviterMap[u.invitedBy] ?? null) : null,
      roles: rolesByUser.get(u.id) ?? [],
      loginTrouble: troubleByUser.get(u.id) ?? false,
      emailBounce: bounceByUser.get(u.id) ?? null,
      profileManaged: u.superadminProvisioned === 1 || superadminIds.has(u.id),
      superadmin: superadminIds.has(u.id),
    })),
  )
})

// Pacing for the invite-email blast: stagger sends so a large onboarding does
// not burst on a warming sender IP. Tunable; ~3s/email keeps a 500-batch under
// ~25 min. Capped so the tail never exceeds an hour.
const INVITE_SEND_STAGGER_SECONDS = 3
const INVITE_SEND_MAX_DELAY_SECONDS = 3600
const BULK_INVITE_MAX = 500
// Bound params per inserted row: id, email, name, title, role, invitedBy,
// emailDigestWeeklyDay, and the six columns with a default value, which drizzle
// binds too. Add one here when the insert gains a column.
export const USER_INSERT_PARAMS = 13
const D1_MAX_PARAMS = 100
const USER_INSERT_CHUNK = Math.floor(D1_MAX_PARAMS / USER_INSERT_PARAMS)   // 7 rows, 91 params
const QUEUE_SEND_CHUNK = 100      // Cloudflare Queues sendBatch max per call

// POST /admin/members/bulk-invite
adminApiRouter.post('/members/bulk-invite', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)

  const body = await c.req
    .json<{ invitees?: { name?: string; title?: string; email?: string }[]; role?: string }>()
    .catch(() => ({} as { invitees?: { name?: string; title?: string; email?: string }[]; role?: string }))

  const invitees = body.invitees
  if (!Array.isArray(invitees) || invitees.length === 0) {
    return c.json({ error: 'invitees must be a non-empty array' }, 400)
  }
  if (invitees.length > BULK_INVITE_MAX) {
    return c.json({ error: `Too many invitees (max ${BULK_INVITE_MAX})` }, 400)
  }

  const role: 'admin' | 'member' = body.role === 'admin' ? 'admin' : 'member'
  const db = getDb(c.env.DB)
  const inviterId = c.get('user').id

  // Address checks are shared with every other caller that sets a member's
  // address; repeats within this batch are bulk invite's own concern.
  const checks = await checkMemberAddresses(db, invitees.map(inv => inv.email))

  // One lookup for every new address in the batch. A failed lookup of the
  // provider's list falls back to recorded bounces and never blocks the batch.
  const bounced = await previouslyBouncedAddresses(
    c.env, db, checks.filter(ch => ch.status === 'available').map(ch => ch.email),
  )

  // People added now start on the instance's old weekly digest day, if it had one.
  const digestDay = await digestDayForNewPeople(db)

  type RowStatus = 'invited' | 'exists' | 'duplicate' | 'invalid' | 'bounced'
  const results: { email: string; status: RowStatus; userId?: string }[] = []
  const toInsert: { id: string; email: string; name: string; title: string | null; role: 'admin' | 'member'; invitedBy: string; emailDigestWeeklyDay: number | null }[] = []
  const created: { userId: string; email: string }[] = []
  const seen = new Set<string>()

  invitees.forEach((inv, i) => {
    const { email, status } = checks[i]
    if (status === 'invalid') { results.push({ email, status: 'invalid' }); return }
    if (seen.has(email)) { results.push({ email, status: 'duplicate' }); return }
    seen.add(email)
    if (status === 'taken') { results.push({ email, status: 'exists' }); return }
    if (bounced.has(email)) { results.push({ email, status: 'bounced' }); return }
    const id = crypto.randomUUID()
    toInsert.push({ id, email, name: (inv.name ?? '').trim().slice(0, 100), title: (typeof inv.title === 'string' ? inv.title.trim().slice(0, MEMBER_TITLE_MAX) : '') || null, role, invitedBy: inviterId, emailDigestWeeklyDay: digestDay })
    created.push({ userId: id, email })
    results.push({ email, status: 'invited', userId: id })
  })

  // Chunked inserts (D1 bound-param ceiling).
  for (let i = 0; i < toInsert.length; i += USER_INSERT_CHUNK) {
    await db.insert(users).values(toInsert.slice(i, i + USER_INSERT_CHUNK))
  }

  // Enqueue paced invite-email jobs. The users are already persisted, so a
  // transient queue failure must not 500 the whole request — the created users
  // show as "Invite pending" and are recoverable via per-user "Resend invite".
  if (created.length > 0) {
    const messages = created.map((u, i) => ({
      body: { type: 'invite-email' as const, tenantId: c.env.TENANT_ID, userId: u.userId, email: u.email },
      delaySeconds: Math.min(i * INVITE_SEND_STAGGER_SECONDS, INVITE_SEND_MAX_DELAY_SECONDS),
    }))
    try {
      for (let i = 0; i < messages.length; i += QUEUE_SEND_CHUNK) {
        await c.env.BILL_QUEUE.sendBatch(messages.slice(i, i + QUEUE_SEND_CHUNK))
      }
    } catch (err) {
      console.error('[bulk-invite] enqueue failed; users created, invites recoverable via resend', errorText(err), err)
    }
  }

  const summary = {
    invited: results.filter(r => r.status === 'invited').length,
    exists: results.filter(r => r.status === 'exists').length,
    duplicate: results.filter(r => r.status === 'duplicate').length,
    invalid: results.filter(r => r.status === 'invalid').length,
    bounced: results.filter(r => r.status === 'bounced').length,
  }
  return c.json({ summary, results })
})

// Admin-sent links. An admin's email is allowed by claiming a send first
// (lib/adminSendLimits.ts): the claim is the send's link_requested event and is
// written only if the admin, the member, and the address are all under their
// limits, in one statement so parallel requests can't slip past. Refused, the
// caller answers 429 and nothing has been created.
async function claimAdminSend(c: Context<AppEnv>, target: { id: string; email: string }, linkType: 'invite' | 'login') {
  const adminId = c.get('user').id
  return claimSend(
    c.env.DB,
    { event: 'link_requested', userId: target.id, email: target.email, linkType, actorId: adminId, ...authReqContext(c) },
    adminSendChecks(adminId, target.id, target.email),
  )
}

// A new link for a send already claimed, mailed in the background so the
// response doesn't wait on the mail provider. An invite lasts seven days. A
// login link matches the public login link's TTL (a wider window for slow mail
// gateways), since it is a login link, not an invitation.
async function deliverLink(c: Context<AppEnv>, db: AppDb, target: { id: string; email: string }, linkType: 'invite' | 'login'): Promise<void> {
  const DURATION_MS = linkType === 'invite' ? 7 * 24 * 60 * 60 * 1000 : 60 * 60 * 1000
  const rawToken = await generateToken()
  const tokenHash = await hashToken(rawToken)
  const expiresAt = new Date(Date.now() + DURATION_MS).toISOString()

  await db.insert(magicLinks).values({
    id: crypto.randomUUID(),
    userId: target.id,
    tokenHash,
    expiresAt,
  })

  const url = `${c.env.APP_URL}/auth/verify?token=${encodeURIComponent(rawToken)}`
  const sent = sendSignInLinkLogged(c.env, db, { to: target.email, link: linkType, url, userId: target.id })
  try {
    c.executionCtx.waitUntil(sent)
  } catch {
    // No ExecutionContext in test environments — fire and forget
  }
}

// POST /admin/members/:id/resend-invite
adminApiRouter.post('/members/:id/resend-invite', async (c) => {
  const targetId = c.req.param('id')
  const db = getDb(c.env.DB)

  const target = await db
    .select({ id: users.id, email: users.email, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, targetId))
    .get()

  if (!target) return c.json({ error: 'User not found' }, 404)
  if (target.deactivatedAt) return c.json({ error: 'Cannot resend invite to a deactivated user' }, 400)

  const claim = await claimAdminSend(c, target, 'invite')
  if (!claim.ok) return c.json({ error: claim.message }, 429)

  await deliverLink(c, db, target, 'invite')
  return c.json({ ok: true })
})

const CHANGE_EMAIL_ERRORS = {
  unchanged: "That's already their address. Check it for a typo, or use Resend invite to send to it again.",
  inUse: 'Another member already uses that address.',
  bounced: 'This address has bounced before. Check it for a typo.',
  invalid: 'Invalid email address',
  pendingOnly: "Only a pending invite's address can be changed",
  adminsByOwners: "Only owners can change an admin's address",
} as const

// POST /admin/members/:id/change-email  { email }
// A pending invite: fixes the address and sends a new invite in one step.
// An active member (#416): asks for the change the way the member would from
// Profile (lib/emailChange.ts), so it takes effect only when confirmed from the
// new address, with both notices to the old one, and ends all of the member's
// sessions then. Admins may ask for Standard members, owners for anyone, and a
// superadmin account is refused. Answers { ok, email, pending: true }, because
// nothing has changed yet.
adminApiRouter.post('/members/:id/change-email', async (c) => {
  const targetId = c.req.param('id')
  const currentUser = c.get('user')
  const db = getDb(c.env.DB)

  if (targetId === currentUser.id) return c.json({ error: "You can't change your own address here" }, 400)

  const target = await db
    .select({
      id: users.id, email: users.email, role: users.role, deactivatedAt: users.deactivatedAt,
      invitedBy: users.invitedBy, hasLoggedIn: hasLoggedInSelect,
    })
    .from(users)
    .where(eq(users.id, targetId))
    .get()

  if (!target) return c.json({ error: 'User not found' }, 404)
  if (target.role === 'owner' && currentUser.role !== 'owner') {
    return c.json({ error: "Only owners can change an owner's address" }, 403)
  }
  if (target.deactivatedAt) return c.json({ error: 'Cannot change the address of a deactivated member' }, 400)

  // Nobody changes a superadmin account here, a pending invite included: a
  // superadmin who only ever signs in through the dashboard never uses a
  // sign-in link, so their row can still look like a pending invite.
  const superadmin = await refuseSuperadmin(c.env, target.email, true)
  if (superadmin) return c.json({ error: superadmin.error }, superadmin.status)

  const body = await c.req.json<{ email?: unknown }>().catch(() => ({} as { email?: unknown }))

  if (!isPendingInvite(target)) {
    if (!mayChangeEmail(currentUser, target)) return c.json({ error: CHANGE_EMAIL_ERRORS.adminsByOwners }, 403)
    // No session is kept: the member's own devices all end at commit.
    const result = await requestEmailChange(c.env, db, {
      member: { id: target.id, email: target.email },
      requesterId: currentUser.id,
      sessionId: null,
      rawNewEmail: body.email,
      ctx: authReqContext(c),
    })
    if (!result.ok) return c.json({ error: result.error }, result.status)
    return c.json({ ok: true, email: result.email, pending: true })
  }

  const raw = typeof body.email === 'string' ? body.email : ''
  const [check] = await checkMemberAddresses(db, [raw])
  if (check.status === 'invalid') return c.json({ error: CHANGE_EMAIL_ERRORS.invalid }, 400)
  // Compared to the stored address normalized: a stored address can have
  // mixed case, and the check above matches it to this member either way.
  if (check.email === normalizeMemberAddress(target.email)) return c.json({ error: CHANGE_EMAIL_ERRORS.unchanged }, 400)
  if (check.status === 'taken') return c.json({ error: CHANGE_EMAIL_ERRORS.inUse }, 409)
  const email = check.email

  // Refuse an address that bounced before. If the provider's list can't
  // answer, only recorded bounces count: the hourly bounce check catches the rest.
  if (await isPreviouslyBounced(c.env, db, email)) {
    return c.json({ error: CHANGE_EMAIL_ERRORS.bounced }, 400)
  }

  // Last, so a request refused above uses none of the allowance, and before
  // the update so a refused change leaves the address as it was. The send is
  // to the new address, so that is the address it counts against.
  const claim = await claimAdminSend(c, { id: target.id, email }, 'invite')
  if (!claim.ok) return c.json({ error: claim.message }, 429)

  // One batch, so it lands whole or not at all. The update re-checks that the
  // member is still a pending invite: a sign-in or deactivation can land
  // while the lookup above is in flight. The link delete runs only if the
  // update did, so links sent to the old address stop working at the same
  // moment the address changes. Two changes racing to the same address both
  // pass the checks above, and the unique index on users.email lets only one
  // write land. That index is case-sensitive, so it holds here only because
  // this route always writes the address lowercased.
  let changed: boolean
  try {
    const [updated] = await db.batch([
      db.update(users).set({ email }).where(and(
        eq(users.id, target.id),
        pendingInviteWhere(db),
      )).returning({ id: users.id }),
      db.delete(magicLinks).where(and(
        eq(magicLinks.userId, target.id),
        isNull(magicLinks.usedAt),
        sql`(SELECT email FROM users WHERE id = ${target.id}) = ${email}`,
      )),
    ])
    changed = updated.length > 0
  } catch (e) {
    // No email is going out for a change that did not happen.
    await releaseSend(c.env.DB, claim.id)
    if (/UNIQUE constraint failed/i.test(`${e} ${(e as { cause?: unknown })?.cause ?? ''}`)) {
      return c.json({ error: CHANGE_EMAIL_ERRORS.inUse }, 409)
    }
    throw e
  }
  if (!changed) {
    await releaseSend(c.env.DB, claim.id)
    return c.json({ error: CHANGE_EMAIL_ERRORS.pendingOnly }, 409)
  }

  await recordAuthEvent(db, {
    event: 'email_changed', email, reason: target.email, userId: target.id, actorId: currentUser.id, ...authReqContext(c),
  })
  await deliverLink(c, db, { id: target.id, email }, 'invite')
  return c.json({ ok: true, email })
})

// POST /admin/members/:id/resend-login
// Admin-initiated sign-in link for an existing member (e.g. one who can't
// receive/find their own). This is the authenticated sibling of the public
// POST /auth/magic-link: because the admin is already authenticated, it does NOT
// go through the Turnstile gate — the public endpoint's tokenless request would
// 403 ("Verification required.") wherever TURNSTILE_SECRET_KEY is set.
adminApiRouter.post('/members/:id/resend-login', async (c) => {
  const targetId = c.req.param('id')
  const db = getDb(c.env.DB)

  const target = await db
    .select({ id: users.id, email: users.email, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, targetId))
    .get()

  if (!target) return c.json({ error: 'User not found' }, 404)
  if (target.deactivatedAt) return c.json({ error: 'Cannot resend a login link to a deactivated user' }, 400)

  const claim = await claimAdminSend(c, target, 'login')
  if (!claim.ok) return c.json({ error: claim.message }, 429)

  await deliverLink(c, db, target, 'login')

  return c.json({ ok: true })
})

// PATCH /admin/members/:id
adminApiRouter.patch('/members/:id', async (c) => {
  const targetId = c.req.param('id')
  const currentUser = c.get('user')
  const isSelf = targetId === currentUser.id

  const db = getDb(c.env.DB)
  const target = await db
    .select({ id: users.id, email: users.email, role: users.role, deactivatedAt: users.deactivatedAt, superadminProvisioned: users.superadminProvisioned })
    .from(users)
    .where(eq(users.id, targetId))
    .get()
  if (!target) {
    return c.json({ error: 'User not found' }, 404)
  }

  type PatchBody = { role?: string; deactivated?: boolean; canVote?: boolean; name?: unknown; title?: unknown }
  const sent: unknown = await c.req.json().catch(() => ({}))
  if (sent === null || typeof sent !== 'object' || Array.isArray(sent)) {
    return c.json({ error: 'Invalid request body' }, 400)
  }
  const body = sent as PatchBody

  const updates: Partial<typeof users.$inferInsert> = {}
  const echo: { name?: string; title?: string | null } = {}

  // A name and title are checked before anything is stored, so a refusal stores
  // nothing, other fields in the request included.
  if ('name' in body || 'title' in body) {
    // A superadmin's and a superadmin-provisioned account's come from central.
    if (target.superadminProvisioned === 1) return c.json({ error: MEMBER_PROFILE_MANAGED_ERROR }, 403)
    // Fails closed: with central unreachable and no cached list, nothing is stored.
    const listed = await superadminEmailStatus(c.env, target.email)
    if (listed === 'unknown') return c.json({ error: "Can't check whether this member's name and title are managed centrally right now. Try again shortly." }, 503)
    if (listed === 'yes') return c.json({ error: MEMBER_PROFILE_MANAGED_ERROR }, 403)
    const read = readMemberProfile(body)
    if ('error' in read) return c.json({ error: read.error }, 400)
    Object.assign(updates, read.profile)
    Object.assign(echo, read.profile)
  }

  if (body.role === 'admin' || body.role === 'member' || body.role === 'owner') {
    if (body.role === 'owner' || target.role === 'owner') {
      if (currentUser.role !== 'owner') {
        return c.json({ error: 'Only owners can change owner status' }, 403)
      }
    }
    if (target.role === 'owner' && body.role !== 'owner' && target.deactivatedAt == null) {
      if ((await countActiveOwners(db)) <= 1) {
        return c.json({ error: 'Cannot demote the last owner' }, 400)
      }
    }
    updates.role = body.role
    // A role change by one of this instance's own owners or admins takes a
    // superadmin-provisioned account in as an ordinary member: it stops being
    // re-checked against central's list, and the actor becomes its inviter. Not
    // through an operator session, not on one's own row, and not by an account
    // that is itself list-created (whatever its session), so no one the list put
    // here can make an account the instance's own. Refused, the role change
    // itself still goes ahead.
    if (target.superadminProvisioned === 1 && !isSelf && !currentUser.operatorSession && !currentUser.superadminProvisioned) {
      updates.superadminProvisioned = 0
      updates.invitedBy = currentUser.id
    }
  }
  // Changing an owner's active status is owner-only, and the last active owner
  // cannot be deactivated (mirrors the demote guard above; the client already
  // hides these actions via canManageThisMember + last-owner checks).
  if (body.deactivated !== undefined && target.role === 'owner') {
    if (currentUser.role !== 'owner') {
      return c.json({ error: 'Only owners can deactivate or reactivate an owner' }, 403)
    }
    if (body.deactivated === true && target.deactivatedAt == null && (await countActiveOwners(db)) <= 1) {
      return c.json({ error: 'Cannot deactivate the last owner' }, 400)
    }
  }
  if (body.deactivated === true) {
    updates.deactivatedAt = nowDb()
  } else if (body.deactivated === false) {
    updates.deactivatedAt = null
  }
  if (body.canVote === true) {
    updates.canVote = 1
  } else if (body.canVote === false) {
    updates.canVote = 0
  }

  if (Object.keys(updates).length > 0) {
    await db.update(users).set(updates).where(eq(users.id, targetId))
    // Invalidate sessions when role or deactivation changes so it takes effect immediately.
    // Skip for canVote-only updates — no need to boot the user for that.
    if (updates.role !== undefined || updates.deactivatedAt !== undefined) {
      await db.delete(userSessions).where(eq(userSessions.userId, targetId))
    }
  }

  return c.json({ ok: true, ...echo })
})

// DELETE /admin/members/:id
adminApiRouter.delete('/members/:id', async (c) => {
  const targetId = c.req.param('id')
  const currentUser = c.get('user')

  if (targetId === currentUser.id) {
    return c.json({ error: 'Cannot delete your own account' }, 400)
  }

  const db = getDb(c.env.DB)
  if (!(await getAccountDeletionEnabled(db))) return c.json({ error: 'Account deletion is disabled' }, 403)

  const target = await db
    .select({ id: users.id, role: users.role, deactivatedAt: users.deactivatedAt })
    .from(users)
    .where(eq(users.id, targetId))
    .get()
  if (!target) {
    return c.json({ error: 'User not found' }, 404)
  }

  // Deleting an owner is owner-only, and the last active owner cannot be deleted
  // (the client already hides this via canManageThisMember + last-owner checks).
  if (target.role === 'owner') {
    if (currentUser.role !== 'owner') {
      return c.json({ error: 'Only owners can delete an owner' }, 403)
    }
    if (target.deactivatedAt == null && (await countActiveOwners(db)) <= 1) {
      return c.json({ error: 'Cannot delete the last owner' }, 400)
    }
  }

  // Delete comment reactions on the user's comments first (no direct userId column)
  const userCommentIds = await db
    .select({ id: comments.id })
    .from(comments)
    .where(eq(comments.userId, targetId))
    .all()
  if (userCommentIds.length > 0) {
    await db.delete(commentReactions).where(
      inArray(commentReactions.commentId, userCommentIds.map((c) => c.id)),
    )
  }

  // Also delete reactions the user themselves placed on others' comments
  await db.delete(commentReactions).where(eq(commentReactions.userId, targetId))

  // Delete all user-owned rows atomically
  await db.batch([
    db.delete(userSessions).where(eq(userSessions.userId, targetId)),
    db.delete(magicLinks).where(eq(magicLinks.userId, targetId)),
    db.delete(comments).where(eq(comments.userId, targetId)),
    db.delete(memberVotes).where(eq(memberVotes.userId, targetId)),
    db.delete(notes).where(eq(notes.userId, targetId)),
    db.delete(feedEvents).where(eq(feedEvents.userId, targetId)),
    db.delete(users).where(eq(users.id, targetId)),
  ])

  return c.json({ ok: true })
})

// GET /admin/roles
adminApiRouter.get('/roles', async (c) => {
  const db = getDb(c.env.DB)
  const allRoles = await db
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .where(isNull(roles.deletedAt))
    .orderBy(roles.name)
    .all()
  return c.json(allRoles)
})

// POST /admin/roles
adminApiRouter.post('/roles', async (c) => {
  const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }))
  const name = body.name?.trim()
  if (!name) return c.json({ error: 'name is required' }, 400)
  if (name.includes('@')) return c.json({ error: 'Role names cannot contain @' }, 400)


  const db = getDb(c.env.DB)

  // Case-insensitive lookup — finds active or soft-deleted rows
  const existing = await db
    .select({ id: roles.id, name: roles.name, deletedAt: roles.deletedAt })
    .from(roles)
    .where(sql`lower(${roles.name}) = lower(${name})`)
    .get()

  if (existing) {
    if (existing.deletedAt === null) {
      return c.json({ error: 'A role with this name already exists' }, 409)
    }
    // Restore: clear deleted_at/deleted_by, keep original name casing and UUID
    await db.update(roles)
      .set({ deletedAt: null, deletedBy: null })
      .where(eq(roles.id, existing.id))
    return c.json({ id: existing.id, name: existing.name }, 200)
  }

  const id = crypto.randomUUID()
  await db.insert(roles).values({ id, name })
  return c.json({ id, name }, 201)
})

// PATCH /admin/roles/:id
adminApiRouter.patch('/roles/:id', async (c) => {
  const roleId = c.req.param('id')
  const body = await c.req.json<{ name?: string }>().catch(() => ({} as { name?: string }))
  const name = body.name?.trim()
  if (!name) return c.json({ error: 'name is required' }, 400)
  if (name.includes('@')) return c.json({ error: 'Role names cannot contain @' }, 400)

  const db = getDb(c.env.DB)

  const existing = await db
    .select({ id: roles.id, deletedAt: roles.deletedAt })
    .from(roles)
    .where(eq(roles.id, roleId))
    .get()
  if (!existing || existing.deletedAt !== null) return c.json({ error: 'Role not found' }, 404)

  // Case-insensitive conflict check, excluding self
  const conflict = await db
    .select({ id: roles.id })
    .from(roles)
    .where(and(
      sql`lower(${roles.name}) = lower(${name})`,
      ne(roles.id, roleId),
      isNull(roles.deletedAt),
    ))
    .get()
  if (conflict) return c.json({ error: 'A role with this name already exists' }, 409)

  await db.update(roles).set({ name }).where(eq(roles.id, roleId))
  return c.json({ id: roleId, name })
})

// PUT /admin/members/:id/roles
adminApiRouter.put('/members/:id/roles', async (c) => {
  const targetId = c.req.param('id')
  const body = await c.req.json<{ roleIds?: string[] }>().catch(() => ({} as { roleIds?: string[] }))
  const roleIds = body.roleIds ?? []

  const db = getDb(c.env.DB)

  // Validate all roleIds exist and are not deleted
  if (roleIds.length > 0) {
    const found = await db
      .select({ id: roles.id })
      .from(roles)
      .where(and(inArray(roles.id, roleIds), isNull(roles.deletedAt)))
      .all()
    if (found.length !== roleIds.length) {
      return c.json({ error: 'One or more role IDs not found' }, 400)
    }
  }

  // Replace atomically: delete existing, insert new
  await db.delete(userRoles).where(eq(userRoles.userId, targetId))
  if (roleIds.length > 0) {
    await db.insert(userRoles).values(roleIds.map(roleId => ({ userId: targetId, roleId })))
  }

  return c.json({ ok: true })
})

// GET /admin/members/:id/auth-events
adminApiRouter.get('/members/:id/auth-events', async (c) => {
  const db = getDb(c.env.DB)
  const userId = c.req.param('id')
  const events = await db
    .select({
      id: authEvents.id,
      event: authEvents.event,
      reason: authEvents.reason,
      linkType: authEvents.linkType,
      provider: authEvents.provider,
      ipCountry: authEvents.ipCountry,
      userAgent: authEvents.userAgent,
      createdAt: authEvents.createdAt,
      messageId: authEvents.messageId,
      email: authEvents.email,
      actorId: authEvents.actorId,
      actorName: authEventActorName,
    })
    .from(authEvents)
    .leftJoin(authEventActor, eq(authEventActor.id, authEvents.actorId))
    .where(eq(authEvents.userId, userId))
    .orderBy(desc(authEvents.createdAt))
    .limit(50)
    .all()
  const member = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).get()
  const central = centralEmail(c.env)
  let suppression: SuppressionStatus = { suppressed: null }
  try {
    if (member?.email && central.emailSuppression) suppression = await central.emailSuppression(member.email)
  } catch (e) { console.error('[auth-events] suppression lookup failed', errorText(e), e) }
  const sentMsgIds = events.filter(e => e.event === 'email_sent' && e.messageId).map(e => e.messageId as string)
  let delivery: Record<string, DeliveryStatus> = {}
  try {
    if (sentMsgIds.length && central.emailDeliveryStatus) {
      const since = new Date(Date.now() - 31 * 86400_000).toISOString()
      delivery = await central.emailDeliveryStatus(sentMsgIds, since)
    }
  } catch (e) { console.error('[auth-events] delivery lookup failed', errorText(e), e) }
  return c.json({ events, suppression, delivery })
})

// GET /admin/unknown-login-attempts
adminApiRouter.get('/unknown-login-attempts', async (c) => {
  const db = getDb(c.env.DB)
  const attempts = await db
    .select({
      id: authEvents.id,
      email: authEvents.email,
      ipCountry: authEvents.ipCountry,
      userAgent: authEvents.userAgent,
      createdAt: authEvents.createdAt,
    })
    .from(authEvents)
    .where(eq(authEvents.event, 'link_requested_unknown'))
    .orderBy(desc(authEvents.createdAt))
    .limit(100)
    .all()
  return c.json({ attempts })
})

// DELETE /admin/roles/:id
adminApiRouter.delete('/roles/:id', async (c) => {
  const roleId = c.req.param('id')
  const currentUser = c.get('user')
  const db = getDb(c.env.DB)

  const existing = await db
    .select({ id: roles.id, deletedAt: roles.deletedAt })
    .from(roles)
    .where(eq(roles.id, roleId))
    .get()
  if (!existing || existing.deletedAt !== null) return c.json({ error: 'Role not found' }, 404)

  const now = nowDb()
  await db.update(roles).set({ deletedAt: now, deletedBy: currentUser.id }).where(eq(roles.id, roleId))
  await db.delete(userRoles).where(eq(userRoles.roleId, roleId))

  return new Response(null, { status: 204 })
})

export const ALLOWED_CONFIG_KEYS = ['association_name', 'sync_frequency', 'keywords', 'org_noun', 'position_label', 'ai_context', 'relevance_question', 'tag_taxonomy', 'modules', 'notification_emails_enabled', 'week_ahead_day', 'new_match_min_relevance', 'sidebar_links'] as const

// GET /admin/config
adminApiRouter.get('/config', async (c) => {
  const db = getDb(c.env.DB)
  await ensureAssociationName(c.env, db)
  const rows = await db.select().from(associationConfig).all()
  const result: Record<string, unknown> = {}
  for (const row of rows) {
    if (!(ALLOWED_CONFIG_KEYS as readonly string[]).includes(row.key)) continue
    try {
      result[row.key] = JSON.parse(row.value)
    } catch {
      result[row.key] = row.value
    }
  }
  if (result.tag_taxonomy !== undefined) {
    result.tag_taxonomy = parseTaxonomyItems(result.tag_taxonomy)
  }
  const [matchedRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(bills)
    .where(inArray(bills.matchType, ['keyword', 'manual']))
    .all()
  result.matched_bills_count = matchedRow?.count ?? 0
  const [prioritizedRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(bills)
    .where(and(inArray(bills.matchType, ['keyword', 'manual']), isNotNull(bills.priority)))
    .all()
  result.prioritized_bills_count = prioritizedRow?.count ?? 0
  result.org_noun = resolveOrgNoun(
    typeof result.org_noun === 'string' ? result.org_noun : null,
    typeof result.position_label === 'string' ? result.position_label : null,
  )
  result.accountDeletionEnabled = await getAccountDeletionEnabled(db)
  result.notification_emails_enabled = await notificationEmailsEnabled(db)
  result.week_ahead_day = await readWeekAheadDay(db)
  const claimLinks = await readClaimLinksSetting(db)
  result.claim_links_enabled = claimLinks.enabled
  result.claim_links_changed_at = claimLinks.changedAt
  result.claim_links_changed_by = claimLinks.changedBy
  Object.assign(result, await readAiSettingRecordFields(db))
  return c.json(result)
})

// PUT /admin/deletion-policy — Owner-only master switch for hard account deletion
adminApiRouter.put('/deletion-policy', requireOwner, async (c) => {
  const body = await c.req.json<{ enabled?: boolean }>().catch(() => ({} as { enabled?: boolean }))
  if (typeof body.enabled !== 'boolean') return c.json({ error: 'enabled (boolean) is required' }, 400)
  const db = getDb(c.env.DB)
  await db.insert(associationConfig)
    .values({ key: ACCOUNT_DELETION_KEY, value: JSON.stringify(body.enabled) })
    .onConflictDoUpdate({ target: associationConfig.key, set: { value: sql`excluded.value` } })
  return c.json({ enabled: body.enabled })
})

// PUT /admin/claim-links — turn claim links on or off for the instance (#570).
// Its own route rather than a config key, so the change always records the admin
// and the time. On a demo instance the write guard refuses it, as it does the
// other settings.
adminApiRouter.put('/claim-links', async (c) => {
  const body = await c.req.json<{ enabled?: unknown }>().catch(() => null)
  if (!body || typeof body.enabled !== 'boolean') return c.json({ error: 'enabled (boolean) is required' }, 400)
  const setting = await writeClaimLinksSetting(getDb(c.env.DB), body.enabled, c.get('user').id)
  return c.json(setting)
})

const MAX_SIDEBAR_LINKS = 5
const MAX_SIDEBAR_LABEL = 40

// A sidebar_links value, trimmed and checked, or the message that says what is wrong.
function cleanSidebarLinks(v: unknown): { label: string; url: string }[] | string {
  if (!Array.isArray(v)) return 'sidebar_links must be an array'
  if (v.length > MAX_SIDEBAR_LINKS) return `sidebar_links holds at most ${MAX_SIDEBAR_LINKS} links`
  const out: { label: string; url: string }[] = []
  for (const item of v) {
    const e = item as { label?: unknown; url?: unknown } | null
    const label = typeof e?.label === 'string' ? e.label.trim() : ''
    if (label.length < 1 || label.length > MAX_SIDEBAR_LABEL) return `Each link label must be 1 to ${MAX_SIDEBAR_LABEL} characters`
    const url = e?.url
    if (typeof url !== 'string' || !url.startsWith('https://') || !URL.canParse(url)) return 'Each link URL must be a valid address starting with https://'
    out.push({ label, url })
  }
  return out
}

// The instance's saved keyword list, or [] when none is saved.
async function savedKeywords(db: AppDb): Promise<string[]> {
  const row = await db.select().from(associationConfig).where(eq(associationConfig.key, 'keywords')).get()
  const parsed: unknown = row ? JSON.parse(row.value) : []
  return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
}

// Why a proposed keyword list is refused, or null. Callers check MAX_KEYWORDS first. A keyword
// already saved passes whatever its size, so an upgrade never refuses a list the instance
// already has. Only keywords an admin is adding must be within the caps.
function keywordListRefusal(keywords: string[], saved: readonly string[]): string | null {
  const over = keywordsOverLimit(keywords, saved)
  return over.length > 0 ? keywordLimitMessage(over) : null
}

// PUT /admin/config
adminApiRouter.put('/config', async (c) => {
  const body = await c
    .req
    .json<Record<string, unknown>>()
    .catch(() => ({} as Record<string, unknown>))

  const unknownKeys = Object.keys(body).filter(
    (k) => !(ALLOWED_CONFIG_KEYS as readonly string[]).includes(k),
  )
  if (unknownKeys.length > 0) {
    return c.json({ error: `Unknown config keys: ${unknownKeys.join(', ')}` }, 400)
  }

  // In demo mode only `modules` may be written, so a visitor can turn widgets on
  // in Settings. Every other config key stays locked. This route is the one write
  // path demoReadOnly allowlists, so this inner check is load-bearing.
  if (c.env.DEMO_MODE === 'true') {
    const nonModuleKeys = Object.keys(body).filter((k) => k !== 'modules')
    if (nonModuleKeys.length > 0) {
      return c.json({ error: 'Configuration is locked in demo mode' }, 403)
    }
  }

  if ('notification_emails_enabled' in body && typeof body.notification_emails_enabled !== 'boolean') {
    return c.json({ error: 'notification_emails_enabled must be a boolean' }, 400)
  }
  if ('week_ahead_day' in body) {
    const d = body.week_ahead_day
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6) {
      return c.json({ error: 'week_ahead_day must be a whole number from 0 (Sunday) to 6 (Saturday)' }, 400)
    }
  }

  if ('keywords' in body && body.keywords !== null) {
    const kws = body.keywords
    if (!Array.isArray(kws) || !kws.every((k): k is string => typeof k === 'string')) {
      return c.json({ error: 'keywords must be a list of strings' }, 400)
    }
    if (kws.length > MAX_KEYWORDS) return c.json({ error: keywordCountMessage() }, 400)
    const refusal = keywordListRefusal(kws, await savedKeywords(getDb(c.env.DB)))
    if (refusal) return c.json({ error: refusal }, 400)
  }

  if ('sidebar_links' in body) {
    const cleaned = cleanSidebarLinks(body.sidebar_links)
    if (typeof cleaned === 'string') return c.json({ error: cleaned }, 400)
    body.sidebar_links = cleaned
  }

  if ('modules' in body) {
    const m = body.modules
    if (m === null) {
      // null is allowed — it means "clear the modules row" (handled by existing logic below)
    } else if (typeof m !== 'object' || Array.isArray(m)) {
      return c.json({ error: 'modules must be an object' }, 400)
    } else {
      for (const [k, v] of Object.entries(m as Record<string, unknown>)) {
        if (typeof v === 'boolean') continue
        if (v && typeof v === 'object' && !Array.isArray(v)) {
          const obj = v as Record<string, unknown>
          if (typeof obj.enabled !== 'boolean') {
            return c.json({ error: `modules.${k}.enabled must be a boolean` }, 400)
          }
          if (obj.settings !== undefined && (typeof obj.settings !== 'object' || obj.settings === null || Array.isArray(obj.settings))) {
            return c.json({ error: `modules.${k}.settings must be an object` }, 400)
          }
          continue
        }
        return c.json({ error: `modules.${k} must be a boolean or { enabled, settings }` }, 400)
      }
    }
  }

  const db = getDb(c.env.DB)
  // Every write in one batch, so no AI setting's value can land without the
  // record of who changed it (#602), and a save is all or nothing.
  const current = new Map((await db.select().from(associationConfig).all()).map(r => [r.key, r.value]))
  const changedAi = changedAiSettings(current, body)
  // An AI setting saved with the value it already has is not written at all.
  const writeKeys = Object.keys(body).filter(k => !(AI_SETTING_KEYS as readonly string[]).includes(k) || (changedAi as string[]).includes(k))
  const writes: unknown[] = writeKeys.map((key) => {
    if (body[key] === null) return db.delete(associationConfig).where(eq(associationConfig.key, key))
    return db
      .insert(associationConfig)
      .values({ key, value: JSON.stringify(body[key]) })
      .onConflictDoUpdate({
        target: associationConfig.key,
        set: { value: sql`excluded.value` },
      })
  })
  writes.push(...recordStatements(db, changedAi, c.get('user').id))
  if (writes.length > 0) await db.batch(writes as unknown as Parameters<typeof db.batch>[0])

  if ('keywords' in body) {
    // Await register so the subsequent keyword-resync sees updated central keyword_registry.
    // Adds ~200ms to the PUT response but eliminates the race condition.
    try {
      await registerWithCentral(c.env, db)
    } catch (err) {
      console.error('[admin/config] registerWithCentral failed:', errorText(err), err)
      // Don't fail the PUT — tenant config was saved. Central sync can be retried.
    }
  }

  return c.json({ ok: true, ...(await readAiSettingRecordFields(db)) })
})

// POST /admin/keyword-resync — re-run AI on tenant bills that newly match current keywords.
// Operates only on non-stub bills (those that have full text in central). Stubs that match
// new keywords are caught by the cron's next full pass, which routes through the ingestor to
// fetch text before running AI.
adminApiRouter.post('/keyword-resync', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  const db = getDb(c.env.DB)

  const kwRow = await db.select().from(associationConfig).where(eq(associationConfig.key, 'keywords')).get()
  const keywords: string[] = kwRow ? JSON.parse(kwRow.value) : []
  if (keywords.length === 0) return c.json({ queued: 0, note: 'no keywords configured' })

  // Find unprocessed bills that now match keywords — queue them for AI processing
  const unprocessed = await db
    .select({ externalId: bills.externalId, title: bills.title, abstract: bills.abstract, billNumber: bills.billNumber })
    .from(bills)
    .where(and(isNull(bills.aiProcessedAt), isNotNull(bills.externalId)))
    .all()

  const matching = unprocessed.filter(b =>
    matchesKeywords(billMatchText({ title: b.title, description: b.abstract, billNumber: b.billNumber }), keywords)
  )

  const BATCH_SIZE = 100
  for (let i = 0; i < matching.length; i += BATCH_SIZE) {
    await c.env.BILL_QUEUE.sendBatch(
      matching.slice(i, i + BATCH_SIZE).map(b => ({
        body: { tenantId: c.env.TENANT_ID, billId: b.externalId!, forceAI: true },
      }))
    )
  }

  // Also call central to enrich stub bills that now match the new keyword list.
  // Central will promote match_type='keyword' on bill_tenants and route through the
  // ingestor (forceAI:true) so text is fetched and AI runs on full text.
  //
  // This half is NOT redundant with the tenant-side queueing above: that pass can
  // only re-queue bills the tenant already holds, so a stub — which exists only as a
  // bill_tenants row at central until it is promoted — can be fixed by this call and
  // nothing else. A failure here therefore leaves exactly the bills the operator was
  // trying to pick up untouched, which is why the outcome is reported rather than
  // swallowed: `centralStatus` distinguishes a real failure (or a 429 from central's
  // 60s per-tenant cooldown) from an honest "nothing new to enrich", which both
  // otherwise surface as centralEnriched: 0.
  let centralResult: { newlyMatched: number; truncated: boolean } | null = null
  let centralStatus: 'ok' | 'rate_limited' | 'failed' = 'failed'
  try {
    const res = await centralFetch(c.env, `/admin/sync-keywords/${c.env.TENANT_ID}`, {
      method: 'POST',
    })
    if (res.ok) {
      const json = await res.json() as { newlyMatched?: number; truncated?: boolean }
      centralResult = {
        newlyMatched: json.newlyMatched ?? 0,
        truncated: json.truncated ?? false,
      }
      centralStatus = 'ok'
    } else {
      centralStatus = res.status === 429 ? 'rate_limited' : 'failed'
      console.warn(`[keyword-resync] central sync-keywords returned ${res.status}`)
    }
  } catch (err) {
    centralStatus = 'failed'
    console.error('[keyword-resync] central sync-keywords call failed:', errorText(err), err)
  }

  // ── Cleanup pass: demote or protect stale keyword matches ──
  const keywordBills = await db
    .select({ id: bills.id, externalId: bills.externalId, title: bills.title, abstract: bills.abstract, billNumber: bills.billNumber, priority: bills.priority, groupKey: bills.groupKey })
    .from(bills)
    .where(and(eq(bills.matchType, 'keyword'), isNotNull(bills.externalId)))
    .all()

  const staleBills = keywordBills.filter(b =>
    !matchesKeywords(billMatchText({ title: b.title, description: b.abstract, billNumber: b.billNumber }), keywords)
  )

  let demoted = 0
  let protectedAsManual = 0

  if (staleBills.length > 0) {
    // One statement per stale bill decides and writes (settleStaleKeywordBill), so engagement that
    // lands mid-pass isn't missed. A bill no longer 'keyword' (promoted meanwhile) returns no row.
    const settled: Array<{ id: string; matchType: 'keyword' | 'manual' | null }> = []
    for (let i = 0; i < staleBills.length; i += 100) {
      const results = await db.batch(
        staleBills.slice(i, i + 100).map(b => settleStaleKeywordBill(db, b.id)) as [any, ...any[]],
      )
      for (const rows of results) settled.push(...rows)
    }
    const staleById = new Map(staleBills.map(b => [b.id, b]))
    const centralUpdates: Array<{ externalId: string; matchType: 'manual' | null }> = []
    for (const r of settled) {
      centralUpdates.push({ externalId: legacyHandle(staleById.get(r.id)!.externalId!), matchType: r.matchType as 'manual' | null })
      if (r.matchType === 'manual') protectedAsManual++
      else demoted++
    }
    // A pulled companion whose group has no tracked bill left is settled by the same rule: cleared, or
    // made manual when engaged. Chunked so the ids stay under D1's statement size limit.
    for (const ids of chunk(settled.filter(r => r.matchType === null).map(r => r.id), 500)) {
      for (const r of await settleUntrackedCompanions(db, groupsOf(ids))) {
        if (r.matchType === 'manual' && r.externalId) centralUpdates.push({ externalId: legacyHandle(r.externalId), matchType: 'manual' })
      }
    }
    if (centralUpdates.length > 0) await tellCentralMatchTypes(c.env, centralUpdates, 'keyword-resync')
  }

  return c.json({
    queued: matching.length,
    centralEnriched: centralResult?.newlyMatched ?? 0,
    centralTruncated: centralResult?.truncated ?? false,
    centralStatus,
    demoted,
    protectedAsManual,
  })
})

// POST /admin/keyword-resync-preview — dry-run of keyword-resync; returns counts with no DB writes.
// Accepts { keywords: string[] } in the body (the new/proposed keywords, not yet saved).
adminApiRouter.post('/keyword-resync-preview', async (c) => {
  const db = getDb(c.env.DB)
  const body = await c.req.json().catch(() => ({})) as { keywords?: string[] }
  const keywords: string[] = Array.isArray(body.keywords) ? body.keywords : []
  if (keywords.length > MAX_KEYWORDS) return c.json({ error: keywordCountMessage() }, 400)
  const refusal = keywordListRefusal(keywords, await savedKeywords(db))
  if (refusal) return c.json({ error: refusal }, 400)

  if (keywords.length === 0) return c.json({ wouldAdd: 0, wouldDemote: 0, wouldProtect: 0 })

  // wouldAdd: monitored bills that are unprocessed and would now match
  //
  // Under the match-all list the count must equal what /keyword-resync will queue: every
  // unprocessed bill with an externalId, including ones already marked keyword-matched
  // whose analysis never ran, so the matchType filter is dropped. Stub bills that only
  // central holds and would promote cannot be counted here, which is why the UI says "~".
  const matchAll = keywords.length === 1 && isWildcardKeyword(keywords[0])
  const lightweightUnprocessed = await db
    .select({ title: bills.title, abstract: bills.abstract, billNumber: bills.billNumber })
    .from(bills)
    .where(and(
      isNull(bills.aiProcessedAt),
      isNotNull(bills.externalId),
      ...(matchAll ? [] : [isNull(bills.matchType)]),
    ))
    .all()
  const wouldAdd = lightweightUnprocessed.filter(b =>
    matchesKeywords(billMatchText({ title: b.title, description: b.abstract, billNumber: b.billNumber }), keywords)
  ).length

  // wouldDemote / wouldProtect: keyword bills that would no longer match
  const keywordBills = await db
    .select({ id: bills.id, title: bills.title, abstract: bills.abstract, billNumber: bills.billNumber, priority: bills.priority })
    .from(bills)
    .where(eq(bills.matchType, 'keyword'))
    .all()
  const staleBills = keywordBills.filter(b =>
    !matchesKeywords(billMatchText({ title: b.title, description: b.abstract, billNumber: b.billNumber }), keywords)
  )

  let wouldDemote = 0
  let wouldProtect = 0

  if (staleBills.length > 0) {
    // Engagement for ALL keyword bills (no inArray: D1's ~100 bind-param limit); filtered to the stale subset in memory.
    const engagedIds = await engagedKeywordBillIds(db)
    wouldDemote = staleBills.filter(b => staleKeywordOutcome(b, engagedIds) === null).length
    wouldProtect = staleBills.filter(b => staleKeywordOutcome(b, engagedIds) === 'manual').length
  }

  return c.json({ wouldAdd, wouldDemote, wouldProtect })
})

// POST /admin/keyword-match-summary — how many of the instance's bills a keyword list matches.
// Accepts { keywords: string[] } (the proposed list, not yet saved) and counts against every
// bill, analyzed or not, with the shared matcher. Also reports how many bills saving would
// newly match or unmatch versus the saved list. Reads only; no central or AI calls.
adminApiRouter.post('/keyword-match-summary', async (c) => {
  const db = getDb(c.env.DB)
  const body = await c.req.json().catch(() => null) as { keywords?: unknown } | null
  const keywords = body?.keywords
  if (!Array.isArray(keywords) || !keywords.every((k): k is string => typeof k === 'string')) {
    return c.json({ error: 'keywords must be a list of strings' }, 400)
  }
  if (keywords.length > MAX_KEYWORDS) return c.json({ error: keywordCountMessage() }, 400)
  const saved = await savedKeywords(db)
  const refusal = keywordListRefusal(keywords, saved)
  if (refusal) return c.json({ error: refusal }, 400)

  return c.json(await summarizeKeywordMatches(db, c.env.TENANT_ID, keywords, saved))
})

// POST /admin/reprocess-bill/:externalId — reprocess a single bill, forcing AI re-run
adminApiRouter.post('/reprocess-bill/:externalId', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  // Either spelling names the bill; it is queued under the one this instance stores (#305).
  const externalId = await resolveStoredHandle(getDb(c.env.DB), decodeURIComponent(c.req.param('externalId')))
  // A bill pulled in by its companion group keeps the match type central gave it (lib/companionAnalysis.ts).
  const bill = await getDb(c.env.DB).select({ id: bills.id }).from(bills).where(eq(bills.externalId, externalId)).get()
  const groupAnalysis = bill ? await isPulledByGroup(getDb(c.env.DB), bill.id) : false
  await c.env.BILL_QUEUE.send({ tenantId: c.env.TENANT_ID, billId: externalId, forceAI: true, ...(groupAnalysis ? { groupAnalysis: true as const } : {}), interactive: true })
  return c.json({ queued: 1 })
})

// POST /admin/heal-ai — re-queue bills whose AI analysis was shed and never retried.
//
// The same function the hourly cron runs. This endpoint is what makes the feature
// testable on demand rather than one-shot-per-hour, and it is the fallback for
// draining a backlog immediately after an outage. Operator-facing: no UI calls it.
adminApiRouter.post('/heal-ai', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  const result = await healStalledAiBills(c.env, getDb(c.env.DB))
  return c.json(result)
})

// POST /admin/refresh-metadata — refresh every bill's metadata from central without re-running AI
adminApiRouter.post('/refresh-metadata', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  const db = getDb(c.env.DB)
  const rows = await db.select({ externalId: bills.externalId }).from(bills).where(isNotNull(bills.externalId)).all()
  const BATCH_SIZE = 100
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    await c.env.BILL_QUEUE.sendBatch(
      rows.slice(i, i + BATCH_SIZE)
        .filter(r => r.externalId)
        .map(r => ({ body: { tenantId: c.env.TENANT_ID, billId: r.externalId!, metadataOnly: true } }))
    )
  }
  return c.json({ queued: rows.length })
})

// POST /admin/reprocess-llm-all?scope=all|prioritized — re-run AI on matched bills.
// scope=prioritized additionally restricts to bills with a priority set (high/medium/low).
adminApiRouter.post('/reprocess-llm-all', async (c) => {
  if (!c.env.BILL_QUEUE) return c.json({ error: 'Queue not configured' }, 503)
  const scope = c.req.query('scope') === 'prioritized' ? 'prioritized' : 'all'
  // Restrict to HTML-sourced bills. The markup-preservation change only affects
  // the HTML path, so re-running PDF bills rewrites summaries it cannot improve.
  // Reject anything else rather than ignoring it: silently treating `format=htlm`
  // as "no filter" would reprocess the very PDF bills the filter exists to spare,
  // so this is checked before any DB read or queue send.
  const formatParam = c.req.query('format')
  if (formatParam !== undefined && formatParam !== 'html') {
    return c.json({ error: "unknown format; expected 'html'" }, 400)
  }
  const format = formatParam === 'html' ? 'html' : null
  const db = getDb(c.env.DB)
  const conditions = [
    isNotNull(bills.externalId),
    inArray(bills.matchType, ['keyword', 'manual']),
  ]
  if (scope === 'prioritized') conditions.push(isNotNull(bills.priority))
  if (format === 'html') conditions.push(like(bills.textR2Key, '%.html'))
  const rows = await db
    .select({ externalId: bills.externalId })
    .from(bills)
    .where(and(...conditions))
    .all()
  const BATCH_SIZE = 100
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    await c.env.BILL_QUEUE.sendBatch(
      rows.slice(i, i + BATCH_SIZE)
        .filter(r => r.externalId)
        .map(r => ({ body: { tenantId: c.env.TENANT_ID, billId: r.externalId!, forceAI: true } }))
    )
  }
  return c.json({ queued: rows.length, scope, ...(format ? { format } : {}) })
})

// POST /admin/promote-bill/:billId — promote a stub bill to full tracking.
// Looks up the bill's handle (externalId), parses out central's bill id,
// and proxies to central /tenants/promote-bill/:tenantId/:billId.
adminApiRouter.post('/promote-bill/:billId', async (c) => {
  const billId = c.req.param('billId')
  const db = getDb(c.env.DB)

  const bill = await db.select({ externalId: bills.externalId, matchType: bills.matchType, aiProcessedAt: bills.aiProcessedAt, aiSkipReason: bills.aiSkipReason })
    .from(bills)
    .where(eq(bills.id, billId))
    .get()
  if (!bill) return c.json({ error: 'bill not found' }, 404)
  if (!bill.externalId) {
    return c.json({ error: 'bill has no externalId' }, 400)
  }
  const centralBillId = parseHandle(bill.externalId)
  if (centralBillId === null) {
    return c.json({ error: 'bill is not a LegiScan-backed bill, cannot promote' }, 400)
  }

  // Already tracked and analyzed (or permanently skipped): a promote would only force the model again.
  // Regenerate is reprocess-bill.
  if (bill.matchType && (bill.aiProcessedAt || bill.aiSkipReason)) {
    return c.json({ ok: true, billId, matchType: bill.matchType })
  }

  const res = await centralFetch(c.env, `/tenants/promote-bill/${c.env.TENANT_ID}/${centralBillId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ interactive: true }),
  })
  if (!res.ok) {
    const errText = await res.text()
    let centralError = 'unknown'
    try {
      const parsed = JSON.parse(errText) as { error?: string }
      if (parsed.error) centralError = parsed.error
    } catch {
      // body wasn't JSON; truncate to avoid leaking large HTML bodies
      centralError = errText.slice(0, 200)
    }
    return c.json({ error: `central promote failed: ${res.status} ${centralError}` }, 502)
  }

  const result = await res.json() as { ok?: boolean; matchType?: string }
  return c.json({ ok: true, billId, matchType: result.matchType })
})

// POST /admin/clear-interactions
adminApiRouter.post('/clear-interactions', requireOwner, async (c) => {
  const db = getDb(c.env.DB)
  await db.delete(commentReactions)
  await db.delete(comments)
  await db.delete(memberVotes)
  await db.delete(officialPositions)
  await db.delete(notes)
  await db.update(bills).set({ priority: null })
  await db.delete(feedEvents)
  return c.json({ ok: true })
})

// POST /admin/register-with-central
adminApiRouter.post('/register-with-central', async (c) => {
  const db = getDb(c.env.DB)
  await registerWithCentral(c.env, db)
  return c.json({ ok: true })
})


