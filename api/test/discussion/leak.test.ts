// The discussion leak test (#1172). It stores a comment, a reaction, an attachment, a notification, a mute, a
// comment's feed event, and a member vote, each marked with one phrase, turns team discussion off, and then reads
// everything a member or an owner can: every GET route the API serves (found from the app's own route table, so a
// new route is covered the day it lands), every export table, the emails the scheduled jobs send, and the counts
// central pulls. It fails if the phrase shows up anywhere, or if anything reports a vote, a comment, or an unread
// notification. A first pass with discussion on checks that the same reads do find the phrase, so the test can't
// pass by reading nothing, and no read may fail outright in either pass. A last pass reads everything again with the
// discussion rows gone: with discussion off, every answer must be the same as with them stored, so nothing (a count,
// an order, a flag) can depend on them. Each scheduled email is checked on its own, and each must send.
import { describe, it, expect, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { appFetch, clearDb, seedUser, seedSession, seedBill, seedCalendarEvent, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import {
  associationConfig, billMutes, commentAttachments, commentReactions, comments, feedEvents, memberVotes, notifications,
} from '../../src/db/schema'
import { computeEngagementSnapshot } from '../../src/lib/engagementSnapshot'
import { runDigest } from '../../src/lib/digest'
import { runWeekAhead } from '../../src/lib/weekAhead'
import { runHearingAlerts } from '../../src/lib/hearingAlerts'
import { EXPORT_TABLES } from '../../../shared/exportTables'

const MARK = 'zqleakmarker'
const OFF = { ...env, DISCUSSION_FEATURES: 'off' }
const ATTACHMENT_KEY = `${env.TENANT_ID}/${MARK}.pdf`
const ATTACHMENT_BYTES = new TextEncoder().encode(`%PDF-1.4 ${MARK}`)

/** A response with what may change from one read to the next left out (none so far: add a key here with its reason). */
function volatileFree(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(volatileFree)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !VOLATILE_KEYS.has(key)).map(([k, v]) => [k, volatileFree(v)]))
}
const VOLATILE_KEYS = new Set<string>([])

/** What a response must not hold with discussion off: the phrase, a vote, a comment, or an unread notification. */
function leaks(value: unknown, path = '$'): string[] {
  if (typeof value === 'string') return value.toLowerCase().includes(MARK) ? [`${path} holds the marker`] : []
  if (Array.isArray(value)) return value.flatMap((v, i) => leaks(v, `${path}[${i}]`))
  if (value === null || typeof value !== 'object') return []
  const found: string[] = []
  for (const [key, v] of Object.entries(value)) {
    const at = `${path}.${key}`
    if (key === 'myVote' && v !== null) found.push(`${at} is ${JSON.stringify(v)}`)
    if (key === 'voteCounts' && v && typeof v === 'object' && Object.values(v).some(n => n !== 0)) found.push(`${at} counts votes`)
    if (key === 'hasComment' && v === true) found.push(`${at} is true`)
    if (['commentCount', 'commentsTotal', 'unreadCount', 'voteCount', 'votes_cast', 'comments_written', 'comment_reactions'].includes(key) && typeof v === 'number' && v !== 0) {
      found.push(`${at} is ${v}`)
    }
    if (['memberVotes', 'comments', 'notifications', 'reactions', 'attachments'].includes(key) && Array.isArray(v) && v.length > 0) {
      found.push(`${at} lists ${v.length}`)
    }
    found.push(...leaks(v, at))
  }
  return found
}

