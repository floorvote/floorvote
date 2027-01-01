import { describe, it, expect, beforeEach } from 'vitest'
import { env } from 'cloudflare:test'
import { clearDb, seedBill } from '../helpers'
import { runDemoReset } from '../../src/lib/demoReset'
import { DEMO_SEEDS, resolveDemoSeed } from '../../src/lib/demoSeeds'
import type { DemoSeedFeedEvent } from '../../src/lib/demoSeeds/types'
import {
  LM_BILLS, LM_BILL_UPDATED_EVENTS, LM_COMPANION_BILLS, LM_HEARING_CHANGE_SOURCES, LM_HEARING_NOTICE_SOURCES,
  LM_RECENT_ACTIVITY_EVENTS, LM_NO_PRIORITY_ACTIONS,
} from '../../src/lib/demoSeeds/lakeMichigan/bills'
import {
  stripHtml, commentPreviewText, commentReplyContext, commentQuotingContext, truncateWithEllipsis, COMMENT_PREVIEW_MAX, PASSIVE_EVENT_TYPES, LEGISLATIVE_EVENT_TYPES, type FeedEvent,
} from '../../../shared/feedUtils'
import { LM_USER_ROLES } from '../../src/lib/demoSeeds/lakeMichigan/roster'

describe('lake-michigan seed registration', () => {
  it('is registered under its slug', () => {
    const s = DEMO_SEEDS['lake-michigan']
    expect(s).toBeDefined()
    expect(s.slug).toBe('lake-michigan')
    expect(resolveDemoSeed('lake-michigan')).toBe(s)
  })

  it('is a multi-state seed covering the four states plus Congress', () => {
    expect(DEMO_SEEDS['lake-michigan'].stateCoverage).toEqual(['MI', 'WI', 'IL', 'IN', 'US'])
  })

  it('names the organization without the Demo prefix (the machinery adds it)', () => {
    const n = DEMO_SEEDS['lake-michigan'].associationName
    expect(n).toBe('Lake Michigan Alliance')
    expect(n).not.toContain('Demo')
  })

  it('carries one session per covered jurisdiction, with LegiScan identifiers', () => {
    const ids = DEMO_SEEDS['lake-michigan'].sessions.data.map(s => s.identifier).sort()
    // WI is 2197 (2025-2026 Regular Session), NOT 2264 (May 2026 special session).
    expect(ids).toEqual(['2176', '2183', '2197', '2199', '2234'])
  })

  it('tells the visitor the org is fictional and that changes reset', () => {
    const b = DEMO_SEEDS['lake-michigan'].bannerText
    expect(b).not.toMatch(/read-only/i)
    expect(b).not.toMatch(/nightly/i)
    expect(b).toMatch(/fictional/i)
    // Each invented category must be named. The seed carries fictional recent
    // legislative activity (LM_RECENT_ACTIVITY_EVENTS) on top of real bills, so
    // the banner has to disclose that too — a visitor who looks a bill up should
    // not be surprised by an action that never happened.
    expect(b).toContain('the organization, its staff, the hearing dates, and the most recent legislative activity are fictional')
    expect(b).toMatch(/resets every few hours/i)
    // Member-facing copy never says "instance".
    expect(b.startsWith('This is a demo.')).toBe(true)
    expect(b).not.toMatch(/instance/i)
  })

  it('ships no keyword that is empty or duplicated', () => {
    const k = DEMO_SEEDS['lake-michigan'].keywords
    expect(k.length).toBeGreaterThan(10)
    expect(k.every(x => x.trim().length > 0)).toBe(true)
    expect(new Set(k).size).toBe(k.length)
  })

  it('offers the standard position vocabulary', () => {
    expect(DEMO_SEEDS['lake-michigan'].positionVocabulary)
      .toEqual(['Support', 'Oppose', 'Amend', 'Monitor', 'No Position'])
  })

  it('leaves the optional widgets off so a visitor can turn them on', () => {
    const m = DEMO_SEEDS['lake-michigan'].modules
    expect(m['waiting-for-vote']).toBe(false)
    expect(m['upcoming-hearings']).toBe(false)
    expect(m['calendar']).toBe(true)
  })
})

describe('lake-michigan roster', () => {
  const s = DEMO_SEEDS['lake-michigan']

  it('has 15 staff, one of them the shared demo visitor account', () => {
    expect(s.users).toHaveLength(15)
    expect(s.users.filter(u => u.id === 'demo-user')).toHaveLength(1)
  })

  it('gives everyone a plain job title, not a Title · Org compound', () => {
    for (const u of s.users) {
      expect(u.title.length).toBeGreaterThan(3)
      expect(u.title).not.toContain('·')
    }
  })

  it('has three admins and the rest members', () => {
    expect(s.users.filter(u => u.role === 'admin')).toHaveLength(3)
  })

  it('has five jurisdiction teams and three single-word working groups', () => {
    const names = s.roles.map(r => r.name)
    expect(s.roles).toHaveLength(8)
    for (const t of ['Michigan Team', 'Wisconsin Team', 'Illinois Team', 'Indiana Team', 'Federal Team']) {
      expect(names).toContain(t)
    }
    for (const g of ['Infrastructure', 'Contaminants', 'Habitat']) {
      expect(names).toContain(g)
      expect(g.split(' ')).toHaveLength(1)
    }
  })

  it('puts every person on exactly one jurisdiction team', () => {
    const jur = new Set(s.roles.filter(r => r.name.endsWith(' Team')).map(r => r.id))
    for (const u of s.users) {
      const mine = s.userRoles.filter(ur => ur.userId === u.id && jur.has(ur.roleId))
      expect(mine, `${u.id} jurisdiction teams`).toHaveLength(1)
    }
  })

  it('references only real user and role ids in userRoles', () => {
    const uids = new Set(s.users.map(u => u.id))
    const rids = new Set(s.roles.map(r => r.id))
    for (const ur of s.userRoles) {
      expect(uids.has(ur.userId), `user ${ur.userId}`).toBe(true)
      expect(rids.has(ur.roleId), `role ${ur.roleId}`).toBe(true)
    }
  })

  it('defines five custom fields with Policy Concerns pinned', () => {
    expect(s.customFields).toHaveLength(5)
    const pinned = s.customFields.filter(f => f.pinned)
    expect(pinned).toHaveLength(1)
    expect(pinned[0].name).toBe('Policy Concerns')
    // The Working Group field and the working-group roles are meant to be ONE
    // vocabulary, so derive the expectation from the roles rather than restating a
    // literal — otherwise renaming a role leaves this passing while the two drift.
    const wg = s.customFields.find(f => f.slug === 'working-group')!
    const workingGroupRoles = s.roles.filter(r => !r.name.endsWith(' Team')).map(r => r.name)
    expect(workingGroupRoles).toHaveLength(3)
    expect(wg.options).toEqual(workingGroupRoles)
  })

  it('gives dropdowns options and non-dropdowns none', () => {
    for (const f of s.customFields) {
      if (f.type === 'dropdown') expect(Array.isArray(f.options)).toBe(true)
      else expect(f.options).toBeNull()
    }
  })
})

