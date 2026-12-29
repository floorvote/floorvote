import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { color } from '../../styles/tokens'
import { RelevanceChip } from '../../components/RelevanceChip'
import { SessionChip } from '../../components/SessionChip'
import { StatusChip } from '../../components/StatusChip'
import { LastActionChip } from '../../components/LastActionChip'
import { decodeStatus } from '../../lib/legislativeStatus'
import type { Bill, GroupMember } from './types'

// The split pane's width, resize handle, and columns (#597). The pane is
// rendered on its own, as in BillListPane.test.tsx, with a scripted /bills
// response; the window's width is set per test because the pane's maximum
// follows it.

const hoisted = vi.hoisted(() => ({
  respond: null as null | ((path: string) => unknown),
  multi: false,
}))

vi.mock('../../lib/api', () => ({
  apiFetch: async (path: string) => {
    const out = hoisted.respond ? hoisted.respond(path) : {}
    if (out instanceof Error) throw out
    return out
  },
  ApiError: class ApiError extends Error {},
}))
vi.mock('../../context/ConfigContext', () => ({
  useConfig: () => ({ config: null, multiState: hoisted.multi, loading: false }),
  useMultiState: () => hoisted.multi,
}))
vi.mock('./index', () => ({
  peekBillsListCache: () => null,
  peekCustomFieldDefs: () => [],
}))

import { BillListPane } from './BillListPane'

const STORAGE_KEY = 'billListPaneWidth'

const member = (id: string, billNumber: string, status: string): GroupMember =>
  ({ id, billNumber, state: 'RI', status, sessionSlug: '2026' })

function bill(id: string, billNumber: string, over: Partial<Bill> = {}): Bill {
  return {
    id, billNumber, title: `Title of ${billNumber}`, state: 'RI', status: 'Introduced',
    session: '2026', sessionSlug: '2026', sessionId: null, yearStart: 2026, yearEnd: 2026,
    abstract: null, url: null, stateUrl: null, lastAction: null, lastActionDate: null, tenantSummary: null,
    tags: [], priority: null, matchType: null, isDraft: false, position: null, relevanceScore: null,
    aiProcessedAt: null, newMatchAt: null, triagedAt: null,
    voteCounts: { support: 0, oppose: 0, neutral: 0 }, myVote: null,
    commentCount: 0, hasNote: false, hasComment: false, updatedAt: '2026-01-01 00:00:00',
    customFieldValues: {}, ...over,
  }
}

const FULL = bill('b1', 'HB 1', {
  status: 'Passed', yearStart: 2025, yearEnd: 2026, lastActionDate: '2026-03-04', relevanceScore: 7, priority: 'high',
})
const BARE = bill('b2', 'HB 2', { status: 'Introduced', yearStart: null, yearEnd: null, lastActionDate: null, relevanceScore: null })
const DRAFT = bill('b3', 'HB 3', { isDraft: true, status: 'Draft' })
const GROUP = bill('g1', 'S 5', {
  status: 'Passed',
  group: [member('g1', 'S 5', 'Passed'), member('g2', 'H 5', 'Introduced'), member('g3', 'H 6', 'Referred')],
})

function page(bills: Bill[]) {
  return { bills, pagination: { page: 1, pageSize: 100, total: bills.length, totalPages: 1 } }
}

const realInnerWidth = window.innerWidth
function setWindow(width: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width })
  act(() => { window.dispatchEvent(new Event('resize')) })
}

function renderPane(path = '/RI/2026/HB%201') {
  return render(<MemoryRouter initialEntries={[path]}><BillListPane /></MemoryRouter>)
}
async function ready() {
  const pane = await screen.findByRole('navigation', { name: 'Bill list' })
  await within(pane).findByText('Title of HB 1')
  return pane
}
const paneEl = () => screen.getByRole('navigation', { name: 'Bill list' })
const separator = () => within(paneEl()).getByRole('separator')
const widthOf = () => paneEl().style.width
const colHeaders = (pane: HTMLElement) =>
  Array.from(pane.querySelectorAll('[data-pane-col-header]')).map(e => e.getAttribute('data-pane-col-header'))
const rowOf = (pane: HTMLElement, text: RegExp) => within(pane).getByRole('link', { name: text })
const cell = (row: HTMLElement, col: string) => row.querySelector(`[data-pane-col="${col}"]`) as HTMLElement | null

function drag(from: number, to: number) {
  fireEvent.pointerDown(separator(), { clientX: from, button: 0, pointerId: 1 })
  fireEvent.pointerMove(document, { clientX: to, pointerId: 1 })
}
function drop(at: number) { fireEvent.pointerUp(document, { clientX: at, pointerId: 1 }) }

beforeEach(() => {
  hoisted.multi = false
  hoisted.respond = (path) => path.startsWith('/bills?') ? page([FULL, BARE, DRAFT, GROUP]) : {}
  sessionStorage.clear()
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
  setWindow(1600)
})
afterEach(() => {
  vi.restoreAllMocks()
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: realInnerWidth })
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
})

