import { describe, it, expect } from 'vitest'
import { DEMO_SEEDS } from '../../src/lib/demoSeeds'
import { sanitizeCommentHtml } from '../../src/lib/sanitizeHtml'
import {
  COMMENT_PREVIEW_MAX, commentPreviewText, commentQuotingContext, commentReplyContext, truncateWithEllipsis,
} from '../../../shared/feedUtils'

/**
 * Guards for the reply quotes the demo seeds carry (#1342): each is the blockquote the composer's
 * Reply button makes (web/src/lib/replyBlockquote.ts), so the demo shows the feature as members use it.
 */
const decode = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** A comment's words as a reply quote holds them: quotes left out, a mention as plain "@Name". */
const plainText = (html: string): string => squash(decode(
  html.replace(/<blockquote\b[\s\S]*?<\/blockquote>/g, ' ')
    .replace(/<span[^>]*data-label="([^"]*)"[^>]*>[^<]*<\/span>/g, '@$1')
    .replace(/<\/p>/g, ' ').replace(/<[^>]+>/g, ''),
))

type ParsedQuote = { commentId: string; authorId: string; authorName: string; paragraphs: string[]; html: string }
const QUOTE = /<blockquote data-comment-id="([^"]+)">([\s\S]*?)<\/blockquote>/g
const PILL = /^<p><span data-type="mention" data-id="user:([^"]+)" data-label="([^"]+)">@[^<]+<\/span><\/p>/
function quotesOf(html: string): ParsedQuote[] {
  return [...html.matchAll(QUOTE)].map(([whole, commentId, inner]) => {
    const pill = inner.match(PILL)
    if (!pill) throw new Error(`${commentId}: quote has no author pill`)
    const paragraphs = [...inner.slice(pill[0].length).matchAll(/<p>([^<]*)<\/p>/g)].map(m => decode(m[1]))
    return { commentId, authorId: pill[1], authorName: pill[2], paragraphs, html: whole }
  })
}

const stampOf = (r: { daysAgo: number; minutesLater?: number }) => -r.daysAgo * 1440 + (r.minutesLater ?? 0)

for (const [slug, least] of [['lake-michigan-2026-03', 6], ['lake-michigan', 2]] as const) {
  describe(`${slug}: reply quotes in the discussion`, () => {
    const seed = DEMO_SEEDS[slug]
    const byId = new Map(seed.comments.map(c => [c.id, c]))
    const replies = seed.comments.filter(c => quotesOf(c.content).length > 0)

    it('has replies, spread over several bills', () => {
      expect(replies.length).toBeGreaterThanOrEqual(least)
      expect(new Set(replies.map(c => c.externalId)).size).toBeGreaterThanOrEqual(Math.min(least, 4))
    })

    it('keeps reply quotes few: most answers are plain comments', () => {
      expect(replies.length).toBeLessThanOrEqual(Math.max(least, Math.floor(seed.comments.length / 10)))
    })

    it('never quotes the comment just before it, which the reader has just read', () => {
      for (const c of replies) {
        const earlier = seed.comments.filter(o => o.externalId === c.externalId && stampOf(o) < stampOf(c))
        const previous = earlier.reduce<typeof earlier[number] | undefined>((a, o) => (!a || stampOf(o) > stampOf(a) ? o : a), undefined)
        for (const q of quotesOf(c.content)) expect(q.commentId, `${c.id} quotes the comment just before it`).not.toBe(previous?.id)
      }
    })

    it('quotes only an earlier comment on the same bill, written by the person the pill names', () => {
      for (const c of replies) {
        for (const q of quotesOf(c.content)) {
          const quoted = byId.get(q.commentId)
          expect(quoted, `${c.id} quotes ${q.commentId}`).toBeDefined()
          expect(quoted!.externalId, `${c.id} quotes another bill's comment`).toBe(c.externalId)
          expect(stampOf(quoted!), `${c.id} quotes ${q.commentId}, which is not earlier`).toBeLessThan(stampOf(c))
          expect(quoted!.userId, `${c.id}: pill names the wrong author`).toBe(q.authorId)
          const user = seed.users.find(u => u.id === q.authorId)
          expect(user?.name, `${c.id}: pill label`).toBe(q.authorName)
        }
      }
    })

    it('quotes words the quoted comment holds, as plain paragraphs with no mention inside', () => {
      for (const c of replies) {
        for (const q of quotesOf(c.content)) {
          const source = plainText(byId.get(q.commentId)!.content)
          expect(q.paragraphs.length, `${c.id} quotes nothing`).toBeGreaterThan(0)
          for (const p of q.paragraphs) expect(source, `${c.id} quotes words ${q.commentId} lacks: "${p}"`).toContain(squash(p))
          expect(q.html.match(/data-type="mention"/g)?.length, `${c.id}: a mention inside a quote`).toBe(1)
        }
      }
    })

    it('quotes a whole comment and a selection of one, and one comment quotes two people', () => {
      const whole = replies.flatMap(c => quotesOf(c.content)).filter(q => squash(q.paragraphs.join(' ')) === plainText(byId.get(q.commentId)!.content))
      const part = replies.flatMap(c => quotesOf(c.content)).filter(q => squash(q.paragraphs.join(' ')) !== plainText(byId.get(q.commentId)!.content))
      expect(whole.length).toBeGreaterThanOrEqual(1)
      if (slug === 'lake-michigan-2026-03') {
        expect(part.length).toBeGreaterThanOrEqual(2)
        expect(replies.some(c => new Set(quotesOf(c.content).map(q => q.authorId)).size >= 2)).toBe(true)
        // Two replies to one comment give it a backlink naming both authors.
        const byQuoted = new Map<string, Set<string>>()
        for (const c of replies) for (const q of quotesOf(c.content)) byQuoted.set(q.commentId, (byQuoted.get(q.commentId) ?? new Set()).add(c.userId))
        expect([...byQuoted.values()].some(authors => authors.size >= 2)).toBe(true)
      }
    })

    it('keeps the new words of every comment inside the preview cap, quotes aside', () => {
      for (const c of seed.comments) {
        const text = commentPreviewText(c.content)
        expect(text.length, `${c.id}: ${text}`).toBeLessThanOrEqual(COMMENT_PREVIEW_MAX)
        expect(text, `${c.id} has no words of its own`).not.toBe('')
      }
    })

    it('leaves each comment as the sanitizer would store it, so the markup is the editor\'s', () => {
      for (const c of seed.comments) expect(sanitizeCommentHtml(c.content), c.id).toBe(c.content)
    })

    it('previews the new words, and names whom the comment answers beside them', () => {
      const events = new Map(seed.feedEvents.filter(e => e.type === 'comment_added').map(e => [(e.metadata as { commentId: string }).commentId, e.metadata as Record<string, unknown>]))
      for (const c of seed.comments) {
        const m = events.get(c.id)!
        expect(m.preview, c.id).toBe(truncateWithEllipsis(commentPreviewText(c.content), COMMENT_PREVIEW_MAX))
        const replyingTo = commentReplyContext(c.content)
        expect(m.replyingTo, c.id).toBe(replyingTo ?? undefined)
        expect(m.quoting, c.id).toBe(commentQuotingContext(c.content) ?? undefined)
      }
      for (const c of replies) {
        const m = events.get(c.id)!
        expect(m.replyingTo, c.id).toEqual(expect.any(String))
        for (const q of quotesOf(c.content)) for (const p of q.paragraphs) expect(m.preview as string, c.id).not.toContain(p)
      }
    })

    it('notifies the person a comment quotes, and no one for quoting themself', () => {
      for (const c of replies) {
        for (const q of quotesOf(c.content)) {
          const row = seed.mentions.find(m => m.commentId === c.id && m.userId === q.authorId)
          if (q.authorId === c.userId) expect(row, `${c.id} notifies its own author`).toBeUndefined()
          else expect(row, `${c.id} does not notify ${q.authorId}`).toMatchObject({ sourceType: 'user', sourceId: q.authorId })
        }
        // Every mention row comes from a pill or an @mention the comment's own words hold, never a quoted mention.
        const ids = [...c.content.matchAll(/data-id="(user|role):([^"]+)"/g)].map(m => m[2])
        // One row per person or team: a duplicated row would notify twice.
        const expected = [...new Set(ids.filter(id => id !== c.userId))].sort()
        expect(seed.mentions.filter(m => m.commentId === c.id).map(m => m.sourceId).sort()).toEqual(expected)
      }
    })
  })
}

describe('lake-michigan-2026-03: the tour thread', () => {
  it('leaves WI AB131 at two comments, neither a reply', () => {
    const seed = DEMO_SEEDS['lake-michigan-2026-03']
    const thread = seed.comments.filter(c => c.id.startsWith('lm26-c-wi-ab131-'))
    expect(thread.map(c => c.id)).toEqual(['lm26-c-wi-ab131-1', 'lm26-c-wi-ab131-2'])
    for (const c of thread) expect(c.content).not.toContain('data-comment-id')
  })
})