describe('lake-michigan bills', () => {
  const s = DEMO_SEEDS['lake-michigan']
  const extIds = () => s.priorities.map(p => p.externalId)

  it('tracks 20 bills, every one with a priority', () => {
    expect(s.priorities).toHaveLength(20)
    for (const p of s.priorities) {
      expect(['high', 'medium', 'low']).toContain(p.priority)
      expect(p.externalId).toMatch(/^legiscan:\d+$/)
    }
    expect(new Set(extIds()).size).toBe(20)
  })

  it('spans all five jurisdictions', () => {
    const byJur = new Map<string, number>()
    for (const b of LM_BILLS) byJur.set(b.jurisdiction, (byJur.get(b.jurisdiction) ?? 0) + 1)
    expect([...byJur.keys()].sort()).toEqual(['IL', 'IN', 'MI', 'US', 'WI'])
    expect(byJur.get('MI')).toBe(5)
    expect(byJur.get('WI')).toBe(4)
    expect(byJur.get('IL')).toBe(4)
    expect(byJur.get('IN')).toBe(3)
    expect(byJur.get('US')).toBe(4)
  })

  it('schedules hearings only on bills that are still live', () => {
    const live = new Set(LM_BILLS.filter(b => b.live).map(b => b.externalId))
    const hearings = s.calendarEvents.filter(e => e.source === 'hearing')
    expect(hearings.length).toBeGreaterThanOrEqual(6)
    for (const h of hearings) {
      expect(h.externalId, `hearing ${h.id} must be on a live bill`).not.toBeNull()
      expect(live.has(h.externalId!), `hearing ${h.id} on ${h.externalId}`).toBe(true)
    }
    // Advertising a future committee date is a claim about what will happen, so
    // it has to be on a live bill — that is what the loop above guards. A PAST
    // hearing is a record of what already did, and carries no such claim, so the
    // upcoming check applies only to future entries. Both kinds must exist: the
    // calendar previously held one past event in total and read as a to-do list
    // rather than a calendar.
    const upcoming = hearings.filter(h => h.offsetDays > 0)
    const past = hearings.filter(h => h.offsetDays < 0)
    expect(upcoming.length, 'needs upcoming hearings').toBeGreaterThanOrEqual(6)
    expect(past.length, 'needs past hearings').toBeGreaterThanOrEqual(1)
    expect(hearings.some(h => h.offsetDays === 0), 'no hearing should land on today').toBe(false)
  })

  it('references only known bills and users from bill-linked rows', () => {
    const known = new Set(extIds())
    const uids = new Set(s.users.map(u => u.id))
    for (const p of s.positions) {
      expect(known.has(p.externalId), `position ${p.id}`).toBe(true)
      expect(uids.has(p.setBy), `position setBy ${p.setBy}`).toBe(true)
    }
    for (const v of s.customFieldValues) {
      expect(known.has(v.externalId), `cfv ${v.externalId}`).toBe(true)
      expect(uids.has(v.setBy), `cfv setBy ${v.setBy}`).toBe(true)
    }
    for (const e of s.calendarEvents) {
      if (e.externalId !== null) expect(known.has(e.externalId), `event ${e.id}`).toBe(true)
    }
  })

  it('uses only defined custom field ids and valid dropdown options', () => {
    const byId = new Map(s.customFields.map(f => [f.id, f]))
    for (const v of s.customFieldValues) {
      const f = byId.get(v.fieldId)
      expect(f, `field ${v.fieldId}`).toBeDefined()
      if (f!.type === 'dropdown') expect(f!.options).toContain(v.value)
      if (f!.type === 'binary') expect(v.value).toBe('1')
    }
  })

  it('gives every bill_updated event a system author and real change records', () => {
    const upd = s.feedEvents.filter(e => e.type === 'bill_updated')
    expect(upd.length).toBeGreaterThanOrEqual(20)
    for (const e of upd) {
      expect(e.userId).toBe('system')
      const changes = (e.metadata as { changes?: unknown[] }).changes
      expect(Array.isArray(changes) && changes!.length > 0, `event ${e.id}`).toBe(true)
    }
  })
})

