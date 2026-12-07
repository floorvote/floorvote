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
