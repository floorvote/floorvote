import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { SessionFilterDropdown } from './FilterPanel'
import { sessionMenuGroups } from '../../lib/sessionMenu'

// The Session menu is built on the Subject menu's frame (#1332): sticky state headings over a virtualized list, a draggable
// width, loading and failure states, and no search box.

let restore: (() => void) | undefined
beforeAll(() => {
  const props = ['clientHeight', 'offsetHeight'] as const
  const descriptors = props.map(prop => Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop))
  for (const prop of props) Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 600 })
  restore = () => props.forEach((prop, i) => { const d = descriptors[i]; if (d) Object.defineProperty(HTMLElement.prototype, prop, d) })
})
afterAll(() => restore?.())

const COUNTS = {
  sessionStatus: { current: 7, past: 5 },
  year: { '2026': 6, '2025': 4 },
  sessionName: { 'CA:2025-2026 Regular Session': 4, 'CA:2023-2024 Regular Session': 0, 'NY:2025 Special Session #1': 3 },
  sessionInfo: {
    'CA:2025-2026 Regular Session': { state: 'CA', name: '2025-2026 Regular Session', current: true },
    'CA:2023-2024 Regular Session': { state: 'CA', name: '2023-2024 Regular Session', current: false },
    'NY:2025 Special Session #1': { state: 'NY', name: '2025 Special Session #1', current: false },
  },
}

function renderMenu(props: Partial<ComponentProps<typeof SessionFilterDropdown>> & { flat?: boolean; picked?: string[] } = {}) {
  const { flat = false, picked = [], ...rest } = props
  const defaults: ComponentProps<typeof SessionFilterDropdown> = {
    groups: sessionMenuGroups({ counts: COUNTS, picked, flat }),
    selected: picked,
    onChange: () => {},
  }
  render(<SessionFilterDropdown {...defaults} {...rest} />)
  fireEvent.click(screen.getByRole('button', { name: /^Session/ }))
  return screen.getByRole('group', { name: 'Session' })
}

describe('SessionFilterDropdown', () => {
  it('lists Current sessions, Past sessions, the Met in years, then each jurisdiction under its heading', () => {
    const menu = renderMenu()
    const rows = [...menu.querySelectorAll('label, [data-index] > div')].map(e => e.textContent)
    const text = rows.join('|')
    const order = ['Current sessions', 'Past sessions', 'Met in', '2026', '2025', 'CA', '2025-2026 Regular Session', '2023-2024 Regular Session', 'NY', '2025 Special Session #1']
    const at = order.map(label => text.indexOf(label))
    expect(at.every(i => i >= 0)).toBe(true)
    expect([...at]).toEqual([...at].sort((a, b) => a - b))
  })

  it('marks each past named session with the small Past pill, and no current row', () => {
    const menu = renderMenu()
    const pilled = within(menu).getAllByRole('checkbox').map(cb => cb.closest('label')!).filter(l => l.querySelector('[data-past-pill]'))
    expect(pilled.map(l => l.textContent)).toEqual([expect.stringContaining('2023-2024 Regular Session'), expect.stringContaining('2025 Special Session #1')])
    expect(within(menu).getByText('Past sessions').closest('label')!.querySelector('[data-past-pill]')).toBeNull()
  })

  it('has no search box', () => {
    const menu = renderMenu()
    expect(within(menu).queryByRole('textbox')).toBeNull()
    expect(within(menu).queryByPlaceholderText(/search/i)).toBeNull()
  })

  it('goes flat with no headings and no years when the groups are flat', () => {
    const menu = renderMenu({ flat: true })
    expect(within(menu).queryByText('Met in')).toBeNull()
    expect(within(menu).queryByText('CA')).toBeNull()
    expect(within(menu).queryByText('NY')).toBeNull()
    expect(within(menu).queryByText('2026')).toBeNull()
    expect(within(menu).getByText('Current sessions')).toBeInTheDocument()
    expect(within(menu).getByText('2025-2026 Regular Session')).toBeInTheDocument()
  })

  it('shows a zero-count row with its 0', () => {
    const menu = renderMenu()
    const row = within(menu).getByText('2023-2024 Regular Session').closest('label')!
    expect(row).toHaveTextContent('0')
    expect(within(row).getByRole('checkbox')).not.toBeDisabled()
  })

  it('adds a checked option to the picks and takes an unchecked one off', () => {
    const onChange = vi.fn()
    const menu = renderMenu({ onChange, picked: ['status:current'] })
    fireEvent.click(within(menu).getByRole('checkbox', { name: /2023-2024 Regular Session/ }))
    expect(onChange).toHaveBeenLastCalledWith(['status:current', 'name:CA:2023-2024 Regular Session'])
    fireEvent.click(within(menu).getByRole('checkbox', { name: /Current sessions/ }))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('reads Session on its own, Session: choice with one pick, and Session (n) with several', () => {
    const { unmount } = render(<SessionFilterDropdown groups={[]} selected={[]} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Session' })).toBeInTheDocument()
    unmount()
    const one = render(<SessionFilterDropdown groups={[]} selected={['year:2026']} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Session: Met in 2026' })).toBeInTheDocument()
    one.unmount()
    render(<SessionFilterDropdown groups={[]} selected={['status:current', 'name:CA:2023-2024 Regular Session']} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Session (2)' })).toBeInTheDocument()
  })

  it('shows a Loading row and no options while its counts load', () => {
    const menu = renderMenu({ loading: true })
    expect(within(menu).getByText('Loading…')).toBeInTheDocument()
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })

  it('says the counts could not load, and offers no options, when their request failed', () => {
    render(<SessionFilterDropdown groups={[]} selected={[]} onChange={() => {}} loadFailed />)
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    const menu = screen.getByRole('group', { name: 'Session' })
    expect(within(menu).getByText('Couldn’t load sessions.')).toBeInTheDocument()
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })

  it('says there are no sessions when the list is empty and nothing failed', () => {
    render(<SessionFilterDropdown groups={[]} selected={[]} onChange={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(screen.getByText('No sessions.')).toBeInTheDocument()
  })

  it('has the Subject menu draggable width handle, resized by the keyboard', () => {
    const menu = renderMenu()
    const handle = within(menu).getByRole('slider', { name: 'Resize session filter panel' })
    const before = Number(handle.getAttribute('aria-valuenow'))
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(Number(handle.getAttribute('aria-valuenow'))).toBeGreaterThan(before)
  })

  it('asks for its counts when someone is about to use it', () => {
    const onIntent = vi.fn()
    render(<SessionFilterDropdown groups={[]} selected={[]} onChange={() => {}} onIntent={onIntent} />)
    fireEvent.click(screen.getByRole('button', { name: 'Session' }))
    expect(onIntent).toHaveBeenCalled()
  })
})