describe('lake-michigan derived feed events', () => {
  const s = DEMO_SEEDS['lake-michigan']

  it('emits exactly one comment_added event per comment', () => {
    const ev = s.feedEvents.filter(e => e.type === 'comment_added')
    expect(ev).toHaveLength(s.comments.length)
    const ids = ev.map(e => (e.metadata as { commentId: string }).commentId).sort()
    expect(ids).toEqual(s.comments.map(c => c.id).sort())
  })

  it('derives each preview from its comment, so they cannot drift', () => {
    const byId = new Map(s.comments.map(c => [c.id, c]))
    for (const e of s.feedEvents.filter(x => x.type === 'comment_added')) {
      const m = e.metadata as { commentId: string; preview: string }
      const c = byId.get(m.commentId)!
      expect(m.preview).toBe(truncateWithEllipsis(commentPreviewText(c.content), COMMENT_PREVIEW_MAX))
      expect(e.userId).toBe(c.userId)
      expect(e.externalId).toBe(c.externalId)
      expect(e.daysAgo).toBe(c.daysAgo)
    }
  })

  it('carries mentioned user ids on events whose comment mentions someone', () => {
    for (const e of s.feedEvents.filter(x => x.type === 'comment_added')) {
      const m = e.metadata as { commentId: string; mentionedUserIds?: string[] }
      const expected = s.mentions.filter(x => x.commentId === m.commentId).map(x => x.userId).sort()
      expect((m.mentionedUserIds ?? []).slice().sort()).toEqual(expected)
    }
  })

  it('carries a hearing notice per listed source, detailed straight from the calendar', () => {
    // Keyed on the calendar row `hearingNotice()` actually read, not on a row found
    // by bill: a bill carrying two hearings would let a bill-keyed lookup match the
    // wrong one and pass while the feed row and the calendar disagreed.
    const sourceOf = new Map(LM_HEARING_NOTICE_SOURCES.map(x => [x.eventId, x.calendarId]))
    const hearings = s.feedEvents.filter(e => e.type === 'hearing_added')
    // Count tracks LM_HEARING_NOTICE_SOURCES, which the next line pins exactly;
    // this guards against a notice being derived from nowhere.
    expect(hearings).toHaveLength(LM_HEARING_NOTICE_SOURCES.length)
    expect(hearings.map(e => e.id).sort()).toEqual([...sourceOf.keys()].sort())
    for (const e of hearings) {
      expect(e.userId).toBe('system')
      const cal = s.calendarEvents.find(c => c.id === sourceOf.get(e.id))
      expect(cal, `hearing event ${e.id} needs its source calendar entry`).toBeDefined()
      expect(cal!.source).toBe('hearing')
      expect(e.externalId).toBe(cal!.externalId)
      // A hearing the committee later moved was announced in its earlier room; the
      // calendar holds where it ended up.
      const moved = LM_HEARING_CHANGE_SOURCES.find(x => x.calendarId === cal!.id)
      expect(e.metadata).toEqual({ time: cal!.time, location: moved?.previousLocation ?? cal!.location, description: cal!.description })
      // The point of the type change: no invented LegiScan action string rides along.
      expect(e.metadata, `${e.id} must not carry bill_updated changes`).not.toHaveProperty('changes')
    }
  })

  it('lands each hearing notice ahead of thread that reacts to it', () => {
    // Read top-down, a notice that arrives after the staff are already planning for
    // the hearing makes them look clairvoyant and the system look late. Whether a
    // given sentence is "reacting" is not machine-readable, but the necessary
    // condition is: some comment on that bill has to postdate the notice.
    for (const e of s.feedEvents.filter(x => x.type === 'hearing_added')) {
      const after = s.comments.filter(c => c.externalId === e.externalId && c.daysAgo < e.daysAgo)
      expect(after.length, `nothing in ${e.externalId}'s thread postdates notice ${e.id}`)
        .toBeGreaterThan(0)
    }
  })

  it('changes a hearing only after announcing it, detailed straight from the calendar', () => {
    const sourceOf = new Map(LM_HEARING_CHANGE_SOURCES.map(x => [x.eventId, x.calendarId]))
    const noticeOf = new Map(LM_HEARING_NOTICE_SOURCES.map(x => [x.calendarId, x.eventId]))
    const changes = s.feedEvents.filter(e => e.type === 'hearing_changed')
    expect(changes.map(e => e.id).sort()).toEqual([...sourceOf.keys()].sort())
    for (const e of changes) {
      const cal = s.calendarEvents.find(c => c.id === sourceOf.get(e.id))
      expect(cal, `hearing change ${e.id} needs its source calendar entry`).toBeDefined()
      expect(cal!.source).toBe('hearing')
      expect(cal!.offsetDays, `${e.id} changes a hearing that has already happened`).toBeGreaterThan(0)
      expect(e.userId).toBe('system')
      expect(e.externalId).toBe(cal!.externalId)
      // The calendar row is the hearing as it stands after the change, and the change
      // has to show something new, or it reads as a correction to nothing.
      expect(e.metadata).toEqual({ time: cal!.time, location: cal!.location, description: cal!.description })
      const previous = LM_HEARING_CHANGE_SOURCES.find(x => x.eventId === e.id)!.previousLocation
      expect(previous, `${e.id} names no earlier room`).toEqual(expect.any(String))
      expect(previous, `${e.id} moves the hearing nowhere`).not.toBe(cal!.location)
      // A change to a hearing the feed never announced reads as a correction to nothing.
      const notice = s.feedEvents.find(x => x.id === noticeOf.get(cal!.id))
      expect(notice, `${e.id} needs a notice for ${cal!.id}`).toBeDefined()
      expect(notice!.daysAgo, `${e.id} lands before its notice`).toBeGreaterThan(e.daysAgo)
    }
  })

  it('moves no action into the recent window that the bill history already reports', () => {
    // LM_BILL_UPDATED_EVENTS is the real record. Reporting one of its actions again
    // at a recent date shows the bill doing the same thing twice, months apart,
    // while its actions tab lists it once. Containment catches a shortened copy as
    // well as an exact one.
    const norm = (v: string | null) => (v ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '')
    const actionsOf = (evs: typeof LM_BILL_UPDATED_EVENTS) => evs.flatMap(e =>
      (e.metadata as { changes: Array<{ changeType: string; newValue: string | null }> }).changes
        .filter(c => c.changeType === 'action_added').map(c => ({ id: e.id, bill: e.externalId, action: norm(c.newValue) })))
    const history = actionsOf(LM_BILL_UPDATED_EVENTS)
    for (const r of actionsOf(LM_RECENT_ACTIVITY_EVENTS)) {
      const copy = history.find(h => h.bill === r.bill && h.action !== '' && r.action !== ''
        && (h.action.includes(r.action) || r.action.includes(h.action)))
      expect(copy, `${r.id} "${r.action}" repeats ${copy?.id}`).toBeUndefined()
    }
  })

  it('names the chamber on the action records of bills that crossed chambers', () => {
    // Each entry: the event, and the chamber every action in it happened in. A bill's
    // actions move from its origin chamber to the other, so the feed line says where.
    const chambers: Record<string, string> = {
      'lm-fe-u-mi-hb4427-1': 'H', 'lm-fe-u-mi-hb4427-2': 'S',
      'lm-fe-u-mi-hb5308-1': 'H', 'lm-fe-u-mi-hb5308-2': 'S',
      'lm-fe-r-us-sb528-1': 'S', 'lm-fe-r-us-sb528-2': 'H',
      'lm-fe-u-in-sb0006-1': 'H', 'lm-fe-u-in-sb0006-2': 'S',
    }
    const all = [...LM_BILL_UPDATED_EVENTS, ...LM_RECENT_ACTIVITY_EVENTS]
    for (const [id, chamber] of Object.entries(chambers)) {
      const e = all.find(x => x.id === id)
      expect(e, `${id} exists`).toBeDefined()
      const actions = (e!.metadata as { changes: Array<{ changeType: string; chamber?: string }> }).changes.filter(c => c.changeType === 'action_added')
      expect(actions.length, `${id} has actions`).toBeGreaterThan(0)
      for (const a of actions) expect(a.chamber, `${id} action chamber`).toBe(chamber)
    }
  })

  it('leaves chamber off every change that is not a new action', () => {
    for (const e of s.feedEvents.filter(x => x.type === 'bill_updated')) {
      for (const c of (e.metadata as { changes: Array<{ changeType: string; chamber?: string }> }).changes) {
        if (c.changeType !== 'action_added') expect(c.chamber, `${e.id} ${c.changeType}`).toBeUndefined()
      }
    }
  })

  it('uses only real change types and never fabricates a hearing notice as one', () => {
    // Hearing details ride on hearing_added rows, which is what the calendar
    // reconciler emits. A bill_updated change claiming a hearing notice would be a
    // provider action string the provider never produced. The changeType check is
    // the general form of the same property: nothing outside ChangeRecord's
    // vocabulary gets invented either.
    for (const e of s.feedEvents.filter(x => x.type === 'bill_updated')) {
      const changes = (e.metadata as { changes: Array<{ changeType: string; newValue: string | null }> }).changes
      for (const ch of changes) {
        expect(['status_change', 'action_added', 'vote_added', 'amendment_added', 'sponsor_added', 'supplement_added', 'text_added'], `${e.id} changeType`)
          .toContain(ch.changeType)
        expect(ch.newValue ?? '', `${e.id}`).not.toMatch(/hearing notice/i)
      }
    }
  })

  it('gives every feed event a unique id and a known bill', () => {
    const ids = s.feedEvents.map(e => e.id)
    expect(new Set(ids).size).toBe(ids.length)
    const known = new Set([...s.priorities.map(p => p.externalId), ...LM_COMPANION_BILLS.map(c => c.externalId)])
    for (const e of s.feedEvents) expect(known.has(e.externalId), `event ${e.id}`).toBe(true)
  })
})