describe('resize handle', () => {
  it('is a labelled, focusable vertical separator carrying the pane\'s width and bounds', async () => {
    renderPane()
    await ready()
    const sep = separator()
    expect(sep).toHaveAttribute('aria-label', 'Resize bill list')
    expect(sep).toHaveAttribute('aria-orientation', 'vertical')
    expect(sep).toHaveAttribute('tabindex', '0')
    expect(sep).toHaveAttribute('aria-valuenow', '300')
    expect(sep).toHaveAttribute('aria-valuemin', '300')
    expect(sep).toHaveAttribute('aria-valuemax', '670')
  })

  it('sits on the pane\'s right edge without taking part in the layout', async () => {
    renderPane()
    await ready()
    const sep = separator()
    expect(sep.parentElement).toBe(paneEl())
    expect(sep.style.position).toBe('absolute')
    expect(sep.style.right).toBe('0px')
    expect(sep.style.top).toBe('0px')
    expect(sep.style.bottom).toBe('0px')
    expect(sep.style.cursor).toBe('col-resize')
  })

  it('is there while the list loads and after an error, so the width can be set early', async () => {
    hoisted.respond = () => new Error('boom')
    renderPane()
    await screen.findByText('Couldn’t load bills.')
    expect(separator()).toBeInTheDocument()
  })

  describe('colors (#683)', () => {
    const line = () => separator().querySelector('[data-resize-line]') as HTMLElement
    const everyStyle = () => [separator(), line()].map(e => e.getAttribute('style') ?? '').join(' ').toLowerCase()
    const HONEY = [color.accentAmber, '#e8a33d', '#f59e0b', 'amber', 'honey'].map(v => v.toLowerCase())
    const noHoney = () => { for (const v of HONEY) expect(everyStyle()).not.toContain(v) }

    it('uses no Honey or amber at rest', async () => {
      renderPane()
      await ready()
      noHoney()
    })

    it('uses no Honey or amber on hover, on focus, or while dragging', async () => {
      renderPane()
      await ready()
      fireEvent.mouseEnter(separator())
      noHoney()
      fireEvent.mouseLeave(separator())
      fireEvent.focus(separator())
      noHoney()
      fireEvent.blur(separator())
      drag(300, 320)
      noHoney()
      drop(320)
    })

    it('shows a neutral line on hover and drops it when the pointer leaves', async () => {
      renderPane()
      await ready()
      expect(line().style.background).not.toBe(color.borderStrong)
      fireEvent.mouseEnter(separator())
      expect(line().style.background).toBe(color.borderStrong)
      fireEvent.mouseLeave(separator())
      expect(line().style.background).not.toBe(color.borderStrong)
    })

    it('shows the neutral line while dragging', async () => {
      renderPane()
      await ready()
      drag(300, 320)
      expect(line().style.background).toBe(color.borderStrong)
      drop(320)
    })

    // jsdom cannot evaluate :focus-visible, so the test pins what the browser rule needs:
    // no inline outline (which would show on a mouse click too), and the class that
    // styles the ring's offset in mobile.css, under the global :focus-visible rule.
    it('leaves the focus ring to the global :focus-visible rule: no inline outline on focus, a mouse press, or a key', async () => {
      renderPane()
      await ready()
      expect(separator().style.outline).toBe('')
      fireEvent.focus(separator())
      expect(separator().style.outline).toBe('')
      fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
      expect(separator().style.outline).toBe('')
      drop(300)
      fireEvent.keyDown(separator(), { key: 'ArrowRight' })
      expect(separator().style.outline).toBe('')
      expect(separator().getAttribute('style')).not.toMatch(/outline/)
    })

    it('carries the class that insets its :focus-visible ring, and the stylesheet defines it', async () => {
      renderPane()
      await ready()
      expect(separator()).toHaveClass('pane-resize-handle')
      const css = readFileSync(join(__dirname, '../../styles/mobile.css'), 'utf8')
      expect(css).toMatch(/\.pane-resize-handle:focus-visible\s*\{[^}]*outline-offset:\s*-2px/)
    })
  })

  it('never uses the legacy amber', async () => {
    renderPane()
    await ready()
    expect(paneEl().innerHTML.toLowerCase()).not.toContain('#f59e0b')
  })
})

