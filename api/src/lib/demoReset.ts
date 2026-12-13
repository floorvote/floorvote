import type { DemoSeed } from './demoSeeds'
import { FIELD_CHANGED, type FieldChangedMetadata } from '../../../shared/teamFields'
import { legacyHandle, normalizeHandle } from '../../../shared/billHandle'
import { NO_PRIORITY_UPDATES } from '../../../shared/feedUtils'
import { seedAnchorMs, seedNowMs } from './demoClock'
import { toDbTs } from './dbTime'

/** N days ago in the SQLite space format that stored timestamps require.
 *  Counts BACKWARD: positive n is the past, and n = 0 is now. This is the seed's
 *  default convention (every `…DaysAgo` / `daysAgo` field). Note the opposite
 *  sign to dateFromNow below. */
const daysAgoDb = (n: number, minutesLater = 0, nowMs: number = Date.now()) =>
  new Date(nowMs - n * 86400_000 + minutesLater * 60_000).toISOString().slice(0, 19).replace('T', ' ')

/**
 * A date-only (YYYY-MM-DD) offset from today, for calendar rows, snapped off the
 * weekend.
 *
 * Counts FORWARD: positive offsetDays is the future, negative is the past. The
 * seed's `offsetDays` is the sole field that inverts the "N days ago" convention,
 * because most calendar events are upcoming. Note the opposite sign to
 * daysAgoDb above.
 *
 * Why the snap: `offsetDays` is relative to the reset, so a fixed offset lands on
 * a different weekday on every reset — which put committee hearings on Saturdays
 * and Sundays roughly two days in seven. Legislatures don't sit at the weekend, and
 * a demo advertising a Sunday hearing is the sort of detail a prospect notices.
 *
 * The snap preserves the offset's sense: a future event moves forward to Monday,
 * a past event back to Friday. So a past event can never become upcoming, which
 * would otherwise reorder the feed and calendar.
 *
 * Consequence for tests: the day-delta between the reset date and a calendar date
 * is now weekday-dependent, so it is NOT stable across run dates. The golden
 * snapshot therefore cannot bucket `calendar_events.date` as a relative offset —
 * see the note in demoReset.snapshot.test.ts, which pins these dates by
 * recomputing them instead.
 */
export const dateFromNow = (offsetDays: number, nowMs: number = Date.now()) => {
  const d = new Date(nowMs + offsetDays * 86400_000)
  const step = offsetDays < 0 ? -1 : 1
  // 0 = Sunday, 6 = Saturday
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + step)
  return d.toISOString().slice(0, 10)
}

const placeholdersFor = (ids: readonly unknown[]) => ids.map(() => '?').join(',')

/**
 * A seed names its bills by handle, and the instance may store a bill under
 * either spelling (#305: migration 0119 makes them `bill:<n>`, while the seed
 * says `legiscan:<n>`). So every lookup of a seed's bill matches both, binding
 * `...spellings(externalId)`, and takes the stored (neutral) spelling first
 * should both be held.
 */
const BILL_BY_HANDLE = '(SELECT id FROM bills WHERE external_id IN (?, ?) ORDER BY external_id LIMIT 1)'
const spellings = (externalId: string): [string, string] => [legacyHandle(externalId), normalizeHandle(externalId)]

/**
 * Restore a demo tenant to the canonical state described by `seed`.
 *
 * This function is the machinery only — truncate ordering, FK handling, and the
 * insert idioms. Every row it writes comes from the seed, so standing up a second
 * demo tenant is a data change (a new entry in demoSeeds/) rather than a fork of
 * this file.
 */