describe('lake-michigan discussion', () => {
  const s = DEMO_SEEDS['lake-michigan']

  // Length is guarded by the COMMENT_PREVIEW_MAX check further down, which is the
  // stricter cap; this one is only about register.
  it('writes comments as conversation, not formatted policy analysis', () => {
    for (const c of s.comments) {
      expect(c.content, `${c.id} must not use bulleted analysis`).not.toContain('<ul>')
      expect(c.content, `${c.id} must not use bold headers`).not.toContain('<strong>')
    }
  })

  it('resolves every comment, reaction, mention, vote, and note reference', () => {
    const uids = new Set(s.users.map(u => u.id))
    const rids = new Set(s.roles.map(r => r.id))
    const bills = new Set([...s.priorities.map(p => p.externalId), ...LM_COMPANION_BILLS.map(c => c.externalId)])
    const cids = new Set(s.comments.map(c => c.id))
    for (const c of s.comments) {
      expect(uids.has(c.userId), `comment ${c.id} user`).toBe(true)
      expect(bills.has(c.externalId), `comment ${c.id} bill`).toBe(true)
    }
    for (const r of s.reactions) {
      expect(cids.has(r.commentId), `reaction ${r.id} comment`).toBe(true)
      expect(uids.has(r.userId), `reaction ${r.id} user`).toBe(true)
    }
    for (const m of s.mentions) {
      expect(cids.has(m.commentId), `mention ${m.id} comment`).toBe(true)
      expect(uids.has(m.userId), `mention ${m.id} target`).toBe(true)
      if (m.sourceType === 'role') expect(rids.has(m.sourceId), `mention ${m.id} role`).toBe(true)
      else expect(uids.has(m.sourceId), `mention ${m.id} user`).toBe(true)
    }
    for (const v of s.votes) {
      expect(uids.has(v.userId), `vote ${v.id} user`).toBe(true)
      expect(bills.has(v.externalId), `vote ${v.id} bill`).toBe(true)
    }
    for (const n of s.notes) expect(bills.has(n.externalId), `note ${n.id} bill`).toBe(true)
  })

  it('never lets a reaction predate its comment', () => {
    const byId = new Map(s.comments.map(c => [c.id, c]))
    for (const r of s.reactions) {
      expect(r.daysAgo, `reaction ${r.id}`).toBeLessThanOrEqual(byId.get(r.commentId)!.daysAgo)
    }
  })

  it('has no duplicate reaction from one person on one comment with one emoji', () => {
    const seen = new Set(s.reactions.map(r => `${r.commentId}|${r.userId}|${r.emoji}`))
    expect(seen.size).toBe(s.reactions.length)
  })

  it('has one vote per member per bill', () => {
    const seen = new Set(s.votes.map(v => `${v.externalId}|${v.userId}`))
    expect(seen.size).toBe(s.votes.length)
  })

  it('never records a vote from a member who cannot vote', () => {
    // demoReset writes member_votes straight from the seed without consulting
    // users.can_vote, so a vote from a non-voting member would put the demo in a
    // state the app itself cannot produce — the vote controls are hidden for those
    // users. The seed deliberately includes one non-voter to show that state, so
    // assert both halves: the non-voter exists, and casts nothing.
    const nonVoters = new Set(s.users.filter(u => !u.canVote).map(u => u.id))
    expect(nonVoters.size, 'seed should include a non-voting member').toBeGreaterThan(0)
    for (const v of s.votes) {
      expect(nonVoters.has(v.userId), `${v.id}: ${v.userId} cannot vote`).toBe(false)
    }
  })

  it('uses only valid member vote positions, and exercises all three', () => {
    for (const v of s.votes) expect(['support', 'oppose', 'neutral']).toContain(v.position)
    // A demo that sells the voting feature has to show its third state somewhere.
    for (const p of ['support', 'oppose', 'neutral']) {
      expect(s.votes.some(v => v.position === p), `no ${p} vote anywhere`).toBe(true)
    }
  })

  // A comment longer than the preview cap renders on its feed card cut off with a
  // mid-sentence ellipsis. Nothing in this seed is long enough to need that.
  it('keeps every comment inside the feed preview, so no card ends mid-sentence', () => {
    for (const c of s.comments) {
      const text = commentPreviewText(c.content)
      expect(text.length, `${c.id} overflows the ${COMMENT_PREVIEW_MAX}-char preview: ${text}`)
        .toBeLessThanOrEqual(COMMENT_PREVIEW_MAX)
    }
  })
})

/**
 * These three checks are the ones with teeth. The derivation tests above recompute
 * a derived value with the same helper that produced it, so they lock behaviour in
 * but cannot catch bad hand-written data. Mentions ARE hand-written, and the three
 * ways they can be wrong — self-notification, a half-finished role fan-out, and a
 * row/markup mismatch — are all invisible on a casual read of the seed.
 */
