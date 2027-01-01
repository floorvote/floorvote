import { chamberLabel } from './chamberLabel'
import { decodeEntities } from './decodeEntities'
import { dbTsToEpoch, dbTsToLocalDay } from './time'

export type FeedEvent = {
  id: string
  type: 'bill_added' | 'priority_set' | 'position_set' | 'comment_added' | 'vote_milestone' | 'bill_updated' | 'hearing_added' | 'hearing_changed' | 'hearing_cancelled' | 'bill_matched' | 'new_matches' | 'no_priority_updates'
  // Null for an event about no single bill, such as a bulk edit. Then the bill*
  // fields below are empty or null, and `metadata` says what the event is about
  // (a bulk edit lists its bills as metadata.billIds).
  billId: string | null
  billNumber: string
  billSessionSlug: string | null
  billState: string | null
  billTitle: string
  billSummary: string | null
  billPriority: string | null
  billMatchType: 'keyword' | 'manual' | null
  // Whether the bill's card is an untriaged new match (see **New match** in
  // CONTEXT.md): a keyword match with no priority that no one in its companion
  // group has triaged. Optional, like the fields below, because producers other
  // than GET /feed build FeedEvent-shaped objects; absent is read as "no".
  billNewMatch?: boolean
  // Optional because several non-feed producers build FeedEvent-shaped objects
  // (api/src/lib/digestEmail.ts, api/src/discussion/mentions.ts); absent is read as
  // "not a draft". The card model reads it to label an untitled draft.
  billIsDraft?: boolean
  // For the priority warning (#1209): whether the bill's session is current (null when the instance does not
  // know, and absent from other producers, which both mean no warning), and its years, which name the session.
  billSessionCurrent?: boolean | null
  billYearStart?: number | null
  billYearEnd?: number | null
  // The key of the bill's companion group (see **Companion group** in CONTEXT.md),
  // or null for a bill in no group. Events on any member share it, so the feed rolls
  // them into one card. Optional because producers other than GET /feed build
  // FeedEvent-shaped objects; absent is read as "in no group".
  billGroupKey?: string | null
  // A legislative update on the one bill (or companion group) its UTC day's
  // no-priority updates row resolved to: GET /feed sends that entry's updates in
  // the row's place, to be drawn as its card (#921). Passive like the row, so it
  // raises no "New activity" banner. Optional because producers other than GET
  // /feed build FeedEvent-shaped objects; absent is read as "no".
  noPriorityCard?: boolean
  // On a companion group's card, the bill the card is named by: the group's lead
  // (see **Lead bill** in CONTEXT.md), which need not be the member whose event
  // it is, with the analysis the group shows. Its title, summary, and priority
  // dropdown are the lead's, so a priority set from any group card is the
  // group's, set through its lead (#945). GET /feed sends it on every event of a
  // bill in a group; absent on other events and from other producers.
  groupLead?: GroupLead
  userId: string
  userName: string
  userTitle: string | null
  metadata: Record<string, unknown>
  createdAt: string
}

/** A group card's lead bill, as GET /feed sends it: the shape of the row's chips. */
export type GroupLead = {
  id: string
  billNumber: string
  title: string
  state: string | null
  sessionSlug: string | null
  isDraft: boolean
  groupKey: string | null
  summary: string | null
  /** For the priority warning (#1209), as on FeedEvent. */
  sessionCurrent?: boolean | null
  yearStart?: number | null
  yearEnd?: number | null
}

/** A bill with events in a group's card, as the card's header and its rows name it. */
export type GroupedBill = {
  billId: string | null
  billNumber: string
  billState: string | null
  billSessionSlug: string | null
  billIsDraft: boolean
}