export async function runDemoReset(db: D1Database, seed: DemoSeed): Promise<void> {
  // A seed that declares a date (the Demo date) counts its day offsets from the start of that
  // date, so every seeded timestamp is the same on every reset. Without one, from the real clock
  // at each call, as before. Session and link expiry, and the reset's own bookkeeping, stay on
  // the real clock either way.
  const anchorMs = seedAnchorMs(seed)
  const daysAgo = (n: number, minutesLater = 0) => daysAgoDb(n, minutesLater, anchorMs ?? Date.now())
  // Calendar rows are date-only: noon UTC on the seed date lands on that day in any zone.
  const calendarBaseMs = seed.date ? Date.parse(`${seed.date}T12:00:00Z`) : undefined
  // D1 throws "No SQL statements detected" on an empty batch, and a seed may
  // legitimately carry none of a given row type (no mentions, no custom fields).
  const batch = async (stmts: D1PreparedStatement[]) => {
    if (stmts.length > 0) await db.batch(stmts)
  }

  // Step 1: Truncate engagement tables (order respects FK constraints)
  await db.batch([
    db.prepare('DELETE FROM comment_reactions'),
    db.prepare('DELETE FROM notifications'),  // before comments, so the reset never leans on the FK cascade
    db.prepare('DELETE FROM comments'),
    db.prepare('DELETE FROM member_votes'),
    db.prepare('DELETE FROM official_positions'),
    db.prepare('DELETE FROM notes'),
    db.prepare('DELETE FROM bill_mutes'),
    db.prepare('DELETE FROM feed_events'),
    // Activity lines. A visitor's priority, position, or custom field change writes a
    // field_changed row that the reset's put-it-back never undoes, so it would outlive the
    // reset as a line about a change the page no longer shows. A `grouped` or `split` row
    // goes too: it is dated when the group formed, while the seeded comments are re-dated on
    // every reset, so its line would drift out of step with them and then vanish. Only the
    // bill page displays it (billsApi/detail.ts); no logic reads it, and the groups
    // themselves live in bills.group_key, which a reset leaves alone.
    db.prepare(`DELETE FROM team_events WHERE type IN ('field_changed', 'grouped', 'split')`),
    db.prepare('DELETE FROM bill_custom_field_values'),
    // calendar_event_bills.event_id REFERENCES calendar_events(id) with NO
    // cascade (migration 0045), so the join rows must be cleared BEFORE the
    // events they point at — otherwise DELETE FROM calendar_events fails the FK
    // and rolls back the whole reset (the bug that froze demo data 2026-06-04).
    db.prepare('DELETE FROM calendar_event_bills'),
    db.prepare('DELETE FROM calendar_events'),
  ])

  // Step 2: Reset static data — users, roles, user_roles, custom fields
  // Runs with FK checks disabled so INSERT OR REPLACE on parent tables is safe
  await db.prepare('PRAGMA foreign_keys = OFF').run()

  // Canonical seed users
  await batch(seed.users.map((u) =>
    db.prepare(`INSERT OR REPLACE INTO users (id, email, name, role, title, created_at, can_vote) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(u.id, u.email, u.name, u.role, u.title, daysAgo(u.createdDaysAgo), u.canVote ? 1 : 0),
  ))

  // Canonical roles
  await batch(seed.roles.map((r) =>
    db.prepare(`INSERT OR REPLACE INTO roles (id, name) VALUES (?, ?)`).bind(r.id, r.name),
  ))

  // Delete any non-seed roles added during demo. The keep-list is derived from the
  // seed, not hardcoded, so a second seed does not delete its own rows.
  const seedRoleIds = seed.roles.map((r) => r.id)
  await db.prepare(`DELETE FROM roles WHERE id NOT IN (${placeholdersFor(seedRoleIds)})`).bind(...seedRoleIds).run()

  // Reset user_roles to canonical assignments (wipe and re-insert)
  await db.prepare('DELETE FROM user_roles').run()
  await batch(seed.userRoles.map((ur) =>
    db.prepare(`INSERT INTO user_roles (user_id, role_id) VALUES (?, ?)`).bind(ur.userId, ur.roleId),
  ))

  // Canonical custom field definitions
  await batch(seed.customFields.map((f) =>
    db.prepare(`INSERT OR REPLACE INTO custom_field_definitions (id, name, slug, type, options, display_order, pinned) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(f.id, f.name, f.slug, f.type, f.options === null ? null : JSON.stringify(f.options), f.displayOrder, f.pinned ? 1 : 0),
  ))
  // Remove any custom fields added during demo (keep-list from the seed).
  const seedFieldIds = seed.customFields.map((f) => f.id)
  await db.prepare(`DELETE FROM custom_field_definitions WHERE id NOT IN (${placeholdersFor(seedFieldIds)})`).bind(...seedFieldIds).run()

  // Canonical association config.
  await batch([
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('association_name', ?)`).bind(JSON.stringify(demoAssociationName(seed))),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('ai_context', ?)`).bind(seed.aiContext),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('relevance_question', ?)`).bind(seed.relevanceQuestion),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('tag_taxonomy', ?)`).bind(JSON.stringify(seed.tagTaxonomy)),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('keywords', ?)`).bind(JSON.stringify(seed.keywords)),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('position_vocabulary', ?)`).bind(JSON.stringify(seed.positionVocabulary)),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('org_noun', ?)`).bind(JSON.stringify(seed.orgNoun)),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('demo_banner', ?)`).bind(JSON.stringify(seed.bannerText)),
    // A fresh opaque epoch on every reset, surfaced through GET /config. The
    // browser namespaces its local mention read state on this, so the reset
    // that re-lights the seeded mentions server-side also clears the local
    // record of having read them — otherwise a laptop that demoed once shows
    // those mentions read forever, which is the opposite of what a reset means.
    // Only ever compared for equality, never parsed or SQL-sorted.
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('demo_reset_at', ?)`)
      .bind(new Date().toISOString()), // ts-write-ok: opaque cache-busting epoch, never SQL-sorted
    // Optional widgets start OFF so visitors can experience enabling them from
    // the sidebar's "Customize widgets" panel (toggling modules is allowed in
    // demo mode; all other config stays locked). Reset returns them to the
    // seeded state.
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('modules', ?)`).bind(JSON.stringify(seed.modules)),
    db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('sessions', ?)`).bind(JSON.stringify({
      data: seed.sessions.data,
      cachedAt: new Date().toISOString(), // ts-write-ok: cache metadata inside a JSON config blob, never SQL-sorted
    })),
    // Only multi-state seeds carry a coverage list; a STATE-scoped tenant leaves
    // the key absent rather than writing an empty array.
    ...(seed.stateCoverage
      ? [db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('state_coverage', ?)`).bind(JSON.stringify(seed.stateCoverage))]
      : []),
    // A demo never reaches central, so syncBodyEvents (the only other writer of
    // this key) never runs on it. The seed names its providers instead, which is
    // what lets the bill list hide the Stage filter on a LegiScan-only demo (#676).
    // Same { data, cachedAt } shape syncBodyEvents writes; readStateAttribution
    // reads only `data`.
    ...(seed.attribution
      ? [db.prepare(`INSERT OR REPLACE INTO association_config (key, value) VALUES ('data_attribution', ?)`).bind(JSON.stringify({
          data: seed.attribution,
          cachedAt: new Date().toISOString(), // ts-write-ok: cache metadata inside a JSON config blob, never SQL-sorted
        }))]
      : []),
  ])

  await db.prepare('PRAGMA foreign_keys = ON').run()

  // Step 3: Delete non-seed users and their sessions (keep-list from the seed)
  const seedUserIds = seed.users.map((u) => u.id)
  const placeholders = placeholdersFor(seedUserIds)
  await batch([
    db.prepare(`DELETE FROM user_sessions WHERE user_id NOT IN (${placeholders})`).bind(...seedUserIds),
    db.prepare(`DELETE FROM users WHERE id NOT IN (${placeholders})`).bind(...seedUserIds),
  ])

  // Step 3b: Seed an active login session for every demo persona.
  // The sidebar member count and the @everyone/@role mention lists only count
  // users that have a session row (the "exclude invite-pending users" rule in
  // stats.ts / users.ts), and the admin dashboard's active_members_7d/_30d are
  // derived from user_sessions.last_active. Demo personas never sign in via magic
  // link, so without these rows the app reports "1 member" despite the full
  // seeded roster. The seed's staggered lastActiveDaysAgo values give a
  // realistic active curve.
  const sessionExpires = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 19).replace('T', ' ')
  await batch(seed.users.map((u) =>
    db.prepare(`INSERT OR REPLACE INTO user_sessions (id, user_id, token_hash, expires_at, last_active) VALUES (?, ?, ?, ?, ?)`)
      .bind(`demo-sess-${u.id}`, u.id, `demo-token-${u.id}`, sessionExpires, daysAgo(u.lastActiveDaysAgo)),
  ))

  // Step 3c: Seed a *used* magic link per persona so they count as accepted
  // members. The sidebar member count (stats.ts) counts users who accepted their
  // invite — `magic_links.used_at IS NOT NULL` — not users with a live session
  // row. Demo personas never run the magic-link flow, so without these rows the
  // sidebar reports "0 members" even though the Members page lists the full
  // roster. used_at is set to each persona's last_active for a realistic curve.
  await batch(seed.users.map((u) =>
    db.prepare(`INSERT OR REPLACE INTO magic_links (id, user_id, token_hash, expires_at, used_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(`demo-ml-${u.id}`, u.id, `demo-mltoken-${u.id}`, sessionExpires, daysAgo(u.lastActiveDaysAgo)),
  ))

  // Step 4: Re-seed engagement data. Every bill-linked insert uses the
  // INSERT ... SELECT ... WHERE BILL_BY_HANDLE IS NOT NULL
  // idiom so a seed row whose bill has not been ingested yet no-ops instead of
  // failing the batch.

  // Bill priorities. Also clear the triage latch: PATCH /bills/:id/triage-dismiss
  // is an allowed demo write, and it is the only allowed write that is otherwise
  // irreversible — bills.triaged_at is what takes a bill OUT of the "New matches"
  // worklist (newMatchWhere in lib/newMatch.ts is `triaged_at IS NULL`), and
  // demoResetAndSeed only re-seeds bills when the table is empty. Without this,
  // one visitor dismissing each new match removes the triage experience from the
  // demo permanently. NULL is the right baseline: no seed writes triagedAt, so a
  // freshly ingested demo tenant has it NULL on every row.
  // …and clear the new-match flag itself. newMatchWhere requires match_type
  // 'keyword' AND new_match_at IS NOT NULL AND triaged_at IS NULL, so resetting
  // only triaged_at put every keyword match back into "New matches" on every
  // reset. A visitor then meets a worklist of bills presented as newly arrived
  // on a demo whose content is months old, with a dismiss button that undoes
  // itself six hours later — the triage feature reads as broken rather than as
  // a feature. NULL is the honest steady state: after a reset nothing has newly
  // matched. The processor only sets new_match_at alongside a fresh AI result
  // (isFirstKeywordMatch in queue/processor.ts), and AI dedups on an unchanged
  // text hash, so cleared rows stay cleared.
  const priorityExtIds = seed.priorities.flatMap((p) => spellings(p.externalId))
  // Each statement names only the rows it changes. Without a WHERE, SQLite rewrites every row
  // and its index entries even when nothing differs, and on a demo holding a whole session's
  // bills (31,624) that was three table rewrites a reset: D1 refused one mid-reset as overloaded
  // (2026-12-09), after the truncate and before the comments and feed went back.
  await batch([
    db.prepare(`UPDATE bills SET triaged_at = NULL, triaged_by = NULL, new_match_at = NULL
                WHERE triaged_at IS NOT NULL OR triaged_by IS NOT NULL OR new_match_at IS NOT NULL`),
    // A dated demo replays one day, so stamps do not grow from reset to reset: a priority stamp a
    // visitor left late in the day would beat a priority set earlier the next day on a companion
    // bill (the group reads the member with the latest priority_set_at), and the change would look
    // unsaved. No stamp is the oldest. An undated seed's real clock keeps later writes later, and
    // its statement stays as it was.
    ...(anchorMs === null ? [] : [db.prepare(`UPDATE bills SET priority_set_at = NULL WHERE priority_set_at IS NOT NULL`)]),
    ...seed.priorities.map((p) =>
      db.prepare(`UPDATE bills SET priority = ? WHERE external_id IN (?, ?) AND priority IS NOT ?`).bind(p.priority, ...spellings(p.externalId), p.priority),
    ),
    // Two binds per seeded priority, under D1's 100-bind limit (demoReset.neutralHandles.test.ts checks every seed).
    db.prepare(`UPDATE bills SET priority = NULL WHERE priority IS NOT NULL AND external_id NOT IN (${placeholdersFor(priorityExtIds)})`).bind(...priorityExtIds),
  ])

  // Official positions. The position card ("Set by … · 2m ago") reads updated_at,
  // not created_at, so both come from the seed: left to its default, updated_at is
  // the moment of the reset and every seeded position reads as just set (#884).
  await batch(seed.positions.map((p) => {
    const setAt = daysAgo(p.daysAgo, p.minutesLater)
    return db.prepare(
      `INSERT OR IGNORE INTO official_positions (id, bill_id, position, set_by, created_at, updated_at)
       SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(p.id, ...spellings(p.externalId), p.position, p.setBy, setAt, setAt, ...spellings(p.externalId))
  }))

  // Member votes spread across several bills
  await batch(seed.votes.map((v) => {
    const ts = daysAgo(v.daysAgo)
    return db.prepare(
      `INSERT OR IGNORE INTO member_votes (id, bill_id, user_id, position, created_at, updated_at)
       SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(v.id, ...spellings(v.externalId), v.userId, v.position, ts, ts, ...spellings(v.externalId))
  }))

  // Comments — some include @mentions (span[data-type=mention] format)
  await batch(seed.comments.map((c) =>
    db.prepare(
      `INSERT OR IGNORE INTO comments (id, bill_id, user_id, content, created_at)
       SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(c.id, ...spellings(c.externalId), c.userId, c.content, daysAgo(c.daysAgo, c.minutesLater), ...spellings(c.externalId)),
  ))

  // Mention notifications — one row per (comment, notified user), unread, from
  // the comment's author. Guarded on the comment existing, which itself is
  // guarded on the bill existing. The seed's literal ids are kept verbatim,
  // which is what the browser's demo read state (web/src/lib/demoReadState.ts)
  // keys on.
  await batch(seed.mentions.map((m) =>
    db.prepare(
      `INSERT OR IGNORE INTO notifications (id, recipient_id, kind, bill_id, comment_id, actor_id, data, created_at)
       SELECT ?, ?, 'mention', bill_id, id, user_id, json_object('sourceType', ?, 'sourceId', ?), ?
       FROM comments WHERE id = ? LIMIT 1`
    ).bind(m.id, m.userId, m.sourceType, m.sourceId, daysAgo(m.daysAgo), m.commentId),
  ))

  // Reactions hang off comments, so they only land for comments that landed —
  // which in turn only land for bills that exist in this tenant. deleted_at is
  // left NULL; the unique index on (comment_id, user_id, emoji) makes the
  // OR IGNORE meaningful on a repeat reset.
  await batch(seed.reactions.map((r) =>
    db.prepare(
      `INSERT OR IGNORE INTO comment_reactions (id, comment_id, user_id, emoji, created_at)
       SELECT ?, id, ?, ?, ?
       FROM comments WHERE id = ? LIMIT 1`
    ).bind(r.id, r.userId, r.emoji, daysAgo(r.daysAgo), r.commentId),
  ))

  // Feed events
  const feedEventInsert = (e: DemoSeed['feedEvents'][number], at: string) =>
    db.prepare(
      `INSERT OR IGNORE INTO feed_events (id, type, bill_id, user_id, metadata, created_at)
       SELECT ?, ?, ${BILL_BY_HANDLE}, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(e.id, e.type, ...spellings(e.externalId), e.userId, JSON.stringify(e.metadata), at, ...spellings(e.externalId))
  await batch(seed.feedEvents.map((e) => feedEventInsert(e, daysAgo(e.daysAgo, e.minutesLater))))

  // Legislative activity on bills with no priority (#925), and the row it makes. The
  // queue processor writes the day's no-priority updates row with the first
  // legislative event that lands on an analyzed bill, one row per UTC day at that
  // event's time (noteLegislativeEvent in lib/noPriorityRow.ts), and the feed lists
  // the day's bills from the events at read time. So the reset does the same with
  // the days these events were stored on: a row at the day's first event, for a day
  // with an event on a bill the tenant holds and has analyzed, or on a member of a
  // companion group with one (#945). The days come from
  // the stored timestamps, not the seed's day offsets, so a reset just after
  // midnight UTC keeps one row per day the events really landed on.
  const noPriority = (seed.noPriorityEvents ?? []).map((e) => ({ e, at: daysAgo(e.daysAgo, e.minutesLater) }))
  await batch(noPriority.map(({ e, at }) => feedEventInsert(e, at)))
  const noPriorityDays = new Map<string, { at: string; externalIds: Set<string> }>()
  for (const { e, at } of noPriority) {
    const day = noPriorityDays.get(at.slice(0, 10)) ?? { at, externalIds: new Set<string>() }
    if (at < day.at) day.at = at
    day.externalIds.add(e.externalId)
    noPriorityDays.set(at.slice(0, 10), day)
  }
  await batch([...noPriorityDays].map(([date, { at, externalIds }]) => {
    const handles = [...externalIds].flatMap(spellings)
    return db.prepare(
      `INSERT OR IGNORE INTO feed_events (id, type, bill_id, user_id, metadata, suppressed, created_at)
       SELECT ?, ?, NULL, 'system', '{}', 0, ?
       WHERE EXISTS (
         SELECT 1 FROM bills b WHERE b.external_id IN (${placeholdersFor(handles)}) AND (b.match_type IS NOT NULL
           OR (b.group_key IS NOT NULL AND EXISTS (SELECT 1 FROM bills g WHERE g.group_key = b.group_key AND g.match_type IS NOT NULL)))
       )`
    ).bind(`demo-fe-npu-${date}`, NO_PRIORITY_UPDATES, at, ...handles)
  }))

  // Mark demo-user as having seen the feed as of now. All seeded feed events carry
  // past timestamps, so a "now" baseline keeps the Feed nav dot dark for fresh
  // demo visitors — without this, the re-created demo-user row has a null
  // last_seen_feed, which lights the dot after every reset.
  // On a dated demo "now" is the demo's now, so a visitor's later events read as new to it. The
  // demo's now is never earlier than the newest row the seed stamps on its date (seedNowMs), so a
  // team comment seeded at 9:20 is not new to a visitor at 7:00.
  await (anchorMs === null
    ? db.prepare(`UPDATE users SET last_seen_feed = datetime('now') WHERE id = 'demo-user'`)
    : db.prepare(`UPDATE users SET last_seen_feed = ? WHERE id = 'demo-user'`).bind(toDbTs(new Date(seedNowMs(seed))))
  ).run()

  // Custom field values — spread across bills so filtering produces results
  await batch(seed.customFieldValues.map((v) =>
    db.prepare(
      `INSERT OR IGNORE INTO bill_custom_field_values (bill_id, field_id, value, set_by, updated_at)
       SELECT ${BILL_BY_HANDLE}, ?, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(...spellings(v.externalId), v.fieldId, v.value, v.setBy, daysAgo(v.daysAgo), ...spellings(v.externalId)),
  ))

  // Activity lines: the seed's team field changes, in the metadata shape recordFieldChanges
  // (lib/teamFields.ts) writes, so the bill page reads them as it reads a real one. The label
  // is "priority", "position", or the custom field's name, as the app sets it.
  const fieldLabel = (c: DemoSeed['teamFieldChanges'][number]) =>
    c.field === 'customField' ? seed.customFields.find(f => f.id === c.fieldId)?.name ?? c.fieldId! : c.field
  await batch(seed.teamFieldChanges.map((c) => {
    const metadata: FieldChangedMetadata = {
      field: c.field,
      ...(c.fieldId !== undefined ? { fieldId: c.fieldId } : {}),
      label: fieldLabel(c),
      old: c.old,
      new: c.new,
    }
    return db.prepare(
      `INSERT OR IGNORE INTO team_events (id, bill_id, type, actor_user_id, metadata, created_at)
       SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?, ?
       WHERE ${BILL_BY_HANDLE} IS NOT NULL`
    ).bind(c.id, ...spellings(c.externalId), FIELD_CHANGED, c.userId, JSON.stringify(metadata), daysAgo(c.daysAgo, c.minutesLater), ...spellings(c.externalId))
  }))

  // Personal notes for demo-user
  await batch(seed.notes.map((n) => {
    const at = daysAgo(n.daysAgo)
    // updated_at is left to its default on an undated seed, as it always has been. A dated one
    // sets it, or every note would read as updated on the real day of the reset.
    return anchorMs === null
      ? db.prepare(
          `INSERT OR IGNORE INTO notes (id, bill_id, user_id, content, created_at)
           SELECT ?, ${BILL_BY_HANDLE}, 'demo-user', ?, ?
           WHERE ${BILL_BY_HANDLE} IS NOT NULL`
        ).bind(n.id, ...spellings(n.externalId), n.content, at, ...spellings(n.externalId))
      : db.prepare(
          `INSERT OR IGNORE INTO notes (id, bill_id, user_id, content, created_at, updated_at)
           SELECT ?, ${BILL_BY_HANDLE}, 'demo-user', ?, ?, ?
           WHERE ${BILL_BY_HANDLE} IS NOT NULL`
        ).bind(n.id, ...spellings(n.externalId), n.content, at, at, ...spellings(n.externalId))
  }))

  // Saved views: wipe and re-insert, so a view a visitor deleted, rewrote, or added
  // comes back as seeded. Ids and slugs are fixed in the seed, which keeps a shared
  // ?view=<slug> link working across resets. The view switcher renders nothing when
  // an instance has no views, so without these the demo would never show saved views
  // or the OR group operator. display_order is the seed's array index; created_by
  // is the demo's admin persona.
  // The delete and the inserts are one batch (one transaction), so a failure leaves
  // the previous views, never none.
  await db.batch([
    db.prepare('DELETE FROM saved_views'),
    ...seed.savedViews.map((v, i) =>
      db.prepare(`INSERT INTO saved_views (id, name, query, slug, created_by, display_order) VALUES (?, ?, ?, ?, 'demo-user', ?)`)
        .bind(v.id, v.name, v.query, v.slug, i),
    ),
  ])

  // Step 5: Seed calendar events (DEMO ONLY). Dates are now-relative so the calendar and
  // hearings widget always show fresh upcoming events; the demo reset re-derives them.
  await batch(seed.calendarEvents.map((e) =>
    e.externalId === null
      ? db.prepare(
          `INSERT OR IGNORE INTO calendar_events (id, uid, bill_id, source, sequence, date, time, location, description, status, event_hash)
           VALUES (?, ?, NULL, ?, 0, ?, ?, ?, ?, 'confirmed', NULL)`
        ).bind(e.id, `${e.id}@example.com`, e.source, dateFromNow(e.offsetDays, calendarBaseMs), e.time, e.location, e.description)
      : db.prepare(
          `INSERT OR IGNORE INTO calendar_events (id, uid, bill_id, source, sequence, date, time, location, description, status, event_hash)
           SELECT ?, ?, ${BILL_BY_HANDLE}, ?, 0, ?, ?, ?, ?, 'confirmed', NULL
           WHERE ${BILL_BY_HANDLE} IS NOT NULL`
        ).bind(e.id, `${e.id}@example.com`, ...spellings(e.externalId), e.source, dateFromNow(e.offsetDays, calendarBaseMs), e.time, e.location, e.description, ...spellings(e.externalId)),
  ))
}

/**
 * The organization name a demo shows. A dated demo keeps a marker on every page
 * that says "Demo", so its name is the seed's own; any other demo carries the
 * `Demo — ` prefix, its only standing sign once the banner is dismissed.
 */
export function demoAssociationName(seed: Pick<DemoSeed, 'associationName' | 'date'>): string {
  return seed.date ? seed.associationName : `Demo — ${seed.associationName}`
}