describe('lake-michigan mention fan-out', () => {
  const s = DEMO_SEEDS['lake-michigan']
  const commentsById = new Map(s.comments.map(c => [c.id, c]))
  const roleMembers = (roleId: string) =>
    new Set(LM_USER_ROLES.filter(ur => ur.roleId === roleId).map(ur => ur.userId))
  /** Every `data-id="role:x"` / `data-id="user:x"` mention span in a comment. */
  const spansIn = (html: string) =>
    [...html.matchAll(/data-id="(user|role):([^"]+)"/g)].map(m => ({ sourceType: m[1], sourceId: m[2] }))
  /** Who a mention on `comment` should reach: role membership (or the named user)
   *  minus the comment's own author, exactly as api/src/discussion/mentions.ts resolves it. */
  const audience = (span: { sourceType: string; sourceId: string }, authorUserId: string) => {
    const set = span.sourceType === 'role' ? roleMembers(span.sourceId) : new Set([span.sourceId])
    set.delete(authorUserId)
    return set
  }

  it('never notifies a comment author of their own comment', () => {
    for (const m of s.mentions) {
      const author = commentsById.get(m.commentId)!.userId
      // api/src/discussion/mentions.ts filters the author out (`rm.userId !== authorUserId`),
      // so the app can never write such a row. A seeded one would show the demo
      // visitor an unread "you were mentioned" pointing at their own comment,
      // because GET /notifications returns every stored notification for them.
      expect(m.userId, `mention ${m.id} on ${m.commentId} targets its own author`).not.toBe(author)
    }
  })

  it('fans a role mention out to every member of that role except the author', () => {
    const pairs = new Set(
      s.mentions.filter(m => m.sourceType === 'role').map(m => `${m.commentId}|${m.sourceId}`),
    )
    expect(pairs.size).toBeGreaterThanOrEqual(8)
    for (const pair of pairs) {
      const [commentId, roleId] = pair.split('|')
      const got = s.mentions
        .filter(m => m.commentId === commentId && m.sourceType === 'role' && m.sourceId === roleId)
        .map(m => m.userId)
      // A partial fan-out looks fine in the UI but means some teammates silently
      // never get notified, so the whole membership has to be present.
      expect(new Set(got), `@${roleId} on ${commentId}`)
        .toEqual(audience({ sourceType: 'role', sourceId: roleId }, commentsById.get(commentId)!.userId))
      expect(got.length, `duplicate rows for @${roleId} on ${commentId}`).toBe(new Set(got).size)
    }
  })

  it('has mention rows for every mention span, and a span for every mention row', () => {
    for (const c of s.comments) {
      const rows = s.mentions.filter(m => m.commentId === c.id)
      const spans = spansIn(c.content)
      // Span → rows: markup the app would resolve into notifications must have them.
      for (const span of spans) {
        const got = rows
          .filter(m => m.sourceType === span.sourceType && m.sourceId === span.sourceId)
          .map(m => m.userId)
        expect(new Set(got), `${c.id} span ${span.sourceType}:${span.sourceId} has no matching rows`)
          .toEqual(audience(span, c.userId))
      }
      // Rows → span: a row with no markup behind it is a notification the reader
      // can't explain when they open the comment.
      const spanKeys = new Set(spans.map(x => `${x.sourceType}:${x.sourceId}`))
      for (const m of rows) {
        expect(spanKeys.has(`${m.sourceType}:${m.sourceId}`), `mention ${m.id} has no span in ${c.id}`).toBe(true)
      }
    }
  })

  // The demo visitor browses as demo-user, so these rows ARE the mentions bell.
  // Two of them used to point at comments 32 and 72 days old, which is what the
  // panel showed a first-time visitor. A stale bell reads as an abandoned demo,
  // and the seed has no other guard against one — every other mention assertion
  // is about structure, not recency.
  it("keeps the demo visitor's bell recent", () => {
    const bell = s.mentions.filter(m => m.userId === 'demo-user')
    expect(bell.length, 'the visitor needs a populated bell').toBeGreaterThanOrEqual(3)
    for (const m of bell) {
      expect(m.daysAgo, `mention ${m.id} on ${m.commentId} is stale in the bell`).toBeLessThanOrEqual(14)
    }
  })
})