describe('resizing by drag', () => {
  it('follows the pointer from where the drag started', async () => {
    renderPane()
    await ready()
    drag(300, 450)
    expect(widthOf()).toBe('450px')
    expect(separator()).toHaveAttribute('aria-valuenow', '450')
    drop(450)
  })

  it('moves by the distance dragged, not to the pointer\'s position', async () => {
    renderPane()
    await ready()
    drag(298, 398)
    expect(widthOf()).toBe('400px')
    drop(398)
  })

  it('stops at the maximum', async () => {
    renderPane()
    await ready()
    drag(300, 5000)
    expect(widthOf()).toBe('670px')
    drop(5000)
  })

  it('stops at the minimum', async () => {
    renderPane()
    await ready()
    drag(300, 450)
    fireEvent.pointerMove(document, { clientX: -200, pointerId: 1 })
    expect(widthOf()).toBe('300px')
    drop(-200)
  })

  it('keeps following after hitting a bound, from the pointer, not from the bound', async () => {
    renderPane()
    await ready()
    drag(300, 5000)
    fireEvent.pointerMove(document, { clientX: 500, pointerId: 1 })
    expect(widthOf()).toBe('500px')
    drop(500)
  })

  it('drags from an already widened pane', async () => {
    localStorage.setItem(STORAGE_KEY, '500')
    renderPane()
    await ready()
    drag(500, 540)
    expect(widthOf()).toBe('540px')
    drop(540)
  })

  it('remembers the width when the drag ends, not before', async () => {
    renderPane()
    await ready()
    drag(300, 480)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
    drop(480)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('480')
  })

  it('stops following once the pointer is released', async () => {
    renderPane()
    await ready()
    drag(300, 450)
    drop(450)
    fireEvent.pointerMove(document, { clientX: 600, pointerId: 1 })
    expect(widthOf()).toBe('450px')
  })

  it('shows a col-resize cursor and blocks text selection only while dragging', async () => {
    renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    expect(document.body.style.cursor).toBe('col-resize')
    expect(document.body.style.userSelect).toBe('none')
    drop(300)
    expect(document.body.style.cursor).toBe('')
    expect(document.body.style.userSelect).toBe('')
  })

  it('ignores a right-button press', async () => {
    renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 2, pointerId: 1 })
    fireEvent.pointerMove(document, { clientX: 450, pointerId: 1 })
    expect(widthOf()).toBe('300px')
  })

  it('does not navigate or select a row while dragging', async () => {
    renderPane()
    await ready()
    const down = fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    expect(down).toBe(false) // preventDefault was called
    drop(300)
  })

  it('stops listening when the pane unmounts mid-drag', async () => {
    const { unmount } = renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    unmount()
    expect(document.body.style.cursor).toBe('')
    expect(() => fireEvent.pointerMove(document, { clientX: 400, pointerId: 1 })).not.toThrow()
  })
})

describe('resizing by keyboard', () => {
  it('ArrowRight widens by 16px and ArrowLeft narrows by 16px', async () => {
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'ArrowRight' })
    expect(widthOf()).toBe('316px')
    fireEvent.keyDown(separator(), { key: 'ArrowRight' })
    expect(widthOf()).toBe('332px')
    fireEvent.keyDown(separator(), { key: 'ArrowLeft' })
    expect(widthOf()).toBe('316px')
    expect(separator()).toHaveAttribute('aria-valuenow', '316')
  })

  it('does not go below the minimum or above the maximum', async () => {
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'ArrowLeft' })
    expect(widthOf()).toBe('300px')
    fireEvent.keyDown(separator(), { key: 'End' })
    fireEvent.keyDown(separator(), { key: 'ArrowRight' })
    expect(widthOf()).toBe('670px')
  })

  it('Home goes to the minimum and End to the maximum', async () => {
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'End' })
    expect(widthOf()).toBe('670px')
    fireEvent.keyDown(separator(), { key: 'Home' })
    expect(widthOf()).toBe('300px')
  })

  it('remembers each step', async () => {
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'ArrowRight' })
    expect(localStorage.getItem(STORAGE_KEY)).toBe('316')
    fireEvent.keyDown(separator(), { key: 'End' })
    expect(localStorage.getItem(STORAGE_KEY)).toBe('670')
  })

  it('keeps the page from scrolling on a key it handles, and leaves other keys alone', async () => {
    renderPane()
    await ready()
    expect(fireEvent.keyDown(separator(), { key: 'ArrowRight' })).toBe(false)
    expect(fireEvent.keyDown(separator(), { key: 'Home' })).toBe(false)
    expect(fireEvent.keyDown(separator(), { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(separator(), { key: 'ArrowUp' })).toBe(true)
    expect(widthOf()).toBe('300px')
  })

  it('takes the keyboard where focus is: the separator is reachable by Tab', async () => {
    renderPane()
    await ready()
    separator().focus()
    expect(document.activeElement).toBe(separator())
  })
})