export type GroupedBillEvents = {
  // `${billId}::${date}`, `group:${groupKey}::${date}` for a companion group, or `event:${eventId}::${date}` for a bill-less event
  key: string
  // Null for a bill-less event, which is always a group of exactly that one event.
  billId: string | null
  billNumber: string
  billTitle: string
  billSessionSlug: string | null
  billState: string | null
  billSummary: string | null
  billPriority: string | null
  billMatchType: 'keyword' | 'manual' | null
  /** The card's bill (or companion group) is an untriaged new match. Absent is read as no. */
  billNewMatch?: boolean
  billIsDraft?: boolean
  /** For the priority warning (#1209), as on FeedEvent: the card's bill's session. */
  billSessionCurrent?: boolean | null
  billYearStart?: number | null
  billYearEnd?: number | null
  /** The companion group the card stands for, or null for a bill in no group. Absent is read as null. */
  groupKey?: string | null
  /**
   * The bills of a group's card, each once: its lead first when its events
   * carry one (groupLead, which need not have events of its own), then the bills
   * with events, newest event's first. Only a group's card has it: one card,
   * many bills, so each row names its bill and the header lists them. The
   * fields above describe the first of them.
   */
  bills?: GroupedBill[]
  date: string         // YYYY-MM-DD
  events: FeedEvent[]
}

// The time an event is filed under the viewer's day by. The no-priority updates
// row keeps its UTC day's first update as its time, which orders it on the
// server, and GET /feed sends its newest update's time as metadata.lastAt: the
// viewer's day of that one is the day it stands for, for them.
function dayTimeOf(e: FeedEvent): string {
  return e.type === 'no_priority_updates' && typeof e.metadata.lastAt === 'string' ? e.metadata.lastAt : e.createdAt
}

export function groupEventsByBillAndDay(events: FeedEvent[]): GroupedBillEvents[] {
  const map = new Map<string, GroupedBillEvents>()
  const namedByLead = new Set<string>()
  for (const e of events) {
    const date = dbTsToLocalDay(dayTimeOf(e))
    // A bill-less event has no bill to share a group with, so it is its own group.
    // A companion group is one policy: its members' events share a card.
    const groupKey = e.billId === null ? null : (e.billGroupKey ?? null)
    const key = groupKey !== null ? `group:${groupKey}::${date}` : `${e.billId ?? `event:${e.id}`}::${date}`
    if (!map.has(key)) {
      map.set(key, {
        key, billId: e.billId, billNumber: e.billNumber,
        billTitle: e.billTitle, billSessionSlug: e.billSessionSlug, billState: e.billState,
        billSummary: e.billSummary, billPriority: e.billPriority, billMatchType: e.billMatchType,
        billNewMatch: e.billNewMatch ?? false,
        billIsDraft: e.billIsDraft ?? false,
        billSessionCurrent: e.billSessionCurrent ?? null, billYearStart: e.billYearStart ?? null, billYearEnd: e.billYearEnd ?? null,
        groupKey,
        ...(groupKey !== null ? { bills: [] } : {}),
        date, events: [],
      })
    }
    const g = map.get(key)!
    // A group's card is named by its lead, listed first in its header.
    const lead = groupKey !== null ? e.groupLead : undefined
    if (lead && !namedByLead.has(key)) {
      namedByLead.add(key)
      Object.assign(g, {
        billId: lead.id, billNumber: lead.billNumber, billTitle: lead.title, billSessionSlug: lead.sessionSlug,
        billState: lead.state, billSummary: lead.summary, billIsDraft: lead.isDraft,
        billSessionCurrent: lead.sessionCurrent ?? null, billYearStart: lead.yearStart ?? null, billYearEnd: lead.yearEnd ?? null,
      })
      g.bills = [
        { billId: lead.id, billNumber: lead.billNumber, billState: lead.state, billSessionSlug: lead.sessionSlug, billIsDraft: lead.isDraft },
        ...g.bills!.filter((b) => b.billId !== lead.id),
      ]
    }
    g.events.push(e)
    if (g.bills && !g.bills.some(b => b.billId === e.billId)) {
      g.bills.push({
        billId: e.billId, billNumber: e.billNumber, billState: e.billState,
        billSessionSlug: e.billSessionSlug, billIsDraft: e.billIsDraft ?? false,
      })
    }
  }
  return Array.from(map.values()).sort((a, b) =>
    dbTsToEpoch(b.events[0].createdAt) - dbTsToEpoch(a.events[0].createdAt)
  )
}

/**
 * Comment HTML as one line of plain text, for previews (the Feed's and the
 * digest's, and the notification and profile excerpts): every tag becomes a
 * space, so paragraphs, line breaks, list items, and mention chips stay apart;
 * entities are decoded; and every whitespace run (newlines, tabs, &nbsp;)
 * becomes one space, with the ends trimmed. The result is text, not HTML:
 * whatever shows it must escape it (the digest does, React does).
 */