describe('lake-michigan feed density', () => {
  const s = DEMO_SEEDS['lake-michigan']
  // `daysAgo` is already a whole-day bucket, so it groups directly.

  it('has enough discussion to look inhabited', () => {
    expect(s.comments.length).toBeGreaterThanOrEqual(70)
    expect(s.reactions.length).toBeGreaterThanOrEqual(30)
    expect(s.votes.length).toBeGreaterThanOrEqual(60)
  })

  it('covers every bill with at least three comments', () => {
    for (const p of s.priorities) {
      const n = s.comments.filter(c => c.externalId === p.externalId).length
      expect(n, `${p.externalId} comment count`).toBeGreaterThanOrEqual(3)
    }
  })

  it('produces at least 12 bill-day groups within the last 14 days', () => {
    const groups = new Set(
      s.feedEvents.filter(e => e.daysAgo <= 14).map(e => `${e.externalId}::${e.daysAgo}`),
    )
    expect(groups.size).toBeGreaterThanOrEqual(12)
  })

  it('produces at least 4 bill-day groups within the last 72 hours', () => {
    const groups = new Set(
      s.feedEvents.filter(e => e.daysAgo <= 3).map(e => `${e.externalId}::${e.daysAgo}`),
    )
    expect(groups.size).toBeGreaterThanOrEqual(4)
  })

  it('has at least one bill-day group carrying three or more events', () => {
    const counts = new Map<string, number>()
    for (const e of s.feedEvents) {
      const k = `${e.externalId}::${e.daysAgo}`
      counts.set(k, (counts.get(k) ?? 0) + 1)
    }
    expect(Math.max(...counts.values())).toBeGreaterThanOrEqual(3)
  })

  it('mixes legislative activity with discussion in the recent window', () => {
    const recent = s.feedEvents.filter(e => e.daysAgo <= 14)
    // "Legislative activity" is any provider-sourced (passive) event, not
    // bill_updated specifically — the three recent ones are hearing notices, and
    // none of the 20 bills happens to have a real LegiScan action inside 14 days.
    expect(recent.some(e => PASSIVE_EVENT_TYPES.has(e.type as FeedEvent['type']))).toBe(true)
    expect(recent.some(e => e.type === 'comment_added')).toBe(true)
  })

  // The feed rolls a companion's events into its partner's card, so a card is a
  // companion group's day, not a single bill's.
  const cardOf = (e: { externalId: string; daysAgo: number }) =>
    `${LM_COMPANION_BILLS.find(c => c.externalId === e.externalId)?.companionOf ?? e.externalId}::${e.daysAgo}`
  const isActivity = (e: { type: string }) => PASSIVE_EVENT_TYPES.has(e.type as FeedEvent['type'])

  it('gives every live bill discussed in the last 14 days legislative activity in that window too', () => {
    // A thread with nothing happening to its bill reads as a chat room, not as a
    // team reacting to legislation. Dead bills are exempt: nothing new can happen
    // to them, and the seed never invents activity on one.
    const recent = s.feedEvents.filter(e => e.daysAgo <= 14)
    for (const b of LM_BILLS.filter(x => x.live)) {
      const group = new Set([b.externalId, ...LM_COMPANION_BILLS.filter(c => c.companionOf === b.externalId).map(c => c.externalId)])
      const onBill = recent.filter(e => group.has(e.externalId))
      if (!onBill.some(e => e.type === 'comment_added')) continue
      expect(onBill.some(isActivity), `${b.jurisdiction} ${b.billNumber} is discussed with no legislative activity`).toBe(true)
    }
  })

  it('shows at least six cards in the last 14 days that are legislative activity alone', () => {
    // Bills move without anyone commenting, and the feed should show that too,
    // between the discussion cards rather than only underneath them.
    const cards = new Map<string, Array<{ type: string }>>()
    for (const e of s.feedEvents.filter(x => x.daysAgo <= 14)) {
      cards.set(cardOf(e), [...(cards.get(cardOf(e)) ?? []), e])
    }
    const activityOnly = [...cards.entries()].filter(([, evs]) => evs.every(isActivity)).map(([k]) => k)
    expect(activityOnly.length, activityOnly.join(', ')).toBeGreaterThanOrEqual(6)
  })

  // A day's cards in feed order: grouped as the feed groups them, newest event first.
  const cardsOfDay = (day: number) => {
    const cards = new Map<string, Array<DemoSeedFeedEvent>>()
    for (const e of s.feedEvents.filter(x => x.daysAgo === day)) cards.set(cardOf(e), [...(cards.get(cardOf(e)) ?? []), e])
    const at = (e: DemoSeedFeedEvent) => e.daysAgo * 1440 - (e.minutesLater ?? 0)
    return [...cards.values()].sort((a, b) => Math.min(...a.map(at)) - Math.min(...b.map(at)))
  }
  // Rows a card draws: one per change in a bill update, one for anything else.
  const rowsOf = (evs: DemoSeedFeedEvent[]) => evs.reduce((n, e) =>
    n + (e.type === 'bill_updated' ? (e.metadata as { changes: unknown[] }).changes.length : 1), 0)
  const kindOf = (evs: DemoSeedFeedEvent[]) =>
    evs.every(isActivity) ? 'activity' : evs.some(isActivity) ? 'mixed' : 'social'

  it("opens today's feed on a few full cards that take turns: mixed, discussion, activity", () => {
    // Fewer cards with more in each reads like a team at work; a run of one-row
    // cards reads like a log. Each kind takes its turn so the first screen shows
    // all three.
    const today = cardsOfDay(0)
    expect(today.map(kindOf).slice(0, 4)).toEqual(['mixed', 'social', 'activity', 'mixed'])
    for (const c of today) expect(rowsOf(c), `${cardOf(c[0])} rows`).toBeGreaterThanOrEqual(2)
    expect(today.length).toBeLessThanOrEqual(5)
    // The opening card carries two of each.
    expect(rowsOf(today[0].filter(isActivity)), 'activity rows on the opening card').toBeGreaterThanOrEqual(2)
    expect(rowsOf(today[0].filter(e => !isActivity(e))), 'discussion rows on the opening card').toBeGreaterThanOrEqual(2)
  })

  // The lead bill (#942). The demo opens on a bill a visitor wants to read, not on the one
  // the team has left behind: MI HB4427 is demoted and quiet, MI HB5674 leads the first screen.
  describe("today's lead bill (#942)", () => {
    const HB4427 = 'legiscan:2029026'
    const HB5674 = 'legiscan:2129983'
    const priorityOf = (ext: string) => s.priorities.find(p => p.externalId === ext)?.priority

    it("makes today's second card MI HB5674's discussion card, with at least two rows", () => {
      const second = cardsOfDay(0)[1]
      expect(cardOf(second[0])).toBe(`${HB5674}::0`)
      expect(kindOf(second)).toBe('social')
      expect(rowsOf(second)).toBeGreaterThanOrEqual(2)
    })

    it('keeps MI HB4427 off the first screen of today (the top four cards)', () => {
      for (const c of cardsOfDay(0).slice(0, 4)) expect(cardOf(c[0]), 'a top-four card').not.toContain(HB4427)
    })

    it('keeps MI HB4427 off today altogether, so nothing of its own is among the cards', () => {
      expect(cardsOfDay(0).map(c => cardOf(c[0]))).not.toContain(`${HB4427}::0`)
    })

    it('demotes MI HB4427 to low priority and keeps it a tracked bill', () => {
      expect(priorityOf(HB4427)).toBe('low')
      expect(LM_BILLS.map(b => b.externalId)).toContain(HB4427)
    })

    it('gives MI HB4427 no feed event, custom-field change, position, or priority change in the last 7 days', () => {
      const recent = s.feedEvents.filter(e => e.externalId === HB4427 && e.daysAgo <= 7)
      expect(recent.map(e => e.id), 'feed events in the last 7 days').toEqual([])
      expect(s.customFieldValues.filter(v => v.externalId === HB4427 && v.daysAgo <= 7), 'custom-field changes').toEqual([])
      expect(s.positions.filter(p => p.externalId === HB4427 && p.daysAgo <= 7), 'positions').toEqual([])
      expect(s.teamFieldChanges.filter(c => c.externalId === HB4427 && c.daysAgo <= 7), 'team field changes').toEqual([])
      expect(s.comments.filter(c => c.externalId === HB4427 && c.daysAgo <= 7), 'comments').toEqual([])
    })

    it("gives MI HB4427's low priority a dated change that its own history explains", () => {
      const change = s.teamFieldChanges.filter(c => c.externalId === HB4427 && c.field === 'priority').at(-1)
      expect(change, 'a priority change').toBeDefined()
      expect([change!.old, change!.new]).toEqual(['high', 'low'])
    })

    it('makes MI HB5674 high priority, with a hearing scheduled in two days', () => {
      expect(priorityOf(HB5674)).toBe('high')
      const hearings = s.calendarEvents.filter(c => c.externalId === HB5674 && c.source === 'hearing')
      expect(hearings.map(h => h.offsetDays)).toEqual([2])
    })

    it('gives MI HB5674 an official position, as every high-priority bill has one', () => {
      expect(s.positions.find(o => o.externalId === HB5674)?.position).toBe('Support')
      for (const p of s.priorities.filter(x => x.priority === 'high')) {
        expect(s.positions.some(o => o.externalId === p.externalId), `${p.externalId} has a position`).toBe(true)
      }
    })

    it('gives MI HB5674 a working group and a fiscal impact, as the other high-priority bills have', () => {
      for (const fieldId of ['lm-cf-1', 'lm-cf-2']) {
        expect(s.customFieldValues.some(v => v.externalId === HB5674 && v.fieldId === fieldId), fieldId).toBe(true)
      }
    })

    it('has MI HB5674 voice a priority, position, and fiscal-impact change in its thread, ahead of the hearing', () => {
      const changes = s.teamFieldChanges.filter(c => c.externalId === HB5674)
      expect(new Set(changes.map(c => c.field))).toEqual(new Set(['priority', 'position', 'customField']))
      for (const c of changes) expect(c.daysAgo, `${c.id} lands before the hearing`).toBeGreaterThan(0)
    })
  })

  it('shows all three kinds of card yesterday too, and bill changes besides hearings at the top', () => {
    expect(new Set(cardsOfDay(1).map(kindOf))).toEqual(new Set(['mixed', 'social', 'activity']))
    const kinds = new Set(s.feedEvents.filter(x => x.daysAgo <= 1 && x.type === 'bill_updated').flatMap(e =>
      (e.metadata as { changes: Array<{ changeType: string }> }).changes.map(c => c.changeType)))
    expect(kinds.size, `change types at the top: ${[...kinds].join(', ')}`).toBeGreaterThanOrEqual(3)
  })

  it('puts legislative activity on at least half the cards of the last three days', () => {
    // The first screen is what a visitor judges the product by, and the busiest
    // threads sit there.
    const cards = new Map<string, boolean>()
    for (const e of s.feedEvents.filter(x => x.daysAgo <= 3)) {
      cards.set(cardOf(e), (cards.get(cardOf(e)) ?? false) || isActivity(e))
    }
    const withActivity = [...cards.values()].filter(Boolean).length
    expect(withActivity, `${withActivity} of ${cards.size} cards`).toBeGreaterThanOrEqual(cards.size / 2)
  })

  it('mentions teams, not just people', () => {
    expect(s.mentions.filter(m => m.sourceType === 'role').length).toBeGreaterThanOrEqual(8)
  })

  // Remapping the seeds onto the eight-emoji picker set collapsed five emoji to
  // three and left the discussion uniformly positive, with 🤔 carrying both
  // "watching this" and "this went badly". A demo tracking real legislation
  // should show a real range.
  it('reacts with more than agreement', () => {
    const used = new Set(s.reactions.map(r => r.emoji))
    expect(used.size, `only ${[...used].join(' ')} in use`).toBeGreaterThanOrEqual(5)
    expect(used.has('😭'), 'no reaction registers a bad outcome').toBe(true)
  })

  /**
   * The bills with no priority (#925). Their events sit in `noPriorityEvents`, apart
   * from the team's, and the feed gathers them into one row a day (#918). These
   * helpers model that row the way the feed resolves it, from the seed alone: which
   * bills a day's row stands for, and where it falls among the day's cards.
   */
  describe('the no-priority row', () => {
    const WINDOW = 14 // days 0 to 13, the recent window the density checks above use
    const seeded = s.noPriorityEvents ?? []
    const seededBills = [...new Set(seeded.map(e => e.externalId))]
    const LEGISLATIVE = new Set<string>(LEGISLATIVE_EVENT_TYPES)
    // A companion group is one policy: it shares its tracked partner's priority and card.
    const groupOf = (ext: string) => LM_COMPANION_BILLS.find(c => c.externalId === ext)?.companionOf ?? ext
    const hasPriority = (ext: string) => s.priorities.some(p => p.externalId === groupOf(ext))
    const atOf = (e: DemoSeedFeedEvent) => e.daysAgo * 1440 - (e.minutesLater ?? 0)
    const changesOf = (e: DemoSeedFeedEvent) =>
      (e.metadata as { changes: Array<{ changeType: string; newValue: string | null }> }).changes

    /** The bills a day's row stands for: a legislative event that day on a bill whose
     *  companion group has no priority and that nobody engaged with that day (the
     *  feed's rule, api/src/lib/noPriorityRow.ts), one entry per group. */
    const qualifyingOn = (day: number) => {
      const ofDay = [...s.feedEvents, ...seeded].filter(e => e.daysAgo === day)
      const engaged = new Set(ofDay.filter(e => !isActivity(e)).map(e => groupOf(e.externalId)))
      return [...new Set(ofDay.filter(e => LEGISLATIVE.has(e.type)).map(e => groupOf(e.externalId)))]
        .filter(g => !hasPriority(g) && !engaged.has(g))
    }

    /** A day's cards in feed order, the row among them. Two or more bills are one row,
     *  which the feed puts last in its day. A lone bill is its own full card (#921),
     *  ordered by the time of its events like any card. */
    const feedOfDay = (day: number) => {
      const cards: Array<{ kind: string; at: number; bills: string[] }> = cardsOfDay(day).map(evs => ({
        kind: kindOf(evs), at: Math.min(...evs.map(atOf)), bills: [cardOf(evs[0]).split('::')[0]],
      }))
      const bills = qualifyingOn(day)
      if (bills.length === 0) return cards
      const lone = bills.length === 1
      const at = lone ? Math.min(...seeded.filter(e => e.daysAgo === day).map(atOf)) : Infinity
      return [...cards, { kind: lone ? 'lone' : 'row', at, bills }].sort((a, b) => a.at - b.at)
    }
    const windowDays = Array.from({ length: WINDOW }, (_, i) => i)
    const teamCards = windowDays.reduce((n, d) => n + cardsOfDay(d).length, 0)
    const rowDays = windowDays.filter(d => qualifyingOn(d).length > 0)

    it('seeds bill_updated events on about a dozen bills, each carrying an action', () => {
      expect(seededBills.length, 'about a dozen bills').toBeGreaterThanOrEqual(10)
      expect(seededBills.length, 'about a dozen bills').toBeLessThanOrEqual(14)
      for (const e of seeded) {
        expect(e.type).toBe('bill_updated')
        expect(e.userId).toBe('system')
        expect(changesOf(e).length, `${e.id} changes`).toBeGreaterThan(0)
        for (const c of changesOf(e)) {
          expect(c.changeType, `${e.id} change type`).toBe('action_added')
          expect(c.newValue, `${e.id} action`).toEqual(expect.any(String))
          expect(c.newValue!.trim().length, `${e.id} action`).toBeGreaterThan(0)
        }
      }
    })

    it("takes each action from the bill's own history and re-dates it into the recent window", () => {
      expect(LM_NO_PRIORITY_ACTIONS.length).toBeGreaterThan(0)
      // The events say exactly what the table of real actions says, bill by bill and day by day.
      const fromEvents = seeded.flatMap(e => changesOf(e).map(c => `${e.externalId}|${e.daysAgo}|${c.newValue}`)).sort()
      expect(fromEvents).toEqual(LM_NO_PRIORITY_ACTIONS.map(a => `${a.externalId}|${a.daysAgo}|${a.action}`).sort())
      const windowStart = Date.now() - WINDOW * 86400_000
      for (const a of LM_NO_PRIORITY_ACTIONS) {
        expect(a.actionDate, `${a.billNumber} action date`).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        // A real action from before the window, now shown inside it.
        expect(Date.parse(a.actionDate), `${a.billNumber} "${a.action}" is already recent`).toBeLessThan(windowStart)
        expect(a.daysAgo, `${a.billNumber} "${a.action}" lands outside the window`).toBeGreaterThanOrEqual(0)
        expect(a.daysAgo, `${a.billNumber} "${a.action}" lands outside the window`).toBeLessThan(WINDOW)
      }
      // The bill's actions keep their order: the older one is shown on the earlier day
      // (two actions of one real date carry no order to keep).
      for (const a of LM_NO_PRIORITY_ACTIONS) {
        for (const b of LM_NO_PRIORITY_ACTIONS.filter(x => x.externalId === a.externalId && x.actionDate > a.actionDate)) {
          expect(a.daysAgo, `${a.billNumber}: "${a.action}" (${a.actionDate}) is shown after "${b.action}" (${b.actionDate})`)
            .toBeGreaterThanOrEqual(b.daysAgo)
        }
      }
    })

    it('repeats no action, and none the bill history already reports', () => {
      // Same containment test as the recent-activity check above, over these events.
      const norm = (v: string | null) => (v ?? '').toLowerCase().replace(/\s+/g, ' ').replace(/[.\s]+$/, '')
      const actionsOf = (evs: DemoSeedFeedEvent[]) => evs.flatMap(e =>
        changesOf(e).filter(c => c.changeType === 'action_added').map(c => ({ id: e.id, bill: e.externalId, action: norm(c.newValue) })))
      const mine = actionsOf(seeded)
      expect(mine.length).toBeGreaterThan(0)
      const others = [...actionsOf(LM_BILL_UPDATED_EVENTS), ...actionsOf(LM_RECENT_ACTIVITY_EVENTS)]
      const contains = (a: string, b: string) => a !== '' && b !== '' && (a.includes(b) || b.includes(a))
      for (const [i, r] of mine.entries()) {
        const copy = others.find(h => h.bill === r.bill && contains(h.action, r.action))
        expect(copy, `${r.id} "${r.action}" repeats ${copy?.id}`).toBeUndefined()
        const twice = mine.find((h, j) => j !== i && h.bill === r.bill && contains(h.action, r.action))
        expect(twice, `${r.id} "${r.action}" repeats ${twice?.id}`).toBeUndefined()
      }
    })

    it('has no priority or team activity on any bill it seeds, so every one lands in the row and none is a card of its own', () => {
      expect(seededBills.length).toBeGreaterThan(0)
      const tracked = new Set([...s.priorities.map(p => p.externalId), ...LM_COMPANION_BILLS.map(c => c.externalId)])
      const teamIds = new Set(s.feedEvents.map(e => e.id))
      for (const e of seeded) expect(teamIds.has(e.id), `${e.id} reuses a team event's id`).toBe(false)
      for (const ext of seededBills) {
        expect(tracked.has(ext), `${ext} is one of the team's bills`).toBe(false)
        expect(s.feedEvents.filter(e => e.externalId === ext).map(e => e.id), `${ext} has earlier feed events`).toEqual([])
        for (const [what, rows] of Object.entries({
          comments: s.comments, votes: s.votes, notes: s.notes, positions: s.positions,
          fieldValues: s.customFieldValues, fieldChanges: s.teamFieldChanges, calendar: s.calendarEvents,
        })) {
          expect((rows as Array<{ externalId: string | null }>).filter(r => r.externalId === ext).length, `${ext} has ${what}`).toBe(0)
        }
      }
      // Whatever day one of these events is on, the day's row stands for the bill, and the
      // day's cards (the team's) carry no event of it.
      for (const day of new Set(seeded.map(e => e.daysAgo))) {
        const bills = new Set(seeded.filter(e => e.daysAgo === day).map(e => e.externalId))
        expect(new Set(qualifyingOn(day)), `day ${day}`).toEqual(bills)
        for (const c of cardsOfDay(day)) {
          for (const e of c) expect(bills.has(e.externalId), `${e.id} is on a card of its own`).toBe(false)
        }
      }
    })

    it('shows a row of two or more bills on most days of the window, and exactly one bill on at least one', () => {
      const counts = windowDays.map(d => qualifyingOn(d).length)
      expect(counts.filter(n => n >= 2).length, `bills a day: ${counts.join(' ')}`).toBeGreaterThan(WINDOW / 2)
      expect(counts.filter(n => n === 1).length, `bills a day: ${counts.join(' ')}`).toBeGreaterThanOrEqual(1)
      // Outside the window the seed adds nothing: the feed's older days stay the team's.
      expect(seeded.every(e => e.daysAgo < WINDOW)).toBe(true)
    })

    it("never opens a day on the row, and gives it no more than one row per three cards of the team's", () => {
      expect(rowDays.length).toBeGreaterThan(0)
      for (const d of rowDays) {
        const feed = feedOfDay(d)
        expect(cardsOfDay(d).length, `day ${d} has no team card to precede the row`).toBeGreaterThanOrEqual(1)
        expect(feed[0].kind, `day ${d} opens on the row: ${feed.map(c => c.kind).join(', ')}`).toMatch(/^(mixed|social|activity)$/)
        // A row of two or more is the day's last card.
        if (qualifyingOn(d).length >= 2) expect(feed[feed.length - 1].kind, `day ${d}`).toBe('row')
        // A lone bill is ordered by time, so it must be strictly older than the day's top card:
        // a tie would leave the order to the feed's tiebreak.
        const lone = feed.find(c => c.kind === 'lone')
        if (lone) expect(lone.at, `day ${d}: the lone bill is not older than the top card`).toBeGreaterThan(feed[0].at)
      }
      expect(rowDays.length, `${rowDays.length} rows among ${teamCards} cards`).toBeLessThanOrEqual(teamCards / 3)
      // And enough of them to be seen: about one row for every three to five cards.
      expect(rowDays.length, `${rowDays.length} rows among ${teamCards} cards`).toBeGreaterThanOrEqual(teamCards / 6)
    })

    it("sits below today's pinned cards, and the first screen's four still take their turns", () => {
      const today = feedOfDay(0)
      expect(today.map(c => c.kind)).toEqual(['mixed', 'social', 'activity', 'mixed', 'row'])
      expect(today.length).toBeLessThanOrEqual(5)
      // The row never pushes a pinned card out of the top four.
      expect(cardsOfDay(0).map(kindOf).slice(0, 4)).toEqual(['mixed', 'social', 'activity', 'mixed'])
      for (const c of cardsOfDay(0)) expect(rowsOf(c), `${cardOf(c[0])} rows`).toBeGreaterThanOrEqual(2)
    })
  })
})