describe('double-click reset', () => {
  it('returns to 300px and forgets the stored width', async () => {
    localStorage.setItem(STORAGE_KEY, '560')
    renderPane()
    await ready()
    expect(widthOf()).toBe('560px')
    fireEvent.doubleClick(separator())
    expect(widthOf()).toBe('300px')
    expect(separator()).toHaveAttribute('aria-valuenow', '300')
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('stays reset on the next mount', async () => {
    localStorage.setItem(STORAGE_KEY, '560')
    const first = renderPane()
    await ready()
    fireEvent.doubleClick(separator())
    first.unmount()
    renderPane()
    await ready()
    expect(widthOf()).toBe('300px')
  })

  it('does nothing harmful when already at 300px', async () => {
    renderPane()
    await ready()
    fireEvent.doubleClick(separator())
    expect(widthOf()).toBe('300px')
  })
})

describe('remembering the width', () => {
  it('restores the stored width on the next mount', async () => {
    const first = renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'End' })
    first.unmount()
    renderPane()
    await ready()
    expect(widthOf()).toBe('670px')
  })

  it('clamps a stored width larger than the current maximum', async () => {
    localStorage.setItem(STORAGE_KEY, '2400')
    renderPane()
    await ready()
    expect(widthOf()).toBe('670px')
    expect(separator()).toHaveAttribute('aria-valuenow', '670')
  })

  it('clamps a stored width smaller than the minimum', async () => {
    localStorage.setItem(STORAGE_KEY, '120')
    renderPane()
    await ready()
    expect(widthOf()).toBe('300px')
  })

  it('uses 300px for a garbage stored value', async () => {
    localStorage.setItem(STORAGE_KEY, 'wide')
    renderPane()
    await ready()
    expect(widthOf()).toBe('300px')
  })

  it('narrows with a smaller window and wins its width back when the window grows again', async () => {
    localStorage.setItem(STORAGE_KEY, '640')
    renderPane()
    await ready()
    expect(widthOf()).toBe('640px')
    setWindow(1440)
    expect(widthOf()).toBe('510px')
    expect(separator()).toHaveAttribute('aria-valuemax', '510')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('640') // the choice itself is kept
    setWindow(1600)
    expect(widthOf()).toBe('640px')
  })

  it('leaves room for a sidebar dragged wider than the default', async () => {
    localStorage.setItem('sidebarWidth', '400')
    renderPane()
    await ready()
    expect(separator()).toHaveAttribute('aria-valuemax', '500')
  })

  it('works when localStorage cannot be read: starts at 300px', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation((k) => {
      if (k === 'lastBillsUrl') return null
      throw new Error('denied')
    })
    renderPane()
    await ready()
    expect(widthOf()).toBe('300px')
  })

  it('works when localStorage cannot be written: resizing still resizes', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'ArrowRight' })
    expect(widthOf()).toBe('316px')
    drag(316, 420)
    drop(420)
    expect(widthOf()).toBe('420px')
    fireEvent.doubleClick(separator())
    expect(widthOf()).toBe('300px')
  })
})

describe('a window too narrow to resize in', () => {
  it('has no handle and stays 300px whatever was stored', async () => {
    setWindow(1200)
    localStorage.setItem(STORAGE_KEY, '560')
    renderPane()
    await ready()
    expect(within(paneEl()).queryByRole('separator')).toBeNull()
    expect(widthOf()).toBe('300px')
  })

  it('loses its handle when the window shrinks to that size, and gets it back', async () => {
    renderPane()
    await ready()
    expect(separator()).toBeInTheDocument()
    setWindow(1200)
    expect(within(paneEl()).queryByRole('separator')).toBeNull()
    setWindow(1600)
    expect(separator()).toBeInTheDocument()
  })
})

describe('columns at width thresholds', () => {
  const widths: [number, string[]][] = [
    [300, []], [339, []], [340, ['status', 'year']], [479, ['status', 'year']],
    [480, ['status', 'year', 'lastAction']], [569, ['status', 'year', 'lastAction']],
    [570, ['status', 'year', 'lastAction', 'relevance']], [670, ['status', 'year', 'lastAction', 'relevance']],
  ]
  it.each(widths)('at %ipx the headers are %j, in that order', async (w, cols) => {
    setWindow(1800)
    localStorage.setItem(STORAGE_KEY, String(w))
    renderPane()
    const pane = await ready()
    expect(colHeaders(pane)).toEqual(cols)
    expect(widthOf()).toBe(`${w}px`)
  })

  it('labels them Status, Session, Last action, Relevance', async () => {
    localStorage.setItem(STORAGE_KEY, '660')
    renderPane()
    const pane = await ready()
    const texts = Array.from(pane.querySelectorAll('[data-pane-col-header]')).map(e => e.textContent)
    expect(texts).toEqual(['Status', 'Session', 'Last action', 'Relevance'])
  })

  it('leaves priority and position out of the pane', async () => {
    localStorage.setItem(STORAGE_KEY, '660')
    renderPane()
    const pane = await ready()
    expect(within(pane).queryByText(/^position$/i)).toBeNull()
    expect(within(pane).queryByText(/^priority$/i)).toBeNull()
    expect(within(pane).queryByText(/member votes/i)).toBeNull()
  })

  it('widens a pane live: dragging across a threshold brings the column in', async () => {
    renderPane()
    const pane = await ready()
    expect(colHeaders(pane)).toEqual([])
    drag(300, 340)
    expect(colHeaders(pane)).toEqual(['status', 'year'])
    fireEvent.pointerMove(document, { clientX: 480, pointerId: 1 })
    expect(colHeaders(pane)).toEqual(['status', 'year', 'lastAction'])
    fireEvent.pointerMove(document, { clientX: 570, pointerId: 1 })
    expect(colHeaders(pane)).toEqual(['status', 'year', 'lastAction', 'relevance'])
    fireEvent.pointerMove(document, { clientX: 339, pointerId: 1 })
    expect(colHeaders(pane)).toEqual([])
    drop(339)
  })

  it('shows the columns by keyboard too', async () => {
    renderPane()
    const pane = await ready()
    for (let i = 0; i < 2; i++) fireEvent.keyDown(separator(), { key: 'ArrowRight' }) // 300 + 32 = 332
    expect(colHeaders(pane)).toEqual([])
    fireEvent.keyDown(separator(), { key: 'ArrowRight' }) // 348
    expect(colHeaders(pane)).toEqual(['status', 'year'])
    for (let i = 0; i < 9; i++) fireEvent.keyDown(separator(), { key: 'ArrowRight' }) // 348 + 144 = 492
    expect(colHeaders(pane)).toEqual(['status', 'year', 'lastAction'])
    for (let i = 0; i < 5; i++) fireEvent.keyDown(separator(), { key: 'ArrowRight' }) // 572
    expect(colHeaders(pane)).toEqual(['status', 'year', 'lastAction', 'relevance'])
  })

  it('puts the headers in a sticky block at the top of the scrolling list', async () => {
    localStorage.setItem(STORAGE_KEY, '420')
    renderPane()
    const pane = await ready()
    const header = pane.querySelector('[data-pane-columns]') as HTMLElement
    expect(header).not.toBeNull()
    expect(header.style.position).toBe('sticky')
    expect(header.style.top).toBe('0px')
    expect(header.closest('ul')).toBe(pane.querySelector('ul'))
    expect(header.style.background).toBeTruthy()
  })

  it('draws no header block while no column shows', async () => {
    renderPane()
    const pane = await ready()
    expect(pane.querySelector('[data-pane-columns]')).toBeNull()
  })

  it('draws no header block while loading, after an error, or with no bills', async () => {
    localStorage.setItem(STORAGE_KEY, '660')
    hoisted.respond = path => path.startsWith('/bills?') ? page([]) : {}
    renderPane()
    await screen.findByText(/No bills match/)
    expect(paneEl().querySelector('[data-pane-columns]')).toBeNull()
  })
})

