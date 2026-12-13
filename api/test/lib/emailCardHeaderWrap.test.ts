import { describe, it, expect } from 'vitest'
import { renderBillCardOpen } from '../../src/lib/emailBillCard'
import { renderEmailShell } from '../../src/lib/emailShell'
import { renderDigestEmail, type NewMatchDigestItem } from '../../src/lib/digestEmail'
import type { BillCardModel } from '../../../shared/billCardModel'

// The card header holds the bill badge (left) and the relevance chip + pill (right). On a phone the chips must not
// crush the badge: the badge never wraps inside itself, and a narrow-screen media query stacks the chips below it.
// Outlook ignores the query and keeps one row. Seam: renderBillCardOpen / renderEmailShell / renderDigestEmail HTML.

const model: BillCardModel = {
  billNumber: 'HB1469', state: 'RI', sessionSlug: null, title: 'Sample Act', summary: null, priority: null, rows: [],
}
const open = (over: Partial<Parameters<typeof renderBillCardOpen>[0]> = {}) =>
  renderBillCardOpen({ model, billHref: 'https://x.test/RI/2026/HB1469', appUrl: 'https://x.test', chip: { label: 'New · Set priority', bg: '#e8a33d', text: '#000' }, relevanceScore: 8, ...over })
const spans = (html: string) => html.match(/<span[^>]*>/g) ?? []
const badgeSpans = (html: string) => spans(html).filter(s => s.includes('letter-spacing:0.02em'))

describe('card header: badge never wraps inside itself', () => {
  it('puts white-space:nowrap on the bill badge', () => {
    const [badge] = badgeSpans(open())
    expect(badge).toContain('white-space:nowrap')
  })
  it('puts nowrap on every companion badge, and renders all of them', () => {
    const html = open({ otherBadges: [
      { text: 'RI SB 22', href: 'https://x.test/b' }, { text: 'VT HB 7', href: 'https://x.test/c' }, { text: 'VT SB 9', href: 'https://x.test/d' },
    ] })
    const badges = badgeSpans(html)
    expect(badges).toHaveLength(4)
    badges.forEach(b => expect(b).toContain('white-space:nowrap'))
    for (const t of ['RI HB1469', 'RI SB 22', 'VT HB 7', 'VT SB 9']) expect(html).toContain(t)
  })
  it('keeps the relevance text and the pill from wrapping internally', () => {
    const html = open()
    expect(html).toMatch(/white-space:nowrap;">8\/10 relevance</)
    expect(html).toMatch(/white-space:nowrap;">New · Set priority</)
  })
})

describe('card header: chips can drop below the badge on a narrow screen', () => {
  it('marks the badge cell and the chip cell with classes the shell media query targets', () => {
    const html = open()
    expect(html).toMatch(/<td[^>]*class="fv-card-badges"/)
    expect(html).toMatch(/<td[^>]*class="fv-card-chips"/)
    expect(html).toMatch(/<table[^>]*class="fv-card-chip-group"/)
  })
  it('still right-aligns the chips on a wide screen (one row, chips right)', () => {
    const html = open()
    expect(html).toMatch(/<td[^>]*class="fv-card-chips"[^>]*align="right"|<td[^>]*align="right"[^>]*class="fv-card-chips"/)
    expect(html).toMatch(/<td[^>]*align="left"[^>]*class="fv-card-badges"|<td[^>]*class="fv-card-badges"[^>]*align="left"/)
    expect(html).toMatch(/<table[^>]*class="fv-card-chip-group"[^>]*align="right"/)
  })
  it('keeps the chip group in a card with no relevance score', () => {
    const html = open({ relevanceScore: null })
    expect(html).toMatch(/<td[^>]*class="fv-card-chips"/)
  })
  it('renders the badge alone, with no empty chip cell, when there is no chip, priority, or score', () => {
    const html = renderBillCardOpen({ model, billHref: 'https://x.test/RI/2026/HB1469', appUrl: 'https://x.test' })
    expect(badgeSpans(html)).toHaveLength(1)
    expect(html).toMatch(/<td[^>]*class="fv-card-badges"/)
    expect(html).not.toContain('fv-card-chips')
    expect(html).not.toContain('fv-card-chip-group')
  })
  it('the shell carries a narrow-screen query that stacks the cells and left-aligns the chips', () => {
    const shell = renderEmailShell({ instanceName: 'Test Org', signalHtml: 's', bodyHtml: '', footerHtml: '' })
    const css = shell.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? ''
    expect(css).toMatch(/@media[^{]*max-width:\s*480px/)
    expect(css).toMatch(/\.fv-card-badges[^}]*display:block\s*!important/)
    expect(css).toMatch(/\.fv-card-chips[^}]*display:block\s*!important/)
    expect(css).toMatch(/\.fv-card-chips[^}]*text-align:left\s*!important/)
    expect(css).toMatch(/\.fv-card-chip-group[^}]*float:none\s*!important/)
  })
  it('the media query lives in <head>, before the body', () => {
    const shell = renderEmailShell({ instanceName: 'Test Org', signalHtml: 's', bodyHtml: '', footerHtml: '' })
    expect(shell.indexOf('<style>')).toBeGreaterThan(shell.indexOf('<head>'))
    expect(shell.indexOf('<style>')).toBeLessThan(shell.indexOf('<body'))
  })
})

describe('digest new-bill card end to end', () => {
  it('renders the nowrap badge and the wrappable chip group in a digest', () => {
    const it1: NewMatchDigestItem = { billId: 'm1', billNumber: 'HB1469', billTitle: 'Sample Act', billState: 'RI', billSession: '2026', relevanceScore: 8 }
    const html = renderDigestEmail({ events: [], assocName: 'Test Org', appUrl: 'https://app.example.test', newMatches: [it1] })
    expect(badgeSpans(html)[0]).toContain('white-space:nowrap')
    expect(html).toContain('fv-card-chip-group')
    expect(html).toContain('@media')
    expect(html).toContain('8/10 relevance')
  })
})