// Tags that end a line of text, so they leave a space behind; inline tags (a,
// strong, em, a mention's span) leave nothing, or "the report</a>." would read
// "the report ." and "<strong>Fl</strong>oor" would split the word.
const BREAKING_TAG = /<\/?(?:p|div|br|li|ul|ol|blockquote|h[1-6]|tr|td|th|table|pre|hr)\b[^>]*>?/gi

export function stripHtml(s: string): string {
  return decodeEntities(s.replace(BREAKING_TAG, ' ').replace(/<[^>]*>?/g, '')).replace(/\s+/g, ' ').trim()
}

// Characters of a comment kept in a comment_added event's `preview` metadata.
// The digest email and the Feed both render that stored string verbatim, so the
// cap lives here rather than at the write site alone — billCardModel needs it to
// spot legacy previews that were cut before truncateWithEllipsis existed.
export const COMMENT_PREVIEW_MAX = 120

// ── Quotes in comments (#1346) ──────────────────────────────────────────────
//
// A reply quote is a blockquote carrying data-comment-id whose first line is the
// quoted author's mention pill (#1344). Previews skip it and name whom the comment
// answers; emails keep one short line of it. A blockquote a member typed has no
// data-comment-id and is the member's own content, so none of this touches it.
//
// A bill quote (#1347) is a blockquote carrying data-doc-id and the passage's
// offsets, whose first line is its label ("HB 204, Introduced"). Previews skip it
// and name the bill it quotes; emails keep it whole.
//
// Each kind of quote is one entry in QUOTE_KINDS: how to find it, and what it
// says about the comment.

type ParsedQuote =
  | { kind: 'reply'; name: string | null; text: string; attrs: string; pill: string | null }
  | { kind: 'bill'; bill: string | null; text: string }

type QuoteKind = {
  kind: ParsedQuote['kind']
  /** The quote's element, so the scanner can find where it closes. */
  tag: string
  /** Opening tag of the quote's element. */
  open: RegExp
  /** Reads a quote from its opening tag and inner HTML. */
  parse: (openTag: string, inner: string) => ParsedQuote
}

// The header pill: a user mention that is the first content of the quote's first paragraph.
// A mention inside the quoted words is not the author, and is left where it is.
const HEADER_PILL = /^\s*<p>\s*(<span\b(?=[^>]*data-type="mention")(?=[^>]*data-id="user:)[^>]*>[\s\S]*?<\/span>)/

const QUOTE_KINDS: QuoteKind[] = [
  {
    kind: 'reply',
    tag: 'blockquote',
    open: /<blockquote\b[^>]*\sdata-comment-id="[^"]*"[^>]*>/gi,
    parse(openTag, inner) {
      const pill = inner.match(HEADER_PILL)?.[1] ?? null
      const label = pill?.match(/data-label="([^"]*)"/)?.[1]
      const name = label ? decodeEntities(label).trim() || null : null
      const attrs = openTag.match(/data-comment-id="[^"]*"/)![0]
      return { kind: 'reply', name, text: stripHtml(pill ? inner.replace(pill, ' ') : inner), attrs, pill }
    },
  },
  {
    kind: 'bill',
    tag: 'blockquote',
    open: /<blockquote\b[^>]*\sdata-doc-id="[^"]*"[^>]*>/gi,
    parse(openTag, inner) {
      const label = openTag.match(/\sdata-bill="([^"]*)"/)?.[1]
      const bill = label ? decodeEntities(label).trim() || null : null
      // The first paragraph is the quote's label, not the quoted words.
      return { kind: 'bill', bill, text: stripHtml(inner.replace(/^\s*<p>[\s\S]*?<\/p>/, ' ')) }
    },
  },
]

type QuoteSpan = { start: number; end: number; quote: ParsedQuote }

// The end of the `tag` element opened at `from`, counting nested ones. An
// unterminated quote runs to the end of the input.
function elementEnd(html: string, from: number, tag: string): { innerStart: number; innerEnd: number; end: number } {
  const tags = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  tags.lastIndex = from
  const first = tags.exec(html)!
  const innerStart = first.index + first[0].length
  let depth = 1
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    depth += m[1] ? -1 : 1
    if (depth === 0) return { innerStart, innerEnd: m.index, end: m.index + m[0].length }
  }
  return { innerStart, innerEnd: html.length, end: html.length }
}