// The one thing a pure data test cannot settle: whether D1 accepts the row. The
// feed_events type CHECK constraint is rebuilt by migration (0043 added the hearing
// types, 0053 last touched it), so `hearing_added` has to survive a real reset
// against a real migrated schema, not just typecheck.
describe('lake-michigan hearing notices through a real demo reset', () => {
  const s = DEMO_SEEDS['lake-michigan']

  beforeEach(async () => {
    await clearDb()
  })

  it('writes every hearing_added row, with the calendar details intact', async () => {
    const expected = s.feedEvents.filter(e => e.type === 'hearing_added')
    expect(expected.length).toBeGreaterThan(0)
    // The insert is guarded on the bill existing, so the bills have to be there.
    for (const e of expected) {
      await seedBill({ externalId: e.externalId, billNumber: e.externalId, title: e.externalId })
    }

    await runDemoReset(env.DB, s)

    const rows = await env.DB.prepare(
      `SELECT id, user_id, metadata FROM feed_events WHERE type = 'hearing_added' ORDER BY id`
    ).all<{ id: string; user_id: string; metadata: string }>()
    expect(rows.results.map(r => r.id)).toEqual(expected.map(e => e.id).sort())
    for (const r of rows.results) {
      expect(r.user_id).toBe('system')
      const m = JSON.parse(r.metadata) as Record<string, unknown>
      expect(Object.keys(m).sort()).toEqual(['description', 'location', 'time'])
      expect(String(m.description)).toMatch(/hearing/i)
    }
  })
})
