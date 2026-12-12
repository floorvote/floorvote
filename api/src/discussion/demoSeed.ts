// A demo reset's discussion rows (lib/demoReset.ts): the statements that clear every comment, reaction,
// notification, vote, and mute, and the ones that write the seed's back. A demo always shows discussion.
import type { DemoSeed } from '../lib/demoSeeds'

/** How the reset names a seeded bill: a subquery taking a bill's two handle spellings, and those spellings. */
export type SeedBillRef = { byHandle: string; spellings: (externalId: string) => [string, string] }

/** The statements that clear the discussion tables, in an order that respects their foreign keys. */
export function clearDiscussionStatements(db: D1Database): D1PreparedStatement[] {
  return [
    db.prepare('DELETE FROM comment_reactions'),
    db.prepare('DELETE FROM notifications'),  // before comments, so the reset never leans on the FK cascade
    db.prepare('DELETE FROM comments'),
    db.prepare('DELETE FROM member_votes'),
    db.prepare('DELETE FROM bill_mutes'),
  ]
}

/** The seed's votes, then its comments, then their mention notifications, then their reactions, each a batch. */
export function seedDiscussionBatches(
  db: D1Database, seed: DemoSeed, bill: SeedBillRef, daysAgo: (n: number, minutesLater?: number) => string,
): D1PreparedStatement[][] {
  const { byHandle: BILL_BY_HANDLE, spellings } = bill
  return [
    // Member votes spread across several bills
    seed.votes.map((v) => {
      const ts = daysAgo(v.daysAgo)
      return db.prepare(
        `INSERT OR IGNORE INTO member_votes (id, bill_id, user_id, position, created_at, updated_at)
         SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?, ?
         WHERE ${BILL_BY_HANDLE} IS NOT NULL`
      ).bind(v.id, ...spellings(v.externalId), v.userId, v.position, ts, ts, ...spellings(v.externalId))
    }),

    // Comments — some include @mentions (span[data-type=mention] format)
    seed.comments.map((c) =>
      db.prepare(
        `INSERT OR IGNORE INTO comments (id, bill_id, user_id, content, created_at)
         SELECT ?, ${BILL_BY_HANDLE}, ?, ?, ?
         WHERE ${BILL_BY_HANDLE} IS NOT NULL`
      ).bind(c.id, ...spellings(c.externalId), c.userId, c.content, daysAgo(c.daysAgo, c.minutesLater), ...spellings(c.externalId)),
    ),

    // Mention notifications — one row per (comment, notified user), unread, from
    // the comment's author. Guarded on the comment existing, which itself is
    // guarded on the bill existing. The seed's literal ids are kept verbatim,
    // which is what the browser's demo read state (web/src/lib/demoReadState.ts)
    // keys on.
    seed.mentions.map((m) =>
      db.prepare(
        `INSERT OR IGNORE INTO notifications (id, recipient_id, kind, bill_id, comment_id, actor_id, data, created_at)
         SELECT ?, ?, 'mention', bill_id, id, user_id, json_object('sourceType', ?, 'sourceId', ?), ?
         FROM comments WHERE id = ? LIMIT 1`
      ).bind(m.id, m.userId, m.sourceType, m.sourceId, daysAgo(m.daysAgo), m.commentId),
    ),

    // Reactions hang off comments, so they only land for comments that landed —
    // which in turn only land for bills that exist in this tenant. deleted_at is
    // left NULL; the unique index on (comment_id, user_id, emoji) makes the
    // OR IGNORE meaningful on a repeat reset.
    seed.reactions.map((r) =>
      db.prepare(
        `INSERT OR IGNORE INTO comment_reactions (id, comment_id, user_id, emoji, created_at)
         SELECT ?, id, ?, ?, ?
         FROM comments WHERE id = ? LIMIT 1`
      ).bind(r.id, r.userId, r.emoji, daysAgo(r.daysAgo), r.commentId),
    ),
  ]
}