function findQuotes(html: string): QuoteSpan[] {
  const spans: QuoteSpan[] = []
  for (const kind of QUOTE_KINDS) {
    const open = new RegExp(kind.open.source, kind.open.flags)
    let m: RegExpExecArray | null
    while ((m = open.exec(html))) {
      const { innerStart, innerEnd, end } = elementEnd(html, m.index, kind.tag)
      spans.push({ start: m.index, end, quote: kind.parse(m[0], html.slice(innerStart, innerEnd)) })
      open.lastIndex = end
    }
  }
  // Top-level quotes only: one inside another is part of the outer quote's text
  // and adds no context of its own.
  const top: QuoteSpan[] = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start >= (top[top.length - 1]?.end ?? 0)) top.push(span)
  }
  return top
}

function withoutSpans(html: string, spans: QuoteSpan[]): string {
  let out = ''
  let at = 0
  for (const s of spans) {
    if (s.start < at) continue
    out += `${html.slice(at, s.start)} `
    at = s.end
  }
  return out + html.slice(at)
}

/** "A", "A and B", "A, B, and C". */
function listNames(names: string[]): string {
  if (names.length <= 2) return names.join(' and ')
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
}

/** Whom the quotes answer, such as "A and B", or null when nothing is nameable. Never in the preview text itself. */
export function commentReplyContext(html: string): string | null {
  const names = [...new Set(findQuotes(html).flatMap(({ quote }) => (quote.kind === 'reply' && quote.name ? [quote.name] : [])))]
  return names.length > 0 ? listNames(names) : null
}

/** The bills the comment's bill quotes are from (#1347), such as "HB 204", or null. Never in the preview text itself. */
export function commentQuotingContext(html: string): string | null {
  const bills = [...new Set(findQuotes(html).flatMap(({ quote }) => (quote.kind === 'bill' && quote.bill ? [quote.bill] : [])))]
  return bills.length > 0 ? listNames(bills) : null
}

/**
 * The muted words a preview puts beside the commenter's own: "replying to Sofia
 * Marino", "quoting HB 204", or both joined with "and". Null with neither.
 */
export function commentContextPhrase({ replyingTo, quoting }: { replyingTo: string | null; quoting: string | null }): string | null {
  const parts = [replyingTo ? `replying to ${replyingTo}` : '', quoting ? `quoting ${quoting}` : ''].filter(Boolean)
  return parts.length > 0 ? parts.join(' and ') : null
}

/**
 * The text a comment is previewed by, before any cut to length: the new text with
 * quotes left out. A comment that is only quotes reads as the quotes' text, so a
 * preview is never empty. Whom the comment answers is commentReplyContext, kept
 * apart so it renders outside the commenter's own words.
 */
export function commentPreviewText(html: string): string {
  const spans = findQuotes(html)
  if (spans.length === 0) return stripHtml(html)
  const rest = stripHtml(withoutSpans(html, spans))
  if (rest) return rest
  const quoted = spans.map(s => s.quote.text).filter(Boolean).join(' ')
  return quoted || stripHtml(html)
}

const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Each reply quote in a comment's HTML cut to one line: its pill, then its text
 * flattened and cut after `maxWords` words with an ellipsis (none when it already
 * fits). Everything else is left as it is. Email clients can't collapse a quote
 * themselves, so the cut is made here.
 */
export function shortenReplyQuotes(html: string, maxWords = 10): string {
  let out = ''
  let at = 0
  for (const { start, end, quote } of findQuotes(html)) {
    if (start < at || quote.kind !== 'reply') continue
    const words = quote.text.split(' ').filter(Boolean)
    const line = words.length > maxWords ? `${words.slice(0, maxWords).join(' ')}…` : words.join(' ')
    const body = `${quote.pill ? `<p>${quote.pill}</p>` : ''}${line ? `<p>${escapeText(line)}</p>` : ''}`
    out += `${html.slice(at, start)}<blockquote ${quote.attrs}>${body}</blockquote>`
    at = end
  }
  return out + html.slice(at)
}