describe('columns appear sooner (#683)', () => {
  const headersAt = async (w: number) => {
    setWindow(1800)
    localStorage.setItem(STORAGE_KEY, String(w))
    document.body.innerHTML = ''
    renderPane()
    return colHeaders(await ready())
  }

  it('shows Year at the first breakpoint above the narrowest pane, with the status', async () => {
    expect(await headersAt(340)).toEqual(['status', 'year'])
  })

  it('shows no step with the same columns as the one before, and one more column from the second step on', async () => {
    const steps: (string | null)[][] = []
    for (const w of [300, 340, 480, 570]) steps.push(await headersAt(w))
    expect(steps.map(s => s.length)).toEqual([0, 2, 3, 4])
    for (let i = 1; i < steps.length; i++) expect(steps[i]).not.toEqual(steps[i - 1])
    expect(steps[2][2]).toBe('lastAction')
    expect(steps[3][3]).toBe('relevance')
  })

  it('is reachable: a 1440px window (510px max) shows Year and Last action', async () => {
    setWindow(1440)
    localStorage.setItem(STORAGE_KEY, '2000')
    renderPane()
    expect(colHeaders(await ready())).toEqual(['status', 'year', 'lastAction'])
  })

  it('lets a pane at the 1600px window maximum (670px) show all four', async () => {
    setWindow(1600)
    localStorage.setItem(STORAGE_KEY, '2000')
    renderPane()
    expect(colHeaders(await ready())).toEqual(['status', 'year', 'lastAction', 'relevance'])
  })

  it('draws each cell of the new year column in its row at the first breakpoint', async () => {
    localStorage.setItem(STORAGE_KEY, '340')
    renderPane()
    const row = rowOf(await ready(), /Title of HB 1/)
    expect(cell(row, 'status')).toHaveTextContent('Passed')
    expect(cell(row, 'year')).toHaveTextContent('2025')
    expect(cell(row, 'lastAction')).toBeNull()
    expect(cell(row, 'relevance')).toBeNull()
  })

  it('squeezes nothing at the breakpoint: the fixed tracks, gaps, and row padding fit the pane, even with the wider multi-state bill track', async () => {
    hoisted.multi = true
    for (const w of [340, 480, 570]) {
      localStorage.setItem(STORAGE_KEY, String(w))
      document.body.innerHTML = ''
      renderPane()
      const pane = await ready()
      const header = pane.querySelector('[data-pane-columns]') as HTMLElement
      const tracks = (header.querySelector('[data-pane-grid]') as HTMLElement).style.gridTemplateColumns.split(' ')
      const px = tracks.filter(t => t.endsWith('px')).reduce((n, t) => n + parseInt(t, 10), 0)
      const autoTracks = tracks.filter(t => t === 'auto').length
      const need = 15 + 12 + px + (tracks.length - 1) * 8 + autoTracks * 80 // auto track: the "Relevance" header's width
      expect(need).toBeLessThanOrEqual(w)
    }
  })
})

