import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { FilterSheet } from './FilterSheet'
import { sessionMenuGroups } from '../lib/sessionMenu'

// The phone sheet offers the same Session rows as the desktop menu, and writes the same picks (#1332).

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
  year: { '2026': 6 },
  sessionName: { 'CA:2025-2026 Regular Session': 4, 'CA:2023-2024 Regular Session': 2 },
  sessionInfo: {
    'CA:2025-2026 Regular Session': { state: 'CA', name: '2025-2026 Regular Session', current: true },
    'CA:2023-2024 Regular Session': { state: 'CA', name: '2023-2024 Regular Session', current: false },
  },
}

type Props = ComponentProps<typeof FilterSheet>
function renderSheet(over: Partial<Props> & { flat?: boolean } = {}) {
  const { flat = false, ...rest } = over
  const session = rest.session ?? []
  const props = {
    isOpen: true, onClose: vi.fn(),
    status: [], stage: [], priority: [], position: [], tag: [], subject: [], session: [], state: [], minRelevance: 0, myBills: false,
    isAdmin: false, newMatches: false, newMatchesCount: 0, unvoted: false, drafts: false, draftCount: 0,
    match: 'all', onMatchChange: vi.fn(), uniqueStates: ['CA'], isMultiState: false,
    statusOptions: [], stageOptions: [], priorityOptions: [], positionOptions: [], tagOptions: [], subjectGroups: [],
    sessionGroups: sessionMenuGroups({ counts: COUNTS, picked: session, flat }),
    stateOptions: [], customFieldDefs: [], field: {}, onFieldChange: vi.fn(),
    onStatusChange: vi.fn(), onStageChange: vi.fn(), onPriorityChange: vi.fn(), onPositionChange: vi.fn(), onTagChange: vi.fn(),
    onSubjectChange: vi.fn(), onSessionChange: vi.fn(), onStateChange: vi.fn(), onMinRelevanceChange: vi.fn(), onMyBillsChange: vi.fn(),
    onNewMatchesChange: vi.fn(), onUnvotedChange: vi.fn(), onDraftsChange: vi.fn(), onClearAll: vi.fn(),
    ...rest,
  } as Props
  return render(<FilterSheet {...props} />)
}

describe('FilterSheet Session', () => {
  it('offers a Session row, not a Session year row', () => {
    renderSheet()
    expect(screen.getByRole('button', { name: /^Session/ })).toBeInTheDocument()
    expect(screen.queryByText('Session year')).toBeNull()
  })

  it('drills into the same rows the desktop menu lists, past ones marked, with no search box', () => {
    renderSheet()
    fireEvent.click(screen.getByRole('button', { name: /^Session/ }))
    const list = screen.getByRole('group', { name: 'Session' })
    const text = list.textContent ?? ''
    const order = ['Current sessions', 'Past sessions', 'Met in', '2026', 'CA', '2025-2026 Regular Session', '2023-2024 Regular Session']
    const at = order.map(s => text.indexOf(s))
    expect(at.every(i => i >= 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    const past = within(list).getByText('2023-2024 Regular Session').closest('label')!
    expect(past.querySelector('[data-past-pill]')).not.toBeNull()
    expect(within(list).queryByRole('textbox')).toBeNull()
  })

  it('writes the same picks the desktop menu writes', () => {
    const onSessionChange = vi.fn()
    renderSheet({ session: ['status:current'], onSessionChange })
    fireEvent.click(screen.getByRole('button', { name: /^Session/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /2023-2024 Regular Session/ }))
    expect(onSessionChange).toHaveBeenCalledWith(['status:current', 'name:CA:2023-2024 Regular Session'])
  })

  it('goes flat for one jurisdiction', () => {
    renderSheet({ flat: true })
    fireEvent.click(screen.getByRole('button', { name: /^Session/ }))
    const list = screen.getByRole('group', { name: 'Session' })
    expect(within(list).queryByText('Met in')).toBeNull()
    expect(within(list).queryByText('CA')).toBeNull()
  })

  it('draws the picks in the sheet bar as one Session capsule', () => {
    renderSheet({ session: ['status:current', 'name:CA:2023-2024 Regular Session'] })
    const capsule = screen.getByTestId('capsule-year')
    expect(within(capsule).getByText('Session')).toBeInTheDocument()
    expect(within(capsule).getByText('Current')).toBeInTheDocument()
    expect(within(capsule).getByText('2023-2024 Regular Session')).toBeInTheDocument()
  })
})
