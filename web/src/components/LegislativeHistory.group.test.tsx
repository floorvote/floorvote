import { describe, it, expect } from 'vitest'
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { ConfigContext } from '../context/ConfigContext'
import type { AppConfig } from '../context/ConfigContext'
import userEvent from '@testing-library/user-event'
import { badgeColumnWidth, tabularRowGrid } from './TabularRow'
import { LegislativeHistory, groupActionRowCount } from './LegislativeHistory'
import type { GroupAction, GroupActionSource } from '../../../shared/companionGroups'

const act = (billId: string, billNumber: string, date: string | null, action: string, chamber?: string): GroupAction =>
  ({ billId, billNumber, date, action, ...(chamber ? { chamber } : {}) })

const sources: GroupActionSource[] = [
  { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
  { billId: 'b', billNumber: 'SB 2', lastAction: 'Read first time', lastActionDate: '2026-03-01' },
]

const own = [{ date: '2026-02-01', action: 'Introduced', chamber: 'A' }]
const base = { entries: own, votes: [], lastAction: 'Read first time', lastActionDate: '2026-03-01', defaultOpen: true, hideHeader: true }

const pair: GroupAction[] = [
  act('b', 'SB 2', '2026-03-01', 'Read first time', 'S'),
  act('a', 'AB 1', '2026-02-01', 'Introduced', 'A'),
]

const render = (ui: React.ReactElement) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>)
const groupBills = [
  { billId: 'a', billNumber: 'AB 1', state: 'WI', sessionSlug: '2025', status: '' },
  { billId: 'b', billNumber: 'SB 2', state: 'WI', sessionSlug: '2025', status: '' },
]
const rowTexts = () => screen.getAllByTestId('tabular-row').map(r => r.textContent ?? '')