describe('the row at a wide pane', () => {
  beforeEach(() => { localStorage.setItem(STORAGE_KEY, '660') })

  it('puts the status in the status column and draws it once', async () => {
    renderPane()
    const pane = await ready()
    const row = rowOf(pane, /Title of HB 1/)
    expect(cell(row, 'status')).toHaveTextContent('Passed')
    expect(within(row).getAllByText('Passed')).toHaveLength(1)
  })

  it('under 340px still puts the status chip at the top right, as today, with no columns', async () => {
    localStorage.setItem(STORAGE_KEY, '339')
    renderPane()
    const pane = await ready()
    const row = rowOf(pane, /Title of HB 1/)
    expect(cell(row, 'status')).toBeNull()
    expect(cell(row, 'year')).toBeNull()
    expect(within(row).getAllByText('Passed')).toHaveLength(1)
    const chipWrap = within(row).getByText('Passed').closest('span[style*="margin-left: auto"]')
    expect(chipWrap).not.toBeNull()
  })

  it('shows the year, with a range for a two-year session', async () => {
    renderPane()
    const pane = await ready()
    expect(cell(rowOf(pane, /Title of HB 1/), 'year')).toHaveTextContent('2025–26')
    expect(cell(rowOf(pane, /Title of HB 2/), 'year')).toBeEmptyDOMElement()
  })

  it('shows the last action date, or a dash', async () => {
    renderPane()
    const pane = await ready()
    expect(cell(rowOf(pane, /Title of HB 1/), 'lastAction')).toHaveTextContent('2026-03-04')
    expect(cell(rowOf(pane, /Title of HB 2/), 'lastAction')).toHaveTextContent('—')
  })

  it('shows the relevance score, and nothing when there is none', async () => {
    renderPane()
    const pane = await ready()
    expect(cell(rowOf(pane, /Title of HB 1/), 'relevance')).toHaveTextContent('7/10')
    expect(cell(rowOf(pane, /Title of HB 2/), 'relevance')).toBeEmptyDOMElement()
  })

  it('shows Draft in the status column for a draft', async () => {
    renderPane()
    const pane = await ready()
    expect(cell(rowOf(pane, /Title of HB 3/), 'status')).toHaveTextContent('Draft')
  })

  it('stacks a group row\'s statuses in the status column, one per distinct status', async () => {
    renderPane()
    const pane = await ready()
    const status = cell(rowOf(pane, /Title of S 5/), 'status')!
    expect(status).toHaveTextContent('Passed')
    expect(status).toHaveTextContent('Introduced')
    expect(status).not.toHaveTextContent('Referred') // behind "+1", as on the Bills page
  })

  it('keeps the bill number, with its priority square and "+N", ahead of the columns', async () => {
    renderPane()
    const pane = await ready()
    const row = rowOf(pane, /Title of HB 1/)
    expect(row).toHaveTextContent('high priority')
    const group = rowOf(pane, /Title of S 5/)
    expect(group).toHaveTextContent('+1')
    expect(group).toHaveTextContent('S 5')
    expect(group).toHaveTextContent('H 5')
  })

  it('wraps the title to two lines and no more', async () => {
    renderPane()
    const pane = await ready()
    const title = within(rowOf(pane, /Title of HB 1/)).getByText('Title of HB 1')
    expect(title.style.webkitLineClamp).toBe('2')
    expect(title.style.overflow).toBe('hidden')
  })

  it('lines the cells up under their headers: one grid template for the header and every row', async () => {
    renderPane()
    const pane = await ready()
    const header = pane.querySelector('[data-pane-columns]') as HTMLElement
    const grid = (el: Element) => (el.querySelector('[data-pane-grid]') as HTMLElement | null) ?? (el as HTMLElement)
    const template = grid(header).style.gridTemplateColumns
    expect(template).not.toBe('')
    for (const link of within(pane).getAllByRole('link', { name: /Title of/ })) {
      expect(grid(link).style.gridTemplateColumns).toBe(template)
    }
  })

  it('has as many grid tracks as columns showing, plus the bill number', async () => {
    localStorage.setItem(STORAGE_KEY, '400')
    renderPane()
    const pane = await ready()
    const header = pane.querySelector('[data-pane-columns]') as HTMLElement
    const tracks = (header.querySelector('[data-pane-grid]') as HTMLElement).style.gridTemplateColumns.trim().split(/\s+(?![^(]*\))/)
    expect(tracks).toHaveLength(1 + 2) // bill, status, year
  })

  it('gives a multi-state list the Bills page\'s wider bill-number track', async () => {
    hoisted.multi = true
    localStorage.setItem(STORAGE_KEY, '500')
    renderPane()
    const pane = await ready()
    const header = pane.querySelector('[data-pane-columns]') as HTMLElement
    expect((header.querySelector('[data-pane-grid]') as HTMLElement).style.gridTemplateColumns.startsWith('105px')).toBe(true)
  })

  it('keeps the row\'s padding the same at every width, so text does not move', async () => {
    renderPane()
    const wide = rowOf(await ready(), /Title of HB 1/).style.padding
    expect(wide).toBe('8px 12px 9px 15px')
    localStorage.setItem(STORAGE_KEY, '300')
    document.body.innerHTML = ''
    renderPane()
    expect(rowOf(await ready(), /Title of HB 1/).style.padding).toBe(wide)
  })

  it('still highlights the open row, and links to the bill', async () => {
    renderPane('/RI/2026/HB%201')
    const pane = await ready()
    const current = within(pane).getByRole('link', { current: 'page' })
    expect(current).toHaveTextContent('Title of HB 1')
    expect(current).toHaveAttribute('href', '/RI/2026/HB 1')
  })
})