describe('with team discussion off, nothing of it leaks', () => {
  let ownerCookie: string
  let memberCookie: string
  let billId: string
  let ownerId: string
  let memberId: string
  const eventId = `event-${MARK}`
  const commentId = `comment-${MARK}`
  const attachmentId = `attachment-${MARK}`

  beforeEach(async () => {
    await clearDb()
    const db = getDb(env.DB)
    ownerId = await seedUser({ role: 'owner', email: 'owner@example.com' })
    memberId = await seedUser({ role: 'member', email: 'member@example.com' })
    ownerCookie = `session=${await seedSession(ownerId)}`
    memberCookie = `session=${await seedSession(memberId)}`
    billId = await seedBill({ billNumber: 'HB 1', matchType: 'keyword', priority: 'high' })
    await db.insert(comments).values({ id: commentId, billId, userId: memberId, content: `<p>Call the sponsor, ${MARK}</p>` })
    await db.insert(commentReactions).values({ id: `reaction-${MARK}`, commentId, userId: ownerId, emoji: '👍' })
    await db.insert(commentAttachments).values({
      id: attachmentId, commentId, uploaderId: memberId, r2Key: ATTACHMENT_KEY, name: `${MARK}.pdf`,
      contentType: 'application/pdf', size: ATTACHMENT_BYTES.length, confirmedAt: '2026-12-01 00:00:00',
    })
    // The file itself, under this instance's key, so the attachment route serves it while discussion is on.
    await env.ATTACHMENTS_BUCKET.put(ATTACHMENT_KEY, ATTACHMENT_BYTES)
    await db.insert(notifications).values({ id: `notification-${MARK}`, recipientId: ownerId, kind: 'reply', billId, commentId, actorId: memberId })
    await db.insert(billMutes).values({ userId: ownerId, billId })
    await db.insert(feedEvents).values({ id: eventId, type: 'comment_added', billId, userId: memberId, metadata: JSON.stringify({ preview: MARK, commentId }) })
    await db.insert(memberVotes).values({ id: `vote-${MARK}`, billId, userId: memberId, position: 'support' })
    // Every email a scheduled job might send goes to someone who wants it.
    await db.insert(associationConfig).values({ key: 'notification_emails_enabled', value: 'true' }).onConflictDoNothing()
  })

  /** Each GET path the API serves, its parameters filled with the seeded rows' ids (and, for an export, each table). */
  function getPaths(): string[] {
    const fill = (path: string, id: string) => path.replace(/:table\b[^/]*/g, '__table__').replace(/:[A-Za-z]+(\{[^}]*\})?\??/g, id).replace(/\*$/, '')
    const paths = new Set<string>()
    for (const r of app.routes) {
      if (r.method !== 'GET' && r.method !== 'ALL') continue
      if (!r.path.startsWith('/api/')) continue
      // Health reads no team data, and under test its build constant (BUILD_SHA) is undefined, so it answers 500.
      if (r.path === '/api/health') continue
      for (const id of [billId, commentId, attachmentId, eventId, ownerId, memberId]) {
        const filled = fill(r.path, id)
        if (filled.includes('__table__')) for (const t of EXPORT_TABLES) paths.add(filled.replace('__table__', t))
        else paths.add(filled)
      }
    }
    // The list's scopes read votes and comments too. (No sort does.)
    for (const q of ['myBills=1', 'unvoted=1', 'myBills=1&unvoted=1']) {
      paths.add(`/api/bills?${q}`)
      paths.add(`/api/bills/facets?${q}`)
    }
    return [...paths]
  }

  /** Every read's body, by route, and the routes that failed outright (a 5xx). */
  async function readAll(bindings: object): Promise<Map<string, unknown>> {
    stubFetch(() => new Response('{}', { status: 404 }))
    const bodies = new Map<string, unknown>()
    const failed: string[] = []
    for (const path of getPaths()) {
      for (const cookie of [ownerCookie, memberCookie]) {
        const route = `${cookie === ownerCookie ? 'owner' : 'member'} GET ${path}`
        const res = await appFetch(path, { headers: { Cookie: cookie } }, bindings)
        if (res.status >= 500) failed.push(`${route}: ${res.status}`)
        const text = await res.text()
        let body: unknown = text
        try { body = JSON.parse(text) } catch { /* not JSON: check the text */ }
        bodies.set(route, { status: res.status, body })
      }
    }
    // A read that fails can't show whether it leaks, so none may.
    expect(failed).toEqual([])
    return bodies
  }

  it('reads it everywhere while discussion is on, so the reads below are real', async () => {
    const bodies = await readAll(env)
    const seen = [...bodies].filter(([, body]) => JSON.stringify(body).toLowerCase().includes(MARK)).map(([k]) => k)
    expect(seen).toEqual(expect.arrayContaining([
      `member GET /api/bills/${billId}`,
      `member GET /api/attachments/${attachmentId}`,
      'owner GET /api/admin/export/comments',
      'owner GET /api/notifications',
      'member GET /api/feed',
    ]))
    // The counts the off-pass checks are nonzero here, on each surface that carries them.
    const counted = [...bodies].filter(([, body]) => leaks({ x: body }).some(l => !l.includes('marker'))).map(([k]) => k)
    expect(counted).toEqual(expect.arrayContaining([
      'member GET /api/bills', 'member GET /api/bills?myBills=1', 'owner GET /api/admin/members', 'member GET /api/stats/sidebar',
    ]))
  })

  it('shows none of it on any GET route or export', async () => {
    const bodies = await readAll(OFF)
    const found = [...bodies].flatMap(([route, body]) => leaks(body).map(l => `${route}: ${l}`))
    expect(found).toEqual([])
  })

  it('answers every read the same with the discussion rows stored as with them gone', async () => {
    const stored = await readAll(OFF)
    const db = getDb(env.DB)
    await db.delete(commentReactions)
    await db.delete(commentAttachments)
    await db.delete(notifications)
    await db.delete(billMutes)
    await db.delete(feedEvents).where(eq(feedEvents.id, eventId))
    await db.delete(comments)
    await db.delete(memberVotes)
    const gone = await readAll(OFF)
    const differ = [...stored].filter(([route, body]) => JSON.stringify(volatileFree(body)) !== JSON.stringify(volatileFree(gone.get(route))))
      .map(([route, body]) => `${route}: ${JSON.stringify(volatileFree(body)).slice(0, 300)} vs ${JSON.stringify(volatileFree(gone.get(route))).slice(0, 300)}`)
    expect(differ).toEqual([])
  })

  // Each scheduled job's emails, on its own, with what each needs to send: a digest event, a hearing in the week ahead
  // on the instance's week ahead day, and a hearing set on short notice for the hearing alert.
  const JOBS = {
    digest: (bindings: object) => runDigest(bindings as never, getDb(env.DB), { ignoreSchedule: true }),
    weekAhead: (bindings: object) => runWeekAhead(bindings as never, getDb(env.DB)),
    hearingAlerts: (bindings: object) => runHearingAlerts(bindings as never, getDb(env.DB), { now: new Date(Date.now()) }),
  } as const

  async function sendFrom(job: keyof typeof JOBS, bindings: object): Promise<string[]> {
    const db = getDb(env.DB)
    const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10)
    await db.insert(feedEvents).values({ id: crypto.randomUUID(), type: 'bill_updated', billId, userId: 'system', metadata: JSON.stringify({ changes: [] }) })
    await db.insert(associationConfig).values({ key: 'week_ahead_day', value: String(new Date().getUTCDay()) }).onConflictDoNothing()
    const uid = `hearing-${MARK}@test`
    const hearing = { date: day(1), time: '09:00:00', location: 'Room 412', description: 'Committee hearing' }
    await seedCalendarEvent(billId, { uid, kind: 'hearing', ...hearing })
    // Recorded before the alert's lag, so the hourly job reads it now.
    const recorded = new Date(Date.now() - 45 * 60_000).toISOString().replace('T', ' ').slice(0, 19)
    await db.insert(feedEvents).values({
      id: crypto.randomUUID(), type: 'hearing_added', billId, userId: 'system', metadata: JSON.stringify({ ...hearing, uid }), createdAt: recorded,
    })
    const sent: string[] = []
    stubFetch((url, init) => {
      sent.push(`${url} ${typeof init?.body === 'string' ? init.body : ''}`)
      return new Response(JSON.stringify({ id: 'x', data: [] }), { status: 200 })
    })
    await JOBS[job](bindings)
    return sent
  }

  it('sends it in the digest while discussion is on, so the emails below are real', async () => {
    const sent = await sendFrom('digest', env)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.some(s => s.toLowerCase().includes(MARK))).toBe(true)
  })

  it.each(Object.keys(JOBS) as (keyof typeof JOBS)[])('sends the %s email with discussion off, and none of it in it', async (job) => {
    const sent = await sendFrom(job, OFF)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.filter(s => s.toLowerCase().includes(MARK))).toEqual([])
  })

  it('sends a mention email while discussion is on, so the refusal below is real', async () => {
    const calls = stubFetch(() => new Response(JSON.stringify({ id: 'x' }), { status: 200 }))
    const res = await appFetch(`/api/bills/${billId}/comments`, {
      method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `<p><span data-type="mention" data-id="user:${ownerId}" data-label="Owner">@Owner</span> ${MARK} again</p>` }),
    }, env)
    expect(res.status).toBe(201)
    expect(calls).toHaveBeenCalled()
  })

  it('refuses a new comment, so no mention or reply email goes out', async () => {
    const calls = stubFetch()
    const res = await appFetch(`/api/bills/${billId}/comments`, {
      method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `<p><span data-type="mention" data-id="user:${ownerId}" data-label="Owner">@Owner</span> ${MARK} again</p>` }),
    }, OFF)
    expect(res.status).toBe(403)
    expect(calls).not.toHaveBeenCalled()
  })

  it('reports none of it to central', async () => {
    const snapshot = await computeEngagementSnapshot(OFF, getDb(env.DB), ['example.org'])
    expect(leaks(snapshot)).toEqual([])
    expect(snapshot.metrics.bills_with_engagement).toBe(0)
  })
})