/** Cut to `max` characters, marking the cut with an ellipsis. */
export function truncateWithEllipsis(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max).trimEnd()}…` : s
}


export type ChangeRecord = {
  changeType: string
  oldValue: string | null
  newValue: string | null
  detail: string | null
  /** Chamber an `action_added` change happened in, as the provider's code; missing on older records and summary-level movement. */
  chamber?: string | null
}

// Provider-sourced events with no human action behind them. A day-group of a
// non-prioritized bill surfaces on the default feed only if it contains at least
// one NON-passive (engagement) event that day. Exported so the server-side
// nav-dot signal (api feed route's latestEventAt) stays in lockstep with this
// default-feed filter — otherwise the dot lights for events the feed hides.
//
// The no-priority updates row is passive too: it stands for legislative events,
// so it never lights the dot, and the default feed admits it by its own rule
// (below and in the feed route), not as engagement.
export const PASSIVE_EVENT_TYPES = new Set<FeedEvent['type']>([
  'bill_updated', 'hearing_added', 'hearing_changed', 'hearing_cancelled', 'bill_matched', 'no_priority_updates',
])

/**
 * The type of the feed's one row a day for legislative activity on analyzed
 * bills with no priority (see **No-priority updates row** in CONTEXT.md). A
 * bill-less event: GET /feed resolves which bills it stands for on every read
 * and sends their count, and leaves out a row that resolves to none.
 */
export const NO_PRIORITY_UPDATES = 'no_priority_updates' satisfies FeedEvent['type']

/**
 * The passive events that put a bill in the no-priority updates row: a
 * legislative change to the bill (status, action, text, sponsor, vote) or to
 * one of its hearings. A match is not one: the new-matches row covers it.
 */
export const LEGISLATIVE_EVENT_TYPES: ReadonlyArray<FeedEvent['type']> = [
  'bill_updated', 'hearing_added', 'hearing_changed', 'hearing_cancelled',
]

export function filterPriorityEvents(groups: GroupedBillEvents[]): GroupedBillEvents[] {
  return groups.filter(group =>
    group.billPriority !== null ||
    group.events.some(e => !PASSIVE_EVENT_TYPES.has(e.type)) ||
    // The server sends the row only when it stands for two or more entries
    // (one, after an admin prioritizes from it in place, until the next load).
    group.events.some(e => e.type === NO_PRIORITY_UPDATES && Number(e.metadata.count) > 0) ||
    // A row of one: the server sends that bill's updates as its card instead.
    group.events.some(e => e.noPriorityCard === true)
  )
}

export function formatBillUpdateDetail(record: ChangeRecord): string {
  switch (record.changeType) {
    case 'status_change':
      return `Status: ${record.oldValue ?? '?'} → ${record.newValue ?? '?'}`
    case 'action_added':
      if (!record.newValue) return 'New action'
      return record.chamber ? `${chamberLabel(record.chamber)} action: ${record.newValue}` : `Action: ${record.newValue}`
    case 'text_added':
      return record.detail ? `New text: ${record.detail}` : 'New text version'
    case 'amendment_added':
      return record.detail ? `Amendment added: ${record.detail}` : 'Amendment added'
    case 'supplement_added':
      return record.detail ? `Document added: ${record.detail}` : 'Document added'
    case 'sponsor_added':
      return record.newValue ? `Sponsor added: ${record.newValue}` : 'Sponsor added'
    case 'sponsor_removed':
      return record.oldValue ? `Sponsor removed: ${record.oldValue}` : 'Sponsor removed'
    case 'vote_added':
      return record.detail ? `Vote: ${record.detail}` : 'Vote recorded'
    case 'title_changed':
      return 'Title updated'
    case 'description_changed':
      return 'Description updated'
    case 'hearing_added':
      return record.newValue ? `Hearing scheduled: ${record.newValue}` : 'Hearing scheduled'
    case 'hearing_changed':
      return record.newValue ? `Hearing updated: ${record.newValue}` : 'Hearing updated'
    case 'hearing_cancelled':
      return record.newValue ? `Hearing cancelled: ${record.newValue}` : 'Hearing cancelled'
    default:
      return 'Bill updated'
  }
}

