import { describe, it, expect } from 'vitest'
import { renderDigestEmail, type NewMatchDigestItem, type ViewDigestSection } from '../../src/lib/digestEmail'
import { RELEVANCE_METER } from '../../../shared/billChipColors'
import { color } from '../../../shared/tokens'

// #1195: each new-bill card in the digest (new matches, and "New in view" cards) shows the bill's relevance
// score as the app's gray chip with a meter, before its amber pill. Seam: renderDigestEmail's HTML.

const APP = 'https://app.example.test'
const item = (n: number, relevanceScore: number | null, over: Partial<NewMatchDigestItem> = {}): NewMatchDigestItem => ({
  billId: `m${n}`, billNumber: `HB ${1000 + n}`, billTitle: `Matched bill ${n}`,
  billState: 'XX', billSession: '2026', relevanceScore, ...over,
})
const renderMatches = (newMatches: NewMatchDigestItem[], extra: Partial<Parameters<typeof renderDigestEmail>[0]> = {}) =>
  renderDigestEmail({ events: [], assocName: 'Test Org', appUrl: APP, newMatches, ...extra })

// One chunk per card, each starting at the card's box-shadow table.
const cardsOf = (html: string) => html.split('box-shadow:0 1px 3px').slice(1)
const meterOf = (chunk: string) => chunk.match(/<table[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/table>/)?.[0] ?? ''
const fillPercent = (chunk: string) => Number(meterOf(chunk).match(/<td[^>]*\bwidth="(\d+)%"/)?.[1])
const text = (s: string) => s.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

describe('digest new-match cards: the relevance chip', () => {
  it('shows "N/10 relevance" on each card, in score order, before its pill', () => {
    const cards = cardsOf(renderMatches([item(1, 5), item(2, 9), item(3, 7)]))
    expect(cards).toHaveLength(3)
    const labels = ['9/10 relevance', '7/10 relevance', '5/10 relevance']
    cards.forEach((chunk, i) => {
      expect(text(chunk)).toContain(labels[i])
      expect(chunk.indexOf(labels[i])).toBeGreaterThan(-1)
      expect(chunk.indexOf(labels[i])).toBeLessThan(chunk.indexOf('New · Set priority'))
    })
  })

  it.each([1, 3, 5, 7, 10])('fills a score of %i to that many tenths of the track', (score) => {
    const [chunk] = cardsOf(renderMatches([item(1, score)]))
    expect(fillPercent(chunk)).toBe(score * 10)
  })

  it('draws the meter from the shared definition: track, stronger border, Honey fill', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    const meter = meterOf(chunk)
    expect(meter).toContain(`background:${RELEVANCE_METER.track}`)
    expect(meter).toContain(`border:1px solid ${RELEVANCE_METER.border}`)
    expect(meter).toContain(`width:${RELEVANCE_METER.width}px`)
    expect(meter).toContain(`height:${RELEVANCE_METER.height}px`)
    expect(meter).toContain(`border-radius:${RELEVANCE_METER.radius}px`)
    expect(meter).toMatch(new RegExp(`<td[^>]*width="60%"[^>]*background:${RELEVANCE_METER.fill}`))
  })

  it('gives the fill a flat right edge', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    const fill = meterOf(chunk).match(/<td[^>]*width="60%"[^>]*>/)?.[0]
    expect(fill).toContain(`background:${RELEVANCE_METER.fill}`)
    expect(fill).not.toContain('border-radius')
  })

  it("matches the app chip: count-chip gray with secondary-gray text, not the amber pill's fill", () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    const start = chunk.indexOf(`background:${color.countChipBg}`)
    const end = chunk.indexOf('6/10 relevance')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const chip = chunk.slice(start, end)
    expect(chip).toContain(`color:${color.textSecondary}`)
    expect(chip).not.toContain(color.bgAmberPriority)
  })

  it('gives the meter Outlook height hints so it cannot grow to a line-height row', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    const meter = meterOf(chunk)
    const inner = RELEVANCE_METER.height - 2
    expect(meter).toContain(`height="${RELEVANCE_METER.height}"`)
    expect(meter.match(/mso-line-height-rule:exactly/g)?.length).toBe(2)
    const cells = [...meter.matchAll(/<td[^>]*>/g)].map(m => m[0])
    expect(cells).toHaveLength(2)
    for (const c of cells) expect(c).toContain(`height="${inner}"`)
  })

  it('builds the meter from table cells, with no inline-block widths', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    const meter = meterOf(chunk)
    expect(meter).toContain('<td')
    expect(meter).not.toContain('inline-block')
    expect(meter).not.toContain('<span')
  })

  it('hides the meter from assistive technology and keeps the score as text', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 6)]))
    expect(meterOf(chunk)).toContain('aria-hidden="true"')
    expect(text(meterOf(chunk)).replace(/&nbsp;/g, '').trim()).toBe('')
    expect(text(chunk)).toContain('6/10 relevance')
  })

  it('renders no chip, and no meter, for a bill with no score', () => {
    const [chunk] = cardsOf(renderMatches([item(1, null)]))
    expect(chunk).toContain('Matched bill 1')
    expect(text(chunk)).not.toContain('relevance')
    expect(meterOf(chunk)).toBe('')
    expect(chunk).toContain('New · Set priority')
  })

  it('shows the chip on a member copy, which keeps its plain "New match" label', () => {
    const [chunk] = cardsOf(renderMatches([item(1, 8)], { forMember: true }))
    expect(text(chunk)).toContain('8/10 relevance')
    expect(chunk.indexOf('8/10 relevance')).toBeLessThan(chunk.indexOf('New match'))
    expect(chunk).not.toContain('Set priority')
    expect(fillPercent(chunk)).toBe(80)
  })

  it("shows a companion group's card its highest-scoring member's score", () => {
    const html = renderMatches([
      item(1, 4, { billGroupKey: 'g1' }), item(2, 9, { billGroupKey: 'g1' }), item(3, 6, { billGroupKey: 'g1' }),
    ])
    const cards = cardsOf(html)
    expect(cards).toHaveLength(1)
    expect(text(cards[0])).toContain('9/10 relevance')
    expect(text(cards[0])).not.toContain('4/10 relevance')
    expect(fillPercent(cards[0])).toBe(90)
  })

  it('with more than 10 matches, lists the top 10 by score in the same order, each with its chip', () => {
    const items = Array.from({ length: 12 }, (_, i) => item(i + 1, (i % 10) + 1))
    const html = renderMatches(items)
    const cards = cardsOf(html)
    expect(cards).toHaveLength(10)
    const listed = cards.map(c => Number(c.match(/XX HB (\d{4})</)?.[1]) - 1000)
    // Scores: m1..m10 = 1..10, m11 = 1, m12 = 2. Top 10 by score, ties in input order.
    expect(listed).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 12])
    cards.forEach(c => expect(text(c)).toMatch(/\d+\/10 relevance/))
    expect(html).toContain('See all 12 new matches')
  })

  it('keeps unscored matches last, after every scored card', () => {
    const cards = cardsOf(renderMatches([item(1, null), item(2, 3), item(3, 8)]))
    expect(cards.map(c => c.match(/XX HB (\d{4})</)?.[1])).toEqual(['1003', '1002', '1001'])
  })
})

describe('digest "New in view" cards: the relevance chip', () => {
  const view = (newBills: NewMatchDigestItem[]): ViewDigestSection =>
    ({ viewId: 'v1', name: 'Roads', slug: 'roads', events: [], newBills })
  const renderView = (newBills: NewMatchDigestItem[]) =>
    renderDigestEmail({ events: [], views: [view(newBills)], assocName: 'Test Org', appUrl: APP })

  it('shows the chip before the "New in view" label', () => {
    const [chunk] = cardsOf(renderView([item(1, 7)]))
    expect(text(chunk)).toContain('7/10 relevance')
    expect(chunk.indexOf('7/10 relevance')).toBeLessThan(chunk.indexOf('New in view'))
    expect(fillPercent(chunk)).toBe(70)
  })

  it('shows no chip for an unscored bill, and keeps the order highest score first', () => {
    const cards = cardsOf(renderView([item(1, null), item(2, 4), item(3, 9)]))
    expect(cards.map(c => c.match(/XX HB (\d{4})</)?.[1])).toEqual(['1003', '1002', '1001'])
    expect(text(cards[0])).toContain('9/10 relevance')
    expect(text(cards[1])).toContain('4/10 relevance')
    expect(text(cards[2])).not.toContain('relevance')
  })
})