describe('LegislativeHistory across a companion group', () => {
  it('badges only a companion’s rows: the page’s own bill’s row keeps an empty badge cell', () => {
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} groupBills={groupBills} />)
    const cells = screen.getAllByTestId('tabular-row-badge')
    expect(cells.map(b => within(b).queryAllByRole('link').map(l => l.textContent))).toEqual([['SB 2'], []])
    expect(cells[1]).toBeEmptyDOMElement()
    expect(within(cells[0]).getByRole('link', { name: 'SB 2' })).toHaveAttribute('href', '/WI/2025/SB 2')
    expect(within(cells[1]).queryByRole('link')).toBeNull()
  })

  it('says what was done on the companion, at once on hover and on focus', () => {
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} groupBills={groupBills} />)
    const sentence = 'This action was taken on SB 2, a companion bill in this group.'
    const badge = screen.getByRole('link', { name: 'SB 2' })
    const shown = () => screen.queryAllByText(sentence).filter(el => el.getAttribute('aria-hidden') === 'true')
    expect(shown()).toHaveLength(0)
    fireEvent.pointerEnter(badge.parentElement!, { pointerType: 'mouse' })
    expect(shown()).toHaveLength(1)
    fireEvent.pointerLeave(badge.parentElement!)
    expect(shown()).toHaveLength(0)
    fireEvent.focus(badge)
    expect(shown()).toHaveLength(1)
  })

  it('shows the state before a companion’s number on a multi-state instance', () => {
    rtlRender(
      <ConfigContext.Provider value={{ config: { states: ['WI', 'NJ'] } as AppConfig, multiState: true, loading: false }}>
        <MemoryRouter><LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} groupBills={groupBills} /></MemoryRouter>
      </ConfigContext.Provider>,
    )
    expect(screen.getByRole('link')).toHaveTextContent('WI SB 2')
  })

  it('badges a summary-level companion’s synthetic row, and not the page’s own', () => {
    const lag: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-05-01' },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-05-02' },
    ]
    render(<LegislativeHistory {...base} lastAction="Introduced" lastActionDate="2026-05-01" group={{ pageBillId: 'a', actions: [act('a', 'AB 1', '2026-05-01', 'Introduced')], sources: lag }} groupBills={groupBills} />)
    const row = screen.getAllByTestId('tabular-row').find(r => r.textContent?.includes('Passed Senate'))!
    expect(within(row).getByRole('link', { name: 'SB 2' })).toBeInTheDocument()
    expect(screen.getAllByRole('link')).toHaveLength(1)
  })

  it('renders no badge column for an ungrouped bill', () => {
    render(<LegislativeHistory {...base} />)
    expect(screen.queryAllByTestId('tabular-row-badge')).toHaveLength(0)
    expect(screen.getByText('Introduced')).toBeInTheDocument()
  })

  const chamberBubble = (text: string) => screen.queryAllByText(text).filter(el => el.getAttribute('aria-hidden') === 'true')

  it('shows "<Chamber> action" at once on hovering an action row’s chamber chip, grouped or not', () => {
    const { unmount } = render(<LegislativeHistory {...base} />)
    expect(chamberBubble('Assembly action')).toHaveLength(0)
    fireEvent.pointerEnter(screen.getByText('Assembly').parentElement!, { pointerType: 'mouse' })
    expect(chamberBubble('Assembly action')).toHaveLength(1)
    fireEvent.pointerLeave(screen.getByText('Assembly').parentElement!)
    expect(chamberBubble('Assembly action')).toHaveLength(0)
    unmount()
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} />)
    fireEvent.pointerEnter(screen.getByText('Senate').parentElement!, { pointerType: 'mouse' })
    expect(chamberBubble('Senate action')).toHaveLength(1)
  })

  it('does not put the chamber chip in the tab order, and gives a screen reader "<Chamber> action"', async () => {
    const user = userEvent.setup()
    render(<LegislativeHistory {...base} entries={[{ date: '2026-02-01', action: 'Introduced', chamber: 'S' }]} />)
    expect(screen.queryByRole('button')).toBeNull()
    await user.tab()
    expect(document.body).toHaveFocus()
    expect(screen.getByText('Senate').closest('[tabindex]')).toBeNull()
    expect(screen.getByText('Senate').parentElement).toHaveTextContent('Senate action')
  })

  it('hides the screen-reader suffix visually and leaves roll-call chips without it', () => {
    const { container } = render(<LegislativeHistory {...base} entries={[]} votes={[{ date: '2026-01-01', chamber: 'S', desc: 'Passage', yea: 1, nay: 0, nv: 0, absent: 0, passed: 1 }]} />)
    expect(container.textContent).not.toContain('Senate action')
  })

  it('leaves no native title on the chamber chip', () => {
    const { container } = render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} />)
    expect(container.querySelector('[title$=" action"]')).toBeNull()
    expect(screen.getByText('Assembly')).not.toHaveAttribute('title')
  })

  it('renders no chip, and no tooltip, for an action with no chamber', () => {
    render(<LegislativeHistory {...base} entries={[{ date: '2026-02-01', action: 'Introduced' }]} lastAction="Introduced" lastActionDate="2026-02-01" />)
    expect(screen.queryByTitle(/ action$/)).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('gives a roll call’s chamber chip no tooltip and no title', () => {
    render(<LegislativeHistory {...base} entries={[]} votes={[{ date: '2026-01-01', chamber: 'S', desc: 'Passage', yea: 1, nay: 0, nv: 0, absent: 0, passed: 1 }]} />)
    expect(screen.getByText('Senate')).not.toHaveAttribute('title')
    expect(screen.queryByRole('button')).toBeNull()
    fireEvent.pointerEnter(screen.getByText('Senate').parentElement!, { pointerType: 'mouse' })
    expect(chamberBubble('Senate action')).toHaveLength(0)
  })

  it('sizes every row’s badge column to the group’s longest bill number, the same on each row', () => {
    const long: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
      { billId: 'b', billNumber: 'HB11143', lastAction: 'Read first time', lastActionDate: '2026-03-01' },
    ]
    const templates = () => screen.getAllByTestId('tabular-row').map(r => r.style.gridTemplateColumns)
    const { unmount } = render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} />)
    const short = templates()
    expect(new Set(short).size).toBe(1)
    unmount()
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources: long }} />)
    const wide = templates()
    expect(new Set(wide).size).toBe(1)
    expect(wide[0]).not.toBe(short[0])
    expect(wide[0]).toBe(tabularRowGrid(badgeColumnWidth(['AB 1', 'HB11143'])))
  })

  it('takes the page’s badge width when the caller passes one, so it matches the page’s other lists', () => {
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} badgeWidth="11ch" />)
    expect(new Set(screen.getAllByTestId('tabular-row').map(r => r.style.gridTemplateColumns))).toEqual(new Set([tabularRowGrid('11ch')]))
  })

  it('sizes the badge column for the state prefix on a multi-state instance', () => {
    const grids = (multiState: boolean) => {
      const { unmount } = rtlRender(
        <ConfigContext.Provider value={{ config: { states: ['WI', 'NJ'] } as AppConfig, multiState, loading: false }}>
          <MemoryRouter><LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} groupBills={groupBills} /></MemoryRouter>
        </ConfigContext.Provider>,
      )
      const t = screen.getAllByTestId('tabular-row').map(r => r.style.gridTemplateColumns)
      unmount()
      return t
    }
    expect(new Set(grids(true))).toEqual(new Set([tabularRowGrid(badgeColumnWidth(['AB 1', 'SB 2'], true))]))
    expect(new Set(grids(false))).toEqual(new Set([tabularRowGrid(badgeColumnWidth(['AB 1', 'SB 2']))]))
    expect(grids(true)[0]).not.toBe(grids(false)[0])
  })

  it('lays a grouped row out as date, badge, chip, content', () => {
    render(<LegislativeHistory {...base} group={{ pageBillId: 'a', actions: pair, sources }} />)
    const row = screen.getAllByTestId('tabular-row')[0]
    expect(row.children[1]).toHaveAttribute('data-testid', 'tabular-row-badge')
    expect(row.children[2]).toHaveTextContent('Senate')
  })

  it('keeps the shared-date order the page was sent: own bill first, each bill’s own order', () => {
    const actions = [
      act('a', 'AB 1', '2026-05-01', 'a-first'), act('a', 'AB 1', '2026-05-01', 'a-second'),
      act('b', 'SB 2', '2026-05-01', 'b-first'), act('b', 'SB 2', '2026-05-01', 'b-second'),
    ]
    render(<LegislativeHistory {...base} entries={[]} lastAction="a-first" lastActionDate="2026-05-01" group={{ pageBillId: 'a', actions, sources }} />)
    const order = rowTexts().map(t => ['a-first', 'a-second', 'b-first', 'b-second'].find(x => t.includes(x)))
    expect(order).toEqual(['a-first', 'a-second', 'b-first', 'b-second'])
  })

  it('gives a roll call of the page’s own bill an empty badge cell, and a companion’s action on the same date its badge', () => {
    const actions = [act('b', 'SB 2', '2026-04-16', 'Companion floor action', 'S'), act('a', 'AB 1', '2026-02-01', 'Introduced')]
    const vote = { date: '2026-04-16', chamber: 'A', desc: 'Passage', yea: 10, nay: 2, nv: 0, absent: 0, passed: 1 }
    render(<LegislativeHistory {...base} votes={[vote]} lastAction="Introduced" lastActionDate="2026-02-01" group={{ pageBillId: 'a', actions, sources }} />)
    const rows = screen.getAllByTestId('tabular-row')
    const voteRow = rows.find(r => r.textContent?.includes('Passage'))!
    const companionRow = rows.find(r => r.textContent?.includes('Companion floor action'))!
    expect(voteRow.querySelector('[data-testid="tabular-row-badge"]')).toBeEmptyDOMElement()
    expect(companionRow.querySelector('[data-testid="tabular-row-badge"]')).toHaveTextContent('SB 2')
    expect(companionRow.textContent).not.toMatch(/Yea/)
  })

  it('shows a summary-level companion’s stored last action and a notice naming that bill', () => {
    const lag: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-04-01' },
    ]
    const actions = [
      act('b', 'SB 2', '2026-01-10', 'Filed'),
      act('a', 'AB 1', '2026-02-01', 'Introduced'),
    ]
    render(<LegislativeHistory {...base} lastAction="Introduced" lastActionDate="2026-02-01" group={{ pageBillId: 'a', actions, sources: lag }} />)
    expect(screen.getByText('Passed Senate')).toBeInTheDocument()
    const notice = screen.getByText(/may not be shown/)
    expect(notice).toHaveTextContent('SB 2')
    expect(notice).not.toHaveTextContent('AB 1')
    expect(screen.getAllByText(/may not be shown/)).toHaveLength(1)
  })

  it('shows the group’s actions even when the page’s own bill has none', () => {
    render(<LegislativeHistory {...base} entries={[]} lastAction={null} lastActionDate={null} group={{ pageBillId: 'a', actions: [act('b', 'SB 2', '2026-03-01', 'Read first time')], sources: [
      { billId: 'a', billNumber: 'AB 1', lastAction: null, lastActionDate: null },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Read first time', lastActionDate: '2026-03-01' },
    ] }} />)
    expect(screen.getByText('Read first time')).toBeInTheDocument()
  })

  it('renders an undated action last without breaking the others', () => {
    const actions = [act('a', 'AB 1', '2026-02-01', 'dated'), act('b', 'SB 2', null, 'undated')]
    const quiet = sources.map(s => ({ ...s, lastAction: null, lastActionDate: null }))
    render(<LegislativeHistory {...base} entries={[]} lastAction="dated" lastActionDate="2026-02-01" group={{ pageBillId: 'a', actions, sources: quiet }} />)
    const texts = rowTexts()
    expect(texts[0]).toContain('dated')
    expect(texts[texts.length - 1]).toContain('undated')
  })

  it('leaves the ungrouped summary-level notice as it was', () => {
    render(<LegislativeHistory {...base} entries={[{ date: '2026-01-01', action: 'Filed' }]} lastAction="Passed" lastActionDate="2026-04-01" />)
    expect(screen.getByText('some actions between these dates may not be shown')).toBeInTheDocument()
  })

  it('ranks a companion\u2019s summary-level row after the page bill\u2019s own rows on a shared date', () => {
    const lag: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: 'own action', lastActionDate: '2026-05-01' },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-05-01' },
    ]
    const actions = [act('a', 'AB 1', '2026-05-01', 'own action'), act('b', 'SB 2', '2026-01-10', 'Filed')]
    render(<LegislativeHistory {...base} lastAction="own action" lastActionDate="2026-05-01" group={{ pageBillId: 'a', actions, sources: lag }} />)
    const texts = rowTexts()
    expect(texts[0]).toContain('own action')
    expect(texts[1]).toContain('Passed Senate')
  })

  it('shows the panel from a summary-level companion\u2019s stored last action alone', () => {
    const only: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: null, lastActionDate: null },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-04-01' },
    ]
    render(<LegislativeHistory {...base} entries={[]} lastAction={null} lastActionDate={null} group={{ pageBillId: 'a', actions: [], sources: only }} />)
    expect(screen.getByText('Passed Senate')).toBeInTheDocument()
  })

  it('counts the same rows it renders', () => {
    const lag: GroupActionSource[] = [
      { billId: 'a', billNumber: 'AB 1', lastAction: 'Introduced', lastActionDate: '2026-02-01' },
      { billId: 'b', billNumber: 'SB 2', lastAction: 'Passed Senate', lastActionDate: '2026-04-01' },
    ]
    const group = { pageBillId: 'a', actions: [act('a', 'AB 1', '2026-02-01', 'Introduced')], sources: lag }
    expect(groupActionRowCount(group)).toBe(2)
    render(<LegislativeHistory {...base} group={group} />)
    expect(screen.getAllByTestId('tabular-row')).toHaveLength(2)
  })

  it('renders nothing when the only stored last action is a companion’s and has no date', () => {
    const { container } = render(<LegislativeHistory entries={[]} votes={[]} lastAction={null} lastActionDate={null} defaultOpen hideHeader
      group={{ pageBillId: 'a', actions: [], sources: [
        { billId: 'a', billNumber: 'AB 1', lastAction: null, lastActionDate: null },
        { billId: 'b', billNumber: 'SB 2', lastAction: 'Referred to committee', lastActionDate: null },
      ] }} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders a companion’s roll call with its own badge, after the page’s roll call on a shared date', () => {
    const vote = (desc: string, billId?: string, billNumber?: string) => ({ date: '2026-03-01', chamber: 'S', desc, yea: 2, nay: 1, nv: 0, absent: 0, passed: 1, ...(billId ? { billId, billNumber } : {}) })
    render(<LegislativeHistory {...base} votes={[vote('Page motion')]}
      group={{ pageBillId: 'a', actions: pair, sources, votes: [vote('Companion motion', 'b', 'SB 2')] as never }} />)
    const rows = rowTexts()
    expect(rows[0]).toContain('Read first time')
    expect(rows[1]).toContain('Page motion')
    expect(rows[1]).not.toContain('AB 1')
    expect(rows[2]).toContain('Companion motion')
    expect(rows[2]).toContain('SB 2')
    const cells = screen.getAllByTestId('tabular-row-badge')
    expect(cells[1]).toBeEmptyDOMElement()
    expect(within(cells[2]).getByRole('link', { name: 'SB 2' })).toBeInTheDocument()
    expect(groupActionRowCount({ pageBillId: 'a', actions: pair, sources, votes: [vote('x', 'b', 'SB 2')] as never })).toBe(2)
  })

  it('says a companion’s roll call was on that bill, on hover', () => {
    const vote = { date: '2026-03-01', chamber: 'S', desc: 'Companion motion', yea: 2, nay: 1, nv: 0, absent: 0, passed: 1, billId: 'b', billNumber: 'SB 2' }
    render(<LegislativeHistory {...base} votes={[]} group={{ pageBillId: 'a', actions: pair, sources, votes: [vote] as never }} groupBills={groupBills} />)
    const badge = within(screen.getAllByTestId('tabular-row').find(r => r.textContent?.includes('Companion motion'))!).getByRole('link', { name: 'SB 2' })
    fireEvent.pointerEnter(badge.parentElement!, { pointerType: 'mouse' })
    expect(screen.queryAllByText('This roll call was on SB 2, a companion bill in this group.').filter(el => el.getAttribute('aria-hidden') === 'true')).toHaveLength(1)
  })
})
