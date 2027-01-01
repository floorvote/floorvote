import { describe, it, expect, vi, beforeEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { env } from 'cloudflare:test'
import { app } from '../../src/index'
import { clearDb, seedUser, seedSession, seedBill, seedComment, seedCommentMention, stubFetch } from '../helpers'
import { getDb } from '../../src/db/client'
import { feedEvents } from '../../src/db/schema'

beforeEach(() => { stubFetch() })

// Previews and emails skip reply quotes (#1346). A reply quote is a blockquote
// with data-comment-id whose first line is the quoted author's mention pill.
// The stored feed preview, the notifications preview, and the reply and mention
// emails all go through the real routes.
describe('comment previews and emails with reply quotes', () => {
  let send: ReturnType<typeof vi.fn>
  let pending: Promise<unknown>[]
  let billId: string
  const ids: Record<string, string> = {}
  const cookies: Record<string, string> = {}
  const QUOTED = '0b6f2f0e-6c1d-4c53-9a53-0d3f4f6f9a11'

  type SentEmail = { to: string[]; subject: string; html: string }
  const sent = () => send.mock.calls.map(call => call[0] as SentEmail)
  const emailTo = (address: string) => sent().filter(m => m.to.includes(address))

  async function request(path: string, method: string, who: string, body?: unknown) {
    const ctx = {
      waitUntil: (p: Promise<unknown>) => { pending.push(p) },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext
    const res = await app.request(path, {
      method,
      headers: { Cookie: cookies[who], 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { ...env, EMAIL_PROVIDER: 'cloudflare', EMAIL: { send } }, ctx)
    await Promise.all(pending.splice(0))
    return res
  }

  async function post(content: string, who = 'riley') {
    const res = await request(`/api/bills/${billId}/comments`, 'POST', who, { content })
    expect(res.status).toBe(201)
    return (await res.json() as { id: string }).id
  }

  async function previewOf(commentId: string) {
    const events = await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
    const event = events.find(e => (JSON.parse(e.metadata) as { commentId: string }).commentId === commentId)!
    return (JSON.parse(event.metadata) as { preview: string }).preview
  }

  async function replyingToOf(commentId: string) {
    const events = await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
    const event = events.find(e => (JSON.parse(e.metadata) as { commentId: string }).commentId === commentId)!
    return (JSON.parse(event.metadata) as { replyingTo?: string }).replyingTo
  }

  async function panelContext(who: string, commentId: string) {
    const res = await request('/api/notifications', 'GET', who)
    const body = await res.json() as { notifications: { commentId: string; commentReplyingTo: string | null }[] }
    return body.notifications.find(n => n.commentId === commentId)?.commentReplyingTo
  }

  async function panelPreview(who: string, commentId: string) {
    const res = await request('/api/notifications', 'GET', who)
    const body = await res.json() as { notifications: { commentId: string; commentPreview: string }[] }
    return body.notifications.find(n => n.commentId === commentId)?.commentPreview
  }

  const pill = (who: string) => `<span data-type="mention" data-id="user:${ids[who]}" data-label="${who}">@${who}</span>`
  const quote = (who: string, text = 'An earlier point.', commentId = QUOTED) =>
    `<blockquote data-comment-id="${commentId}"><p>${pill(who)}</p><p>${text}</p></blockquote>`
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i + 1}`).join(' ')

  async function makeMember(name: string) {
    ids[name] = await seedUser({ name, email: `${name.replace(/ /g, '.').toLowerCase()}@example.com` })
    cookies[name] = `session=${await seedSession(ids[name])}`
  }

  beforeEach(async () => {
    await clearDb()
    send = vi.fn(async () => ({ messageId: 'm-1' }))
    pending = []
    for (const name of ['riley', 'Sofia Marino', 'Karen Waters', 'Dana Cole', 'Eli Park', 'cara']) await makeMember(name)
    billId = await seedBill()
  })

  describe('stored feed preview', () => {
    it('is only the new text, with whom it replies to stored beside it', async () => {
      const id = await post(`${quote('Sofia Marino')}<p>Thirty days is safer.</p>`)
      expect(await previewOf(id)).toBe('Thirty days is safer.')
      expect(await replyingToOf(id)).toBe('Sofia Marino')
    })

    it('names both authors of two quotes', async () => {
      const id = await post(`${quote('Sofia Marino')}${quote('Karen Waters', 'Other.', 'c-2')}<p>Both fair.</p>`)
      expect(await previewOf(id)).toBe('Both fair.')
      expect(await replyingToOf(id)).toBe('Sofia Marino and Karen Waters')
    })

    it('names three authors with an Oxford comma', async () => {
      const id = await post(`${quote('Sofia Marino')}${quote('Karen Waters', 'b', 'c-2')}${quote('Dana Cole', 'c', 'c-3')}<p>All fair.</p>`)
      expect(await previewOf(id)).toBe('All fair.')
      expect(await replyingToOf(id)).toBe('Sofia Marino, Karen Waters, and Dana Cole')
    })

    it('names a twice-quoted author once', async () => {
      const id = await post(`${quote('Sofia Marino')}${quote('Sofia Marino', 'More.', 'c-2')}<p>Fair.</p>`)
      expect(await previewOf(id)).toBe('Fair.')
      expect(await replyingToOf(id)).toBe('Sofia Marino')
    })

    it('is the quote text, without the author name, for a comment that is only a quote (the author is the context)', async () => {
      const id = await post(quote('Sofia Marino', 'Ten days is plenty.'))
      expect(await previewOf(id)).toBe('Ten days is plenty.')
      expect(await replyingToOf(id)).toBe('Sofia Marino')
    })

    it('skips a quote whose pill was deleted, with no "Replying to"', async () => {
      const id = await post(`<blockquote data-comment-id="${QUOTED}"><p>Ten days is plenty.</p></blockquote><p>Thirty days is safer.</p>`)
      expect(await previewOf(id)).toBe('Thirty days is safer.')
      expect(await replyingToOf(id)).toBeUndefined()
    })

    it('does not take a mention inside the quoted words for the author', async () => {
      const id = await post(`<blockquote data-comment-id="${QUOTED}"><p>I agree with ${pill('Karen Waters')} here.</p></blockquote><p>Mine.</p>`)
      expect(await previewOf(id)).toBe('Mine.')
      expect(await replyingToOf(id)).toBeUndefined()
    })

    it('keeps a typed blockquote in the preview', async () => {
      const id = await post('<blockquote><p>Section 4 is unclear.</p></blockquote><p>Agreed.</p>')
      expect(await previewOf(id)).toBe('Section 4 is unclear. Agreed.')
      expect(await replyingToOf(id)).toBeUndefined()
    })

    it('cuts the new text alone at 120 characters, the context not counting', async () => {
      const id = await post(`${quote('Sofia Marino')}<p>${words(40)}</p>`)
      const preview = await previewOf(id)
      expect(preview.startsWith('word1 word2')).toBe(true)
      expect(preview.endsWith('…')).toBe(true)
      expect(preview.length).toBe(121)
      expect(await replyingToOf(id)).toBe('Sofia Marino')
    })

    it('leaves a short reply uncut', async () => {
      const id = await post(`${quote('Sofia Marino')}<p>${words(8)}</p>`)
      expect(await previewOf(id)).toBe(words(8))
    })

    it('rewrites the comment\'s own preview on edit, by the same rule', async () => {
      const id = await post('<p>Plain comment.</p>')
      const res = await request(`/api/comments/${id}`, 'PATCH', 'riley', { content: `${quote('Sofia Marino')}<p>Plain comment, edited.</p>` })
      expect(res.status).toBe(200)
      expect(await previewOf(id)).toBe('Plain comment, edited.')
      expect(await replyingToOf(id)).toBe('Sofia Marino')
      await request(`/api/comments/${id}`, 'PATCH', 'riley', { content: '<p>No quote now.</p>' })
      expect(await replyingToOf(id)).toBeUndefined()
    })

    it('does not rewrite previews already stored', async () => {
      const legacy = await post(`<p>Older comment.</p>`)
      const db = getDb(env.DB)
      const [event] = await db.select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
      const stored = JSON.stringify({ commentId: legacy, preview: '@Sofia Marino An old quoted line. Older text.' })
      await db.update(feedEvents).set({ metadata: stored }).where(eq(feedEvents.id, event.id))
      await post(`${quote('Sofia Marino')}<p>A newer comment.</p>`)
      const [again] = await db.select().from(feedEvents).where(eq(feedEvents.id, event.id)).all()
      expect(again.metadata).toBe(stored)
    })

    it('puts a name with markup in the preview as plain text, not HTML', async () => {
      const html = `<blockquote data-comment-id="${QUOTED}"><p><span data-type="mention" data-id="user:${ids['Eli Park']}" data-label="&lt;img src=x onerror=alert(1)&gt;">@x</span></p><p>q</p></blockquote><p>Hi.</p>`
      const id = await post(html)
      expect(await previewOf(id)).toBe('Hi.')
    })
  })

  describe('notifications preview', () => {
    it('follows the same rules, the new text cut at 150 characters with the context separate', async () => {
      const content = `${quote('Sofia Marino')}<p>${words(60)}</p>`
      const commentId = await seedComment(billId, ids.riley, content)
      await seedCommentMention(commentId, ids.cara, { sourceType: 'user', sourceId: ids.cara })
      const preview = (await panelPreview('cara', commentId))!
      expect(preview.startsWith('word1 word2')).toBe(true)
      expect(preview.length).toBe(150)
      expect(await panelContext('cara', commentId)).toBe('Sofia Marino')
    })

    it('is the new text, with whom it answers returned beside it, for a reply quote and new text', async () => {
      const commentId = await seedComment(billId, ids.riley, `${quote('Sofia Marino')}<p>Thirty days is safer.</p>`)
      await seedCommentMention(commentId, ids.cara, { sourceType: 'user', sourceId: ids.cara })
      expect(await panelPreview('cara', commentId)).toBe('Thirty days is safer.')
      expect(await panelContext('cara', commentId)).toBe('Sofia Marino')
    })

    it('is the quote text for a comment that is only a quote', async () => {
      const commentId = await seedComment(billId, ids.riley, quote('Sofia Marino', 'Ten days is plenty.'))
      await seedCommentMention(commentId, ids.cara, { sourceType: 'user', sourceId: ids.cara })
      expect(await panelPreview('cara', commentId)).toBe('Ten days is plenty.')
    })

    it('keeps a typed blockquote', async () => {
      const commentId = await seedComment(billId, ids.riley, '<blockquote><p>Typed.</p></blockquote><p>Mine.</p>')
      await seedCommentMention(commentId, ids.cara, { sourceType: 'user', sourceId: ids.cara })
      expect(await panelPreview('cara', commentId)).toBe('Typed. Mine.')
    })
  })

  describe('emails', () => {
    const long = () => words(30)
    const fresh = (n: number) => Array.from({ length: n }, (_, i) => `new${i + 1}`).join(' ')

    it('the reply email cuts each reply quote to ten words with an ellipsis, then shows the full new text', async () => {
      await post('<p>I was here first.</p>', 'cara')
      await post(`${quote('Sofia Marino', long())}<p>${fresh(25)} fully.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain(`${words(10)}…`)
      expect(email.html).not.toContain('word11')
      expect(email.html).toContain(`${fresh(25)} fully.`)
      expect(email.html).not.toContain('data-comment-id')
      expect(email.html).toContain('<blockquote style="border-left:3px solid')
    })

    it('the mention email for the quoted author follows the same rule', async () => {
      await post(`${quote('Sofia Marino', long())}<p>Agreed.</p>`)
      const [email] = emailTo('sofia.marino@example.com')
      expect(email.html).toContain(`${words(10)}…`)
      expect(email.html).not.toContain('word11')
      expect(email.html).toContain('Agreed.')
    })

    it('a quote of ten words or fewer gets no ellipsis', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${quote('Sofia Marino', words(10))}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain(words(10))
      expect(email.html).not.toContain(`${words(10)}…`)
    })

    it('breaks at a word boundary', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${quote('Sofia Marino', 'supercalifragilistic '.repeat(11).trim())}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain(`${Array(10).fill('supercalifragilistic').join(' ')}…`)
    })

    it('cuts two quotes separately, each to its own line', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${quote('Sofia Marino', long())}${quote('Karen Waters', 'Short one.', 'c-2')}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain(`${words(10)}…`)
      expect(email.html).toContain('Short one.')
      expect(email.html.match(/<blockquote/g)).toHaveLength(2)
    })

    it('keeps a mention inside the quoted words in place when the header pill was deleted', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`<blockquote data-comment-id="${QUOTED}"><p>I agree with ${pill('Karen Waters')} here.</p></blockquote><p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain('I agree with @Karen Waters here.')
    })

    it('leaves a typed blockquote in full', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`<blockquote><p>${long()}</p></blockquote><p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain('word30')
    })

    it('escapes quote text, so no markup comes through from a cut quote', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${quote('Sofia Marino', '&lt;script&gt;alert(1)&lt;/script&gt; '.repeat(8))}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).not.toContain('<script')
      expect(email.html).toContain('&lt;script&gt;')
    })
  })

  // Bill quotes (#1347): a blockquote with the passage's document and offsets,
  // whose first line is its label. Previews skip it and store which bill it
  // quotes beside the preview; emails keep it whole, in the Honey citation style.
  describe('bill quotes', () => {
    const billQuote = (bill = 'HB 204', text = 'Each county shall have at least one drop box for ballots.') =>
      `<blockquote data-doc-id="9001" data-start="120" data-end="177" data-bill="${bill}" data-version="Introduced"><p>${bill}, Introduced</p><p>${text}</p></blockquote>`

    async function quotingOf(commentId: string) {
      const events = await getDb(env.DB).select().from(feedEvents).where(eq(feedEvents.type, 'comment_added')).all()
      const event = events.find(e => (JSON.parse(e.metadata) as { commentId: string }).commentId === commentId)!
      return (JSON.parse(event.metadata) as { quoting?: string }).quoting
    }

    it('stores the new text as the preview, with the bill it quotes beside it', async () => {
      const id = await post(`${billQuote()}<p>This worries me.</p>`)
      expect(await previewOf(id)).toBe('This worries me.')
      expect(await quotingOf(id)).toBe('HB 204')
      expect(await replyingToOf(id)).toBeUndefined()
    })

    it('stores both whom it replies to and which bill it quotes', async () => {
      const id = await post(`${quote('Sofia Marino')}${billQuote()}<p>Read this.</p>`)
      expect(await previewOf(id)).toBe('Read this.')
      expect(await replyingToOf(id)).toBe('Sofia Marino')
      expect(await quotingOf(id)).toBe('HB 204')
    })

    it('previews a comment that is only a bill quote by its passage', async () => {
      const id = await post(billQuote())
      expect(await previewOf(id)).toBe('Each county shall have at least one drop box for ballots.')
      expect(await quotingOf(id)).toBe('HB 204')
    })

    it('rewrites which bill it quotes on edit', async () => {
      const id = await post('<p>Plain.</p>')
      expect(await quotingOf(id)).toBeUndefined()
      await request(`/api/comments/${id}`, 'PATCH', 'riley', { content: `${billQuote()}<p>Plain, edited.</p>` })
      expect(await quotingOf(id)).toBe('HB 204')
      await request(`/api/comments/${id}`, 'PATCH', 'riley', { content: '<p>No quote now.</p>' })
      expect(await quotingOf(id)).toBeUndefined()
    })

    it('stores no bill for a blockquote whose bill quote attributes the sanitizer dropped', async () => {
      const id = await post('<blockquote data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"><p>q</p></blockquote><p>Mine.</p>')
      expect(await quotingOf(id)).toBeUndefined()
    })

    it('returns which bill a notification\'s comment quotes, beside its preview', async () => {
      const commentId = await seedComment(billId, ids.riley, `${billQuote()}<p>This worries me.</p>`)
      await seedCommentMention(commentId, ids.cara, { sourceType: 'user', sourceId: ids.cara })
      expect(await panelPreview('cara', commentId)).toBe('This worries me.')
      const res = await request('/api/notifications', 'GET', 'cara')
      const body = await res.json() as { notifications: { commentId: string; commentQuoting: string | null }[] }
      expect(body.notifications.find(n => n.commentId === commentId)?.commentQuoting).toBe('HB 204')
    })

    it('keeps the bill quote whole in an email, in the Honey style, without its attributes', async () => {
      const long = Array.from({ length: 30 }, (_, i) => `term${i + 1}`).join(' ')
      await post('<p>First.</p>', 'cara')
      await post(`${billQuote('HB 204', long)}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain('term30')
      expect(email.html).toContain('HB 204, Introduced')
      expect(email.html).not.toContain('data-doc-id')
      expect(email.html).toContain('<blockquote style="border-left:3px solid #e8a33d')
    })

    const pdfQuote = (text = 'Each county shall have at least one drop box for ballots.') =>
      `<blockquote data-doc-id="9002" data-page="3" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced, p. 3</p><p>${text}</p></blockquote>`

    it('treats a PDF bill quote like an HTML one in previews: skipped, with the bill it quotes beside it (#1348)', async () => {
      const id = await post(`${pdfQuote()}<p>This worries me.</p>`)
      expect(await previewOf(id)).toBe('This worries me.')
      expect(await quotingOf(id)).toBe('HB 204')
      const only = await post(pdfQuote())
      expect(await previewOf(only)).toBe('Each county shall have at least one drop box for ballots.')
      expect(await quotingOf(only)).toBe('HB 204')
    })

    it('keeps a PDF bill quote\'s page through the server sanitizer, and drops a bad page, so no bill is stored for it (#1348)', async () => {
      const id = await post(`${pdfQuote()}<p>Fine.</p>`)
      expect(await quotingOf(id)).toBe('HB 204')
      const bad = await post('<blockquote data-doc-id="9002" data-page="3.5" data-bill="HB 204"><p>q</p></blockquote><p>Mine.</p>')
      expect(await quotingOf(bad)).toBeUndefined()
    })

    it('shows a PDF bill quote whole in an email, in the Honey style, without its attributes', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${pdfQuote()}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain('HB 204, Introduced, p. 3')
      expect(email.html).not.toMatch(/data-(doc-id|page|bill|version)=/)
      expect(email.html).toContain('<blockquote style="border-left:3px solid #e8a33d')
    })

    it('styles a reply quote as before beside a bill quote', async () => {
      await post('<p>First.</p>', 'cara')
      await post(`${quote('Sofia Marino', 'Short one.')}${billQuote()}<p>New.</p>`)
      const [email] = emailTo('cara@example.com')
      expect(email.html).toContain('<blockquote style="border-left:3px solid #cbd5e1')
      expect(email.html).toContain('<blockquote style="border-left:3px solid #e8a33d')
      expect(email.html).not.toMatch(/data-(doc-id|comment-id|start|end|bill|version)=/)
    })
  })
})