describe('the cells are the Bills page\'s own components', () => {
  beforeEach(() => { localStorage.setItem(STORAGE_KEY, '660') })

  it('renders the year as a SessionChip, byte for byte', async () => {
    renderPane()
    const pane = await ready()
    const alone = render(<SessionChip session="2025–26" />)
    expect(cell(rowOf(pane, /Title of HB 1/), 'year')!.innerHTML).toBe(alone.container.innerHTML)
  })

  it('renders the relevance as a RelevanceChip, byte for byte', async () => {
    renderPane()
    const pane = await ready()
    const alone = render(<RelevanceChip score={7} />)
    expect(cell(rowOf(pane, /Title of HB 1/), 'relevance')!.innerHTML).toBe(alone.container.innerHTML)
  })

  it('renders the status as a StatusChip with the cap, byte for byte (#404)', async () => {
    renderPane()
    const pane = await ready()
    const alone = render(<StatusChip capWidth status={decodeStatus('Passed')} />)
    expect(cell(rowOf(pane, /Title of HB 1/), 'status')!.innerHTML).toBe(alone.container.innerHTML)
  })

  it('renders the last action as a LastActionChip, byte for byte', async () => {
    renderPane()
    const pane = await ready()
    const alone = render(<LastActionChip date="2026-03-04" />)
    expect(cell(rowOf(pane, /Title of HB 1/), 'lastAction')!.innerHTML).toBe(alone.container.innerHTML)
  })

  it('draws the cells as plain chips: the pane\'s rows are links, so none is a nested button', async () => {
    renderPane()
    const pane = await ready()
    const row = rowOf(pane, /Title of HB 1/)
    expect(within(row).queryAllByRole('button')).toHaveLength(0)
  })
})

describe('no layout shift when the summary row appears', () => {
  it('keeps the pane\'s width and the handle\'s place the same before and after the summary is drawn', async () => {
    localStorage.setItem(STORAGE_KEY, '520')
    renderPane()
    const pane = paneEl()
    const before = { width: pane.style.width, sep: separator().getAttribute('style'), valueNow: separator().getAttribute('aria-valuenow') }
    await ready()
    expect(pane.querySelector('[data-pane-summary]')).not.toBeNull()
    expect({ width: pane.style.width, sep: separator().getAttribute('style'), valueNow: separator().getAttribute('aria-valuenow') }).toEqual(before)
  })

  it('anchors the sticky headers at the top of the list, so the summary above it cannot push them', async () => {
    localStorage.setItem(STORAGE_KEY, '520')
    renderPane()
    const pane = await ready()
    expect(pane.querySelector('[data-pane-summary]')).not.toBeNull()
    expect((pane.querySelector('[data-pane-columns]') as HTMLElement).style.top).toBe('0px')
    expect(pane.querySelector('[data-pane-summary]')!.closest('ul')).toBeNull()
  })

  it('keeps the summary and its Edit filters link clear of the handle', async () => {
    localStorage.setItem(STORAGE_KEY, '520')
    renderPane()
    const pane = await ready()
    const summary = pane.querySelector('[data-pane-summary]') as HTMLElement
    expect(summary.style.padding).toBe('0px 12px 10px 15px')
    expect(within(summary).getByRole('link', { name: 'Edit filters' })).toBeInTheDocument()
  })

  it('draws the same width whether the list loaded, failed, or came back empty', async () => {
    localStorage.setItem(STORAGE_KEY, '520')
    hoisted.respond = () => new Error('boom')
    renderPane()
    await screen.findByText('Couldn’t load bills.')
    expect(widthOf()).toBe('520px')
  })
})

