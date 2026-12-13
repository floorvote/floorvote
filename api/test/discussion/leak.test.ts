// The discussion leak test (#1172). It stores a comment, a reaction, an attachment, a notification, a mute, a
// comment's feed event, and a member vote, each marked with one phrase, turns team discussion off, and then reads
// everything a member or an owner can: every GET route the API serves (found from the app's own route table, so a
// new route is covered the day it lands), every export table, the emails the scheduled jobs send, and the counts
// central pulls. It fails if the phrase shows up anywhere, or if anything reports a vote, a comment, or an unread
// notification. A first pass with discussion on checks that the same reads do find the phrase, so the test can't
// pass by reading nothing.
import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { appFetch, clearDb, seedUser, seedSession, seedBill, stubFetch } from '../helpers'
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
      id: attachmentId, commentId, uploaderId: memberId, r2Key: `t/${MARK}.pdf`, name: `${MARK}.pdf`,
      contentType: 'application/pdf', size: 10, confirmedAt: '2026-12-01 00:00:00',
    })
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
      for (const id of [billId, commentId, attachmentId, eventId, ownerId, memberId]) {
        const filled = fill(r.path, id)
        if (filled.includes('__table__')) for (const t of EXPORT_TABLES) paths.add(filled.replace('__table__', t))
        else paths.add(filled)
      }
    }
    // The list's scopes and sorts read votes and comments too.
    for (const q of ['myBills=1', 'unvoted=1', 'sort=votes', 'sort=comments', 'sort=activity']) paths.add(`/api/bills?${q}`)
    return [...paths]
  }

  async function readAll(bindings: object): Promise<Map<string, unknown>> {
    stubFetch(() => new Response('{}', { status: 404 }))
    const bodies = new Map<string, unknown>()
    for (const path of getPaths()) {
      for (const cookie of [ownerCookie, memberCookie]) {
        const res = await appFetch(path, { headers: { Cookie: cookie } }, bindings)
        const text = await res.text()
        let body: unknown = text
        try { body = JSON.parse(text) } catch { /* not JSON: check the text */ }
        bodies.set(`${cookie === ownerCookie ? 'owner' : 'member'} GET ${path}`, body)
      }
    }
    return bodies
  }

  it('reads it everywhere while discussion is on, so the reads below are real', async () => {
    const bodies = await readAll(env)
    const seen = [...bodies].filter(([, body]) => JSON.stringify(body).toLowerCase().includes(MARK)).map(([k]) => k)
    expect(seen).toEqual(expect.arrayContaining([
      `member GET /api/bills/${billId}`,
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

  async function sendAll(bindings: object): Promise<string[]> {
    const sent: string[] = []
    stubFetch((url, init) => {
      sent.push(`${url} ${typeof init?.body === 'string' ? init.body : ''}`)
      return new Response(JSON.stringify({ id: 'x', data: [] }), { status: 200 })
    })
    const db = getDb(env.DB)
    await db.insert(feedEvents).values({ id: crypto.randomUUID(), type: 'bill_updated', billId, userId: 'system', metadata: JSON.stringify({ changes: [] }) })
    await runDigest(bindings as never, db, { ignoreSchedule: true })
    await runWeekAhead(bindings as never, db)
    await runHearingAlerts(bindings as never, db)
    return sent
  }

  it('sends it in the digest while discussion is on, so the emails below are real', async () => {
    const sent = await sendAll(env)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.some(s => s.toLowerCase().includes(MARK))).toBe(true)
  })

  it('sends none of it in an email', async () => {
    const sent = await sendAll(OFF)
    expect(sent.length).toBeGreaterThan(0)
    expect(sent.filter(s => s.toLowerCase().includes(MARK))).toEqual([])
  })

  it('refuses a new comment, so no mention or reply email goes out', async () => {
    const calls = stubFetch()
    const res = await appFetch(`/api/bills/${billId}/comments`, {
      method: 'POST', headers: { Cookie: memberCookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: `<p>${MARK} again</p>` }),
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
