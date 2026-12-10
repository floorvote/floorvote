import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The bill page's Amendments, Actions, Hearings, and Documents lists are column
// layouts set inline. On a phone the columns leave the content a sliver of the
// width, or push it off the card. mobile.css stacks each row instead: date, bill
// badge, and chip on one line, the content below at full width. jsdom applies no
// media queries, so this reads the stylesheet and the markup's class names.
const css = readFileSync(join(__dirname, 'mobile.css'), 'utf8')
const billDetail = readFileSync(join(__dirname, '../pages/BillDetail.tsx'), 'utf8')

/** The body of the one top-level @media block whose rules mention `selector`. */
function mediaBlockWith(selector: string): { query: string; body: string } {
  // Anchored to a line start: a comment in the stylesheet mentions @media mid-sentence.
  const re = /^@media([^{]*)\{/gm
  let match: RegExpExecArray | null
  while ((match = re.exec(css))) {
    let depth = 1
    let i = re.lastIndex
    while (depth > 0 && i < css.length) {
      if (css[i] === '{') depth++
      else if (css[i] === '}') depth--
      i++
    }
    const body = css.slice(re.lastIndex, i - 1)
    if (body.includes(selector)) return { query: match[1].trim(), body }
  }
  throw new Error(`no @media block styles ${selector}`)
}

/** The declarations of the rule for exactly `selector` in `body`. */
function rule(body: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const found = new RegExp(`(?:^|[}\\s,])${escaped}\\s*\\{([^}]*)\\}`).exec(body)
  if (!found) throw new Error(`no rule for ${selector}`)
  return found[1]
}

describe('bill detail lists on a phone', () => {
  it('stacks rows only at phone width', () => {
    expect(mediaBlockWith('.tabular-row').query).toBe('(max-width: 620px)')
    expect(mediaBlockWith('.amendment-row').query).toBe('(max-width: 620px)')
  })

  it('turns a tabular row from a grid into a wrapping line', () => {
    const decls = rule(mediaBlockWith('.tabular-row').body, '.tabular-row')
    // !important: the grid is an inline style.
    expect(decls).toMatch(/display:\s*flex\s*!important/)
    expect(decls).toMatch(/flex-wrap:\s*wrap/)
  })

  it('gives the content its own full-width line', () => {
    const { body } = mediaBlockWith('.tabular-row')
    expect(rule(body, '.tabular-row-content')).toMatch(/flex-basis:\s*100%/)
    expect(rule(body, '.amendment-row > a')).toMatch(/flex-basis:\s*100%/)
  })

  it('drops an empty badge or chip cell, which would otherwise leave a gap in the line', () => {
    const { body } = mediaBlockWith('.tabular-row')
    expect(rule(body, '.tabular-row-badge:empty')).toMatch(/display:\s*none\s*!important/)
    expect(rule(body, '.tabular-row-chip:empty')).toMatch(/display:\s*none\s*!important/)
    expect(rule(body, '.amendment-row-badge:empty')).toMatch(/display:\s*none\s*!important/)
  })

  it('lets a badge take its own width, not the column width the desktop alignment needs', () => {
    const { body } = mediaBlockWith('.tabular-row')
    expect(rule(body, '.amendment-row-badge')).toMatch(/width:\s*auto\s*!important/)
  })

  it('releases the amendment date from its desktop column width', () => {
    expect(rule(mediaBlockWith('.amendment-row').body, '.amendment-row-date')).toMatch(/min-width:\s*0\s*!important/)
  })

  it('has the amendment row markup carry the class names the stylesheet targets', () => {
    expect(billDetail).toMatch(/data-testid="amendment-row" className="amendment-row"/)
    expect(billDetail).toMatch(/className="amendment-row-date"/)
    expect(billDetail).toMatch(/data-testid="amendment-badge" className="amendment-row-badge"/)
  })
})

// The header's chip strip, the AI summary's heading, and a comment's heading are
// each one desktop line. At phone width mobile.css re-flows them into short rows
// by class name. The markup's own order is unchanged, so a screen reader and the
// desktop layout read as before.
describe('bill header chips on a phone', () => {
  const body = () => mediaBlockWith('.bill-header-strip').body

  it('re-flows only at phone width', () => {
    expect(mediaBlockWith('.bill-header-strip').query).toBe('(max-width: 620px)')
  })

  it('hides the row breaks on desktop and gives each a full line on a phone', () => {
    // The base rule sits outside every @media block.
    expect(css.replace(/^@media[^{]*\{[\s\S]*?^\}/gm, '')).toMatch(/\.bill-header-break\s*\{[^}]*display:\s*none/)
    const decls = rule(body(), '.bill-header-break')
    expect(decls).toMatch(/display:\s*block/)
    expect(decls).toMatch(/flex-basis:\s*100%/)
  })

  it('orders the rows: bill and status with the menu, then session and updated, then priority', () => {
    const order = (selector: string) => Number(/order:\s*(\d+)/.exec(rule(body(), selector))?.[1])
    expect(order('.bill-header-actions')).toBeLessThan(order('.bill-header-break-1'))
    expect(order('.bill-header-break-1')).toBeLessThan(order('.bill-header-meta'))
    expect(order('.bill-header-meta')).toBeLessThan(order('.bill-header-break-2'))
    expect(order('.bill-header-break-2')).toBeLessThan(order('.bill-header-priority-slot'))
  })

  it('pushes the menu to the right end of the first row', () => {
    expect(rule(body(), '.bill-header-actions')).toMatch(/margin-left:\s*auto/)
  })

  it('dissolves the desktop right-hand cluster so its parts can take their own rows', () => {
    expect(rule(body(), '.bill-header-right')).toMatch(/display:\s*contents\s*!important/)
  })

  it('sets "Set by" beside the priority control, in the flow, where it cannot overlap the next row', () => {
    expect(rule(body(), '.bill-header-priority')).toMatch(/flex-direction:\s*row\s*!important/)
    const meta = rule(body(), '.bill-header-priority-meta')
    expect(meta).toMatch(/position:\s*static\s*!important/)
    expect(meta).toMatch(/white-space:\s*normal\s*!important/)
  })

  it('drops the extra bottom margin that made room for the floating "Set by" line', () => {
    expect(rule(body(), '.bill-header-strip')).toMatch(/margin-bottom:\s*\d+px\s*!important/)
  })
})

describe('AI summary heading on a phone', () => {
  const body = () => mediaBlockWith('.ai-summary-header').body

  it('re-flows only at phone width', () => {
    expect(mediaBlockWith('.ai-summary-header').query).toBe('(max-width: 620px)')
  })

  it('lets the heading wrap, with the relevance score at the right of the first row', () => {
    expect(rule(body(), '.ai-summary-header')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(body(), '.ai-summary-header-left')).toMatch(/display:\s*contents\s*!important/)
    expect(rule(body(), '.ai-summary-header-right')).toMatch(/margin-left:\s*auto/)
  })

  it('gives "based on" and its chips the second row, whole', () => {
    const decls = rule(body(), '.ai-summary-based-on')
    expect(decls).toMatch(/display:\s*flex\s*!important/)
    expect(decls).toMatch(/flex-basis:\s*100%/)
    expect(decls).toMatch(/order:\s*2/)
  })

  it('keeps a text-version chip on one line and drops the separator dot', () => {
    expect(rule(body(), '.ai-summary-based-on button')).toMatch(/white-space:\s*nowrap/)
    expect(rule(body(), '.ai-summary-dot')).toMatch(/display:\s*none/)
  })

  it('shows the short relevance label on a phone and the full one everywhere else', () => {
    expect(css.replace(/^@media[^{]*\{[\s\S]*?^\}/gm, '')).toMatch(/\.relevance-label-short\s*\{[^}]*display:\s*none/)
    expect(rule(body(), '.relevance-label-short')).toMatch(/display:\s*inline/)
    expect(rule(body(), '.relevance-label-full')).toMatch(/display:\s*none/)
  })
})

describe('comment heading on a phone', () => {
  const body = () => mediaBlockWith('.comment-header').body

  it('re-flows only at phone width', () => {
    expect(mediaBlockWith('.comment-header').query).toBe('(max-width: 620px)')
  })

  it('puts the name and title on one line and the bill, date, and actions on the next', () => {
    expect(rule(body(), '.comment-header')).toMatch(/flex-wrap:\s*wrap/)
    expect(rule(body(), '.comment-header-left')).toMatch(/flex-basis:\s*100%/)
    expect(rule(body(), '.comment-header-right')).toMatch(/flex-basis:\s*100%/)
  })

  it('never breaks a date across lines', () => {
    expect(rule(body(), '.comment-header-date')).toMatch(/white-space:\s*nowrap/)
  })

  it('sends Edit and Delete to the right end of the second line', () => {
    expect(rule(body(), '.comment-header-right > button:first-of-type')).toMatch(/margin-left:\s*auto/)
  })
})