describe('what a release remembers (fix round)', () => {
  it('leaves a stored preference alone when the handle is clicked without moving', async () => {
    setWindow(1440) // shows 510px of a stored 640px
    localStorage.setItem(STORAGE_KEY, '640')
    renderPane()
    await ready()
    expect(widthOf()).toBe('510px')
    fireEvent.pointerDown(separator(), { clientX: 510, button: 0, pointerId: 1 })
    drop(510)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('640')
  })

  it('stores nothing for a click with no stored width', async () => {
    renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    drop(300)
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('stores nothing when the drag ends where it began', async () => {
    localStorage.setItem(STORAGE_KEY, '420')
    renderPane()
    await ready()
    drag(420, 500)
    fireEvent.pointerMove(document, { clientX: 420, pointerId: 1 })
    drop(420)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('420')
  })

  it('stores the width that was shown when the window shrank mid-drag', async () => {
    renderPane()
    await ready()
    drag(300, 600)
    expect(widthOf()).toBe('600px')
    setWindow(1440)
    expect(widthOf()).toBe('510px')
    drop(600)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('510')
  })

  it('keeps a wide stored preference through a session on a narrower window, then restores it', async () => {
    setWindow(2000)
    localStorage.setItem(STORAGE_KEY, '900')
    const wide = renderPane()
    await ready()
    expect(widthOf()).toBe('900px')
    wide.unmount()
    setWindow(1440)
    renderPane()
    await ready()
    expect(widthOf()).toBe('510px')
    fireEvent.pointerDown(separator(), { clientX: 510, button: 0, pointerId: 1 })
    drop(510)
    setWindow(2000)
    expect(widthOf()).toBe('900px')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('900')
  })

  it('still stores a drag that changed the width', async () => {
    renderPane()
    await ready()
    drag(300, 450)
    drop(450)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('450')
  })
})

describe('the sidebar widening after the pane drew (fix round)', () => {
  it('limits a drag by the sidebar width as it is now', async () => {
    renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    localStorage.setItem('sidebarWidth', '400')
    fireEvent.pointerMove(document, { clientX: 2000, pointerId: 1 })
    expect(widthOf()).toBe('500px') // 1600 - 400 - 700
    drop(2000)
  })

  it('narrows the pane when the sidebar is dragged wider, so the bill page keeps 700px', async () => {
    localStorage.setItem(STORAGE_KEY, '670')
    renderPane()
    await ready()
    expect(widthOf()).toBe('670px')
    localStorage.setItem('sidebarWidth', '400') // the sidebar stores its width on release
    act(() => { document.dispatchEvent(new Event('pointerup')) })
    await waitFor(() => expect(widthOf()).toBe('500px'))
    expect(separator()).toHaveAttribute('aria-valuemax', '500')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('670')
  })
})

describe('a key that changes nothing stores nothing (fix round 2)', () => {
  it.each([['ArrowRight'], ['End']])('%s at the maximum leaves a wider stored preference alone', async (key) => {
    setWindow(1440) // shows 510px of a stored 640px: already at the maximum
    localStorage.setItem(STORAGE_KEY, '640')
    renderPane()
    await ready()
    expect(widthOf()).toBe('510px')
    fireEvent.keyDown(separator(), { key })
    expect(widthOf()).toBe('510px')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('640')
    setWindow(1600)
    expect(widthOf()).toBe('640px')
  })

  it.each([['ArrowLeft'], ['Home']])('%s at the minimum leaves the stored value alone', async (key) => {
    localStorage.setItem(STORAGE_KEY, '120') // shown as the 300px minimum
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key })
    expect(localStorage.getItem(STORAGE_KEY)).toBe('120')
  })

  it.each([['ArrowLeft'], ['Home']])('%s at the minimum stores nothing when nothing was stored', async (key) => {
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key })
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })

  it('still keeps the page from scrolling on a key that changes nothing', async () => {
    renderPane()
    await ready()
    expect(fireEvent.keyDown(separator(), { key: 'ArrowLeft' })).toBe(false)
  })

  it('still stores a key press that changed the width', async () => {
    setWindow(1440)
    localStorage.setItem(STORAGE_KEY, '640')
    renderPane()
    await ready()
    fireEvent.keyDown(separator(), { key: 'ArrowLeft' })
    expect(localStorage.getItem(STORAGE_KEY)).toBe('494')
  })
})

describe('one pointer at a time (fix round 2)', () => {
  it('follows only the pointer that started the drag', async () => {
    renderPane()
    await ready()
    fireEvent.pointerDown(separator(), { clientX: 300, button: 0, pointerId: 1 })
    fireEvent.pointerMove(document, { clientX: 500, pointerId: 2 })
    expect(widthOf()).toBe('300px')
    fireEvent.pointerMove(document, { clientX: 400, pointerId: 1 })
    expect(widthOf()).toBe('400px')
    fireEvent.pointerUp(document, { clientX: 400, pointerId: 2 })
    fireEvent.pointerMove(document, { clientX: 450, pointerId: 1 })
    expect(widthOf()).toBe('450px') // another pointer's release did not end the drag
    drop(450)
    expect(localStorage.getItem(STORAGE_KEY)).toBe('450')
  })
})

// #1331: the split pane marks a past bill inside its session chip, by the Bills list row's rule.
describe('the Past mark in the Session column', () => {
  const PAST_BILL = bill('p1', 'HB 1', { sessionCurrent: false, yearStart: 2024, yearEnd: 2025 })
  const CURRENT = bill('p2', 'HB 2', { sessionCurrent: true })
  const PAST_DRAFT = bill('p3', 'HB 3', { sessionCurrent: false, isDraft: true })
  const UNKNOWN = bill('p4', 'HB 4', { sessionCurrent: null })
  const pastIn = (row: HTMLElement) => within(cell(row, 'year')!).queryAllByText('Past')

  it('marks a past bill and leaves a current bill, a draft, and an unknown session unmarked', async () => {
    localStorage.setItem(STORAGE_KEY, '500')
    hoisted.respond = (path) => path.startsWith('/bills?') ? page([PAST_BILL, CURRENT, PAST_DRAFT, UNKNOWN]) : {}
    renderPane()
    const pane = await ready()
    expect(pastIn(rowOf(pane, /Title of HB 1/))).toHaveLength(1)
    const yearCell = cell(rowOf(pane, /Title of HB 1/), 'year')!
    expect(within(yearCell).getByText('2024–25').closest('[data-session-chip]')).toBe(within(yearCell).getByText('Past').closest('[data-session-chip]'))
    expect(yearCell.querySelectorAll('[data-session-chip]')).toHaveLength(1)
    for (const n of [2, 3, 4]) expect(pastIn(rowOf(pane, new RegExp(`Title of HB ${n}`)))).toHaveLength(0)
  })
})
