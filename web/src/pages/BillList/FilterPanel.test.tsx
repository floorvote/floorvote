import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { sortDescription, FilterDropdown, ActiveChip, SubjectFilterDropdown, type SubjectGroup } from './FilterPanel'
import { FILTER_ANY } from '../../../../shared/billFilter'
import { MAX_SUBJECT_FILTERS } from '../../../../shared/limits'

// jsdom performs no layout, so every element's real getBoundingClientRect()
// is all zeros — same limitation as the offsetHeight stub above, same fix:
// stub the geometry inputs (the real flip arithmetic in useMenuAlign/
// resolveMenuAlign still runs). Elements are told apart by role/tag, which
// is enough here since each test renders exactly one dropdown: its trigger
// (a <button>) and its open menu (role="group"/"radiogroup").
function rect(r: { left: number; right: number }) {
  return {
    left: r.left, right: r.right, top: 0, bottom: 20,
    width: r.right - r.left, height: 20, x: r.left, y: 0,
    toJSON() { return this },
  } as DOMRect
}

function stubMenuGeometry({
  innerWidth,
  triggerRect,
  menuWidth,
}: {
  innerWidth: number
  triggerRect: { left: number; right: number }
  menuWidth?: number
}) {
  const rectDescriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'getBoundingClientRect')
  const widthDescriptor = Object.getOwnPropertyDescriptor(window, 'innerWidth')

  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value: function (this: HTMLElement) {
      const role = this.getAttribute('role')
      if (menuWidth !== undefined && (role === 'group' || role === 'radiogroup')) {
        return rect({ left: 0, right: menuWidth })
      }
      if (this.tagName === 'BUTTON') return rect(triggerRect)
      return rect({ left: 0, right: 0 })
    },
  })
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth })

  return () => {
    if (rectDescriptor) Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', rectDescriptor)
    if (widthDescriptor) Object.defineProperty(window, 'innerWidth', widthDescriptor)
  }
}

function renderPanel(props: Partial<ComponentProps<typeof SubjectFilterDropdown>> = {}) {
  const defaults: ComponentProps<typeof SubjectFilterDropdown> = {
    subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    selectedSubjects: [],
    onSubjectChange: () => {},
  }
  return render(<SubjectFilterDropdown {...defaults} {...props} />)
}

// SubjectFilterDropdown's option list is virtualized (@tanstack/react-virtual):
// with staging heading toward ~13k subject terms, an unvirtualized list hangs
// the UI. jsdom performs no layout, so the scroll container's real
// clientHeight is 0 and the virtualizer would compute a 0-row viewport and render nothing —
// not just for the large synthetic lists below, but for every existing small
// list in this describe block too. Rather than mocking the virtualizer away
// (which would make it impossible to assert that a 2000-option panel renders
// only a handful of row nodes), stub clientHeight on HTMLElement.prototype to a
// realistic pixel value so the real virtualizer computes a real, bounded range
// — the same technique used in TanStack Virtual's own jsdom tests. (Before
// virtual-core 3.19 the viewport was read from offsetHeight; both are stubbed.)
function makeSubjectGroups(spec: Record<string, number>): SubjectGroup[] {
  return Object.entries(spec).map(([state, count]) => ({
    state,
    options: Array.from({ length: count }, (_, i) => ({
      value: `${state}:Subject ${i}`,
      label: `Subject ${i}`,
      count: count - i,
    })),
  }))
}

let restoreViewportHeight: (() => void) | undefined
beforeAll(() => {
  const props = ['clientHeight', 'offsetHeight'] as const
  const descriptors = props.map((prop) => Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop))
  for (const prop of props) Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 600 })
  restoreViewportHeight = () => {
    props.forEach((prop, i) => {
      const descriptor = descriptors[i]
      if (descriptor) Object.defineProperty(HTMLElement.prototype, prop, descriptor)
    })
  }
})
afterAll(() => { restoreViewportHeight?.() })

describe('FilterPanel primitives', () => {
  it('always-present dropdown has no top row — just options, nothing pre-checked', () => {
    render(<FilterDropdown placeholder="Status" options={[{ value: 'a' }, { value: 'b' }]} selected={[]} onChange={() => {}} multi />)
    fireEvent.click(screen.getByText('Status'))
    expect(screen.queryByText('Any')).toBeNull() // no top row for always-present dims
    expect(screen.getByText('a')).toBeTruthy()
    expect(screen.getAllByRole('checkbox').every(cb => !(cb as HTMLInputElement).checked)).toBe(true)
  })

  it('anyIsFilter dropdown selects the has-value sentinel when "Any" is clicked', () => {
    const onChange = vi.fn()
    render(<FilterDropdown placeholder="Position" options={[{ value: 'Support' }]} selected={[]} onChange={onChange} multi anyIsFilter counts={{ [FILTER_ANY]: 5, Support: 3 }} />)
    fireEvent.click(screen.getByText('Position'))
    fireEvent.click(screen.getByText('Any'))
    expect(onChange).toHaveBeenCalledWith([FILTER_ANY])
  })

  it('"Any" can be un-checked once active (toggles back to no filter)', () => {
    const onChange = vi.fn()
    render(<FilterDropdown placeholder="Position" options={[{ value: 'Support' }]} selected={[FILTER_ANY]} onChange={onChange} multi anyIsFilter counts={{ [FILTER_ANY]: 5 }} />)
    fireEvent.click(screen.getByRole('button')) // trigger reads "Position: Any" when active
    fireEvent.click(screen.getByText('Any'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('ActiveChip calls onRemove', () => {
    const onRemove = vi.fn()
    render(<ActiveChip label="RI" color="gray" onRemove={onRemove} />)
    fireEvent.click(screen.getByText('×'))
    expect(onRemove).toHaveBeenCalledOnce()
  })
})

// R4 follow-up: the first fix for "arrows scroll the bills table instead of
// moving between options" was wrongly applied to Picker.tsx. The Bills-page
// filter dropdowns (Status, Year, Position, Priority, Tag, custom fields) are
// actually FilterDropdown in this file, which had no focus-on-open, no arrow
// navigation, and no Escape handling at all — opening by click left focus on
// the trigger button, so ArrowUp/ArrowDown fell through to the page and
// scrolled the table.
describe('FilterDropdown — focus management on open (R4 follow-up)', () => {
  it('focuses the first option when the menu opens with no selection', () => {
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }]}
        selected={[]}
        onChange={() => {}}
        multi
      />,
    )
    fireEvent.click(screen.getByText('Status'))
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[0]).toHaveFocus()
  })

  it('focuses the checked option when the menu opens with a selection', () => {
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }]}
        selected={['b']}
        onChange={() => {}}
        multi
      />,
    )
    fireEvent.click(screen.getByRole('button')) // trigger reads "Status (1)" with a selection
    const checkboxes = screen.getAllByRole('checkbox')
    expect(checkboxes[1]).toHaveFocus()
  })

  it('focuses the checked "Any" row when it is active (anyIsFilter dropdowns)', () => {
    render(
      <FilterDropdown
        placeholder="Position"
        options={[{ value: 'Support' }]}
        selected={[FILTER_ANY]}
        onChange={() => {}}
        multi
        anyIsFilter
      />,
    )
    fireEvent.click(screen.getByRole('button')) // trigger reads "Position: Any" when active
    const checkboxes = screen.getAllByRole('checkbox') // Any, Support
    expect(checkboxes[0]).toHaveFocus()
  })
})

describe('FilterDropdown — keyboard navigation (R4 follow-up)', () => {
  it('lets arrow keys navigate immediately after a mouse-driven open, with no prior focus into the menu', async () => {
    const user = userEvent.setup()
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }, { value: 'c' }]}
        selected={[]}
        onChange={() => {}}
        multi
      />,
    )
    fireEvent.click(screen.getByText('Status')) // mouse-driven open — no manual focus into the menu
    const checkboxes = screen.getAllByRole('checkbox')
    await user.keyboard('{ArrowDown}')
    expect(checkboxes[1]).toHaveFocus()
  })

  it('ArrowDown/ArrowUp move focus between option inputs, wrapping at the ends', async () => {
    const user = userEvent.setup()
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }, { value: 'c' }]}
        selected={[]}
        onChange={() => {}}
        multi
      />,
    )
    fireEvent.click(screen.getByText('Status'))
    const checkboxes = screen.getAllByRole('checkbox')
    checkboxes[0].focus()
    await user.keyboard('{ArrowDown}')
    expect(checkboxes[1]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(checkboxes[2]).toHaveFocus()
    await user.keyboard('{ArrowDown}') // wraps past the last option to the first
    expect(checkboxes[0]).toHaveFocus()
    await user.keyboard('{ArrowUp}') // wraps past the first option to the last
    expect(checkboxes[2]).toHaveFocus()
  })

  it('Home/End jump focus to the first/last option', async () => {
    const user = userEvent.setup()
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }, { value: 'c' }]}
        selected={[]}
        onChange={() => {}}
        multi
      />,
    )
    fireEvent.click(screen.getByText('Status'))
    const checkboxes = screen.getAllByRole('checkbox')
    checkboxes[0].focus()
    await user.keyboard('{End}')
    expect(checkboxes[2]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(checkboxes[0]).toHaveFocus()
  })

  it('Escape closes the menu and restores focus to the trigger button', async () => {
    const user = userEvent.setup()
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }]}
        selected={[]}
        onChange={() => {}}
        multi
      />,
    )
    const trigger = screen.getByRole('button')
    fireEvent.click(trigger)
    expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('selection via change events still works after keyboard focus moves between options', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(
      <FilterDropdown
        placeholder="Status"
        options={[{ value: 'a' }, { value: 'b' }]}
        selected={[]}
        onChange={onChange}
        multi
      />,
    )
    fireEvent.click(screen.getByText('Status'))
    const checkboxes = screen.getAllByRole('checkbox')
    await user.keyboard('{ArrowDown}')
    expect(checkboxes[1]).toHaveFocus()
    fireEvent.click(checkboxes[1])
    expect(onChange).toHaveBeenCalledWith(['b'])
  })

  it('outside-mousedown close still works unchanged', () => {
    render(
      <div>
        <FilterDropdown
          placeholder="Status"
          options={[{ value: 'a' }]}
          selected={[]}
          onChange={() => {}}
          multi
        />
        <div data-testid="outside">outside</div>
      </div>,
    )
    fireEvent.click(screen.getByText('Status'))
    expect(screen.getByRole('checkbox')).toBeInTheDocument()
    fireEvent.mouseDown(screen.getByTestId('outside'))
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument()
  })
})

describe('SubjectFilterDropdown — horizontal resize', () => {
  it('widens the panel in response to a drag on the resize handle, and keeps the new width while the panel stays open', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const panel = screen.getByRole('group')
    const startWidth = panel.getBoundingClientRect().width || parseInt(getComputedStyle(panel).width, 10)
    const handle = screen.getByTestId('subject-panel-resize-handle')

    fireEvent.mouseDown(handle, { clientX: 100 })
    fireEvent.mouseMove(document, { clientX: 180, buttons: 1 })
    fireEvent.mouseUp(document)

    const endWidth = parseInt(getComputedStyle(panel).width, 10)
    expect(endWidth).toBeGreaterThan(startWidth)

    // Width persists across further interaction while the panel stays open
    // (e.g. typing into search) rather than snapping back.
    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'coun' } })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(endWidth)
  })

  it('terminates drag when mousemove fires with no button held (buttons: 0), and subsequent movement does not resize', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const panel = screen.getByRole('group')
    const startWidth = parseInt(getComputedStyle(panel).width, 10)
    const handle = screen.getByTestId('subject-panel-resize-handle')

    // Start drag
    fireEvent.mouseDown(handle, { clientX: 100 })

    // Move with button held to widen the panel
    fireEvent.mouseMove(document, { clientX: 150, buttons: 1 })
    const widthAfterMove = parseInt(getComputedStyle(panel).width, 10)
    expect(widthAfterMove).toBeGreaterThan(startWidth)

    // Move with no button held (simulates mouse released outside window)
    fireEvent.mouseMove(document, { clientX: 200, buttons: 0 })

    // Width should not change from the last valid drag position
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(widthAfterMove)

    // Further mousemove should not resize the panel (listeners should be cleaned up)
    fireEvent.mouseMove(document, { clientX: 250, buttons: 1 })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(widthAfterMove)
  })

  it('terminates drag when window loses focus (blur), and subsequent movement does not resize', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const panel = screen.getByRole('group')
    const startWidth = parseInt(getComputedStyle(panel).width, 10)
    const handle = screen.getByTestId('subject-panel-resize-handle')

    // Start drag
    fireEvent.mouseDown(handle, { clientX: 100 })

    // Move to widen the panel
    fireEvent.mouseMove(document, { clientX: 150, buttons: 1 })
    const widthAfterMove = parseInt(getComputedStyle(panel).width, 10)
    expect(widthAfterMove).toBeGreaterThan(startWidth)

    // Window loses focus
    fireEvent.blur(window)

    // Further mousemove should not resize the panel
    fireEvent.mouseMove(document, { clientX: 200, buttons: 1 })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(widthAfterMove)
  })
})

describe('SubjectFilterDropdown — resize handle keyboard accessibility', () => {
  it('is reachable by keyboard focus', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const handle = screen.getByTestId('subject-panel-resize-handle')
    handle.focus()
    expect(handle).toHaveFocus()
  })

  it('exposes an interactive ARIA role with aria-orientation and aria-valuenow/min/max', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const handle = screen.getByTestId('subject-panel-resize-handle')
    // role="slider" (not the APG's literal "separator") because aria-query
    // models `separator` as structure-only with no focusable/widget variant,
    // so eslint-plugin-jsx-a11y flags a focusable separator as a
    // non-interactive element with handlers — a linter-role-model gap, not
    // a real a11y issue. `slider` is the ARIA widget role for "a value
    // adjustable between a min and max via the keyboard," which this
    // control is, and it satisfies the lint rules honestly rather than
    // suppressing them. See the comment above the handle in FilterPanel.tsx.
    expect(handle).toHaveAttribute('role', 'slider')
    expect(handle).toHaveAttribute('aria-orientation', 'horizontal')
    expect(handle).toHaveAttribute('aria-valuemin', '220')
    expect(handle).toHaveAttribute('aria-valuemax', '480')
    expect(handle).toHaveAttribute('aria-valuenow', '220') // default width
    expect(handle).toHaveAttribute('aria-label')
  })

  it('ArrowRight widens the panel and ArrowLeft narrows it', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const panel = screen.getByRole('group')
    const handle = screen.getByTestId('subject-panel-resize-handle')
    const startWidth = parseInt(getComputedStyle(panel).width, 10)

    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    const widened = parseInt(getComputedStyle(panel).width, 10)
    expect(widened).toBeGreaterThan(startWidth)
    expect(handle).toHaveAttribute('aria-valuenow', String(widened))

    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    const narrowed = parseInt(getComputedStyle(panel).width, 10)
    expect(narrowed).toBeLessThan(widened)
  })

  it('clamps keyboard resizing to the 220–480px bounds', () => {
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const panel = screen.getByRole('group')
    const handle = screen.getByTestId('subject-panel-resize-handle')

    // Starts at the 220px minimum — narrowing further must not go below it.
    for (let i = 0; i < 5; i++) fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(220)
    expect(handle).toHaveAttribute('aria-valuenow', '220')

    // Home jumps straight to the min; End jumps straight to the max.
    fireEvent.keyDown(handle, { key: 'End' })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(480)
    expect(handle).toHaveAttribute('aria-valuenow', '480')

    // Widening past the max must not exceed it.
    for (let i = 0; i < 5; i++) fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(480)

    fireEvent.keyDown(handle, { key: 'Home' })
    expect(parseInt(getComputedStyle(panel).width, 10)).toBe(220)
    expect(handle).toHaveAttribute('aria-valuenow', '220')
  })
})

describe('SubjectFilterDropdown', () => {
  // The page decides whether to offer Subject (from the instance's subjectStates, since the counts load on demand), so
  // the control draws its trigger with no subjects loaded, and says so when opened.
  it('draws its trigger with no subjects loaded, and says there are none when opened', () => {
    renderPanel({ subjectGroups: [] })
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    const menu = screen.getByRole('group', { name: 'Subject' })
    expect(within(menu).getByText('No subjects.')).toBeInTheDocument()
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })

  it('shows a Loading row, and no options, while its counts load', () => {
    renderPanel({ loading: true })
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    const menu = screen.getByRole('group', { name: 'Subject' })
    expect(within(menu).getByText('Loading…')).toBeInTheDocument()
    expect(within(menu).queryByText('Counties')).toBeNull()
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })

  // A request for the counts can fail (the database's budget spent, D1 7429). Saying "No subjects." then would claim
  // the instance has none, when the counts just did not arrive.
  it('says the counts could not load, and offers no options, when their request failed', () => {
    renderPanel({ subjectGroups: [], loadFailed: true })
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    const menu = screen.getByRole('group', { name: 'Subject' })
    expect(within(menu).getByText('Couldn’t load subjects.')).toBeInTheDocument()
    expect(within(menu).queryByText('No subjects.')).toBeNull()
    expect(within(menu).queryAllByRole('checkbox')).toEqual([])
  })

  // A picked subject stays in the list at 0 (#1206), so rows can be present when the counts did not arrive: the
  // failure shows above them, as the 0s are then unknown rather than zero.
  it('says the counts could not load above the picked subjects it still lists', () => {
    const groups = [{ state: 'UT', options: [{ value: 'UT:Roads', label: 'Roads', count: 0 }] }]
    renderPanel({ subjectGroups: groups, selectedSubjects: ['UT:Roads'], loadFailed: true })
    fireEvent.click(screen.getByRole('button', { name: /^Subject/ }))
    const menu = screen.getByRole('group', { name: /^Subject/ })
    const message = within(menu).getByText('Couldn’t load subjects.')
    const box = within(menu).getByRole('checkbox', { name: /Roads/ })
    expect(box).toBeChecked()
    expect(message.compareDocumentPosition(box) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('shows Loading, not the failure, when the counts are asked for again while it is open', () => {
    const props = { subjectGroups: [], selectedSubjects: [], onSubjectChange: () => {} }
    const { rerender } = render(<SubjectFilterDropdown {...props} loadFailed />)
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    expect(screen.getByText('Couldn’t load subjects.')).toBeInTheDocument()
    rerender(<SubjectFilterDropdown {...props} loading />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('Couldn’t load subjects.')).toBeNull()
  })

  it('shows Loading, not "No subjects.", when a load after a failure starts in a menu that had counts land while open', () => {
    const groups = [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }]
    const props = { selectedSubjects: [], onSubjectChange: () => {} }
    const { rerender } = render(<SubjectFilterDropdown {...props} subjectGroups={groups} />)
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    expect(screen.getByText('Counties')).toBeInTheDocument()
    rerender(<SubjectFilterDropdown {...props} subjectGroups={groups} loading />) // a pick in it changed the filter
    expect(screen.getByText('Counties')).toBeInTheDocument()
    rerender(<SubjectFilterDropdown {...props} subjectGroups={[]} loadFailed />) // and that request failed
    expect(screen.getByText('Couldn’t load subjects.')).toBeInTheDocument()
    rerender(<SubjectFilterDropdown {...props} subjectGroups={[]} loading />) // the page asks again
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('No subjects.')).toBeNull()
  })

  it('keeps the list it showed while open when a new load starts, and shows Loading again after a reopen', () => {
    const { rerender } = renderPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Subject' }))
    expect(screen.getByText('Counties')).toBeInTheDocument()
    const props = { subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }], selectedSubjects: [], onSubjectChange: () => {} }
    rerender(<SubjectFilterDropdown {...props} loading />)
    expect(screen.getByText('Counties')).toBeInTheDocument()
    expect(screen.queryByText('Loading…')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Subject' })) // close
    fireEvent.click(screen.getByRole('button', { name: 'Subject' })) // reopen
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByText('Counties')).toBeNull()
  })

  it('says someone is about to use it on hover, on focus, and on open', () => {
    const onIntent = vi.fn()
    renderPanel({ onIntent })
    const button = screen.getByRole('button', { name: 'Subject' })
    // Each says so on its own (opening also moves focus into the menu, which may say it again; the page asks once).
    fireEvent.pointerEnter(button, { pointerType: 'mouse' })
    expect(onIntent).toHaveBeenCalled()
    onIntent.mockClear()
    fireEvent.focus(button)
    expect(onIntent).toHaveBeenCalled()
    onIntent.mockClear()
    fireEvent.click(button)
    expect(onIntent).toHaveBeenCalled()
  })

  it('renders a flat list with no state heading when only one state is present', () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByText('UT')).not.toBeInTheDocument()
    expect(screen.getByText('Counties')).toBeInTheDocument()
  })

  it('groups options under state headings when more than one state is present', () => {
    renderPanel({
      subjectGroups: [
        { state: 'NJ', options: [{ value: 'NJ:Education', label: 'Education', count: 4 }] },
        { state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] },
      ],
    })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('NJ')).toBeInTheDocument()
    expect(screen.getByText('UT')).toBeInTheDocument()
  })

  // The subject-exclusion warning ("Excludes all bills from ... those
  // legislatures do not publish subjects") was removed entirely, for every
  // combination of selected subjects and states in view.
  it('never renders a subject-exclusion notice, with or without a selection, single or multiple states', () => {
    renderPanel({
      selectedSubjects: ['UT:Counties'],
      subjectGroups: [
        { state: 'NJ', options: [{ value: 'NJ:Education', label: 'Education', count: 4 }] },
        { state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] },
      ],
    })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByText(/do not publish subjects/)).not.toBeInTheDocument()
    expect(screen.queryByText(/excludes all bills/i)).not.toBeInTheDocument()
  })

  it('toggles a subject on click', () => {
    const onSubjectChange = vi.fn()
    renderPanel({ onSubjectChange })
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByText('Counties'))
    expect(onSubjectChange).toHaveBeenCalledWith(['UT:Counties'])
  })
})

// Staging has ~7,000 distinct subject terms today, heading toward ~13,400.
// Opening the panel must stay instant regardless of option count, so the
// option list is virtualized and gets a persistent, always-on search field.
describe('SubjectFilterDropdown — virtualization and search', () => {
  it('renders only a small subset of row DOM nodes for a large option list', () => {
    const groups = makeSubjectGroups({ CA: 1000, TX: 1000 }) // 2000 options total
    renderPanel({ subjectGroups: groups })
    fireEvent.click(screen.getByRole('button'))
    const checkboxes = screen.getAllByRole('checkbox')
    // A 320px-tall panel with ~30px rows fits a few dozen rows at most, even
    // with virtualizer overscan — nowhere near all 2000 options.
    expect(checkboxes.length).toBeGreaterThan(0)
    expect(checkboxes.length).toBeLessThan(100)
  })

  it('narrows visible options by label, case-insensitively', () => {
    renderPanel({
      subjectGroups: [{
        state: 'UT',
        options: [
          { value: 'UT:Counties', label: 'Counties', count: 2 },
          { value: 'UT:Education', label: 'Education', count: 5 },
        ],
      }],
    })
    fireEvent.click(screen.getByRole('button'))
    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'COUN' } })
    expect(screen.getByText('Counties')).toBeInTheDocument()
    expect(screen.queryByText('Education')).not.toBeInTheDocument()
  })

  it('shows an empty-state message when the search matches nothing', () => {
    renderPanel()
    fireEvent.click(screen.getByRole('button'))
    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'zzz-no-match' } })
    expect(screen.queryByText('Counties')).not.toBeInTheDocument()
    expect(screen.getByText(/no subjects match/i)).toBeInTheDocument()
  })

  it('selecting an option still toggles it, and selection survives typing into and clearing the search field', () => {
    const groups: SubjectGroup[] = [{
      state: 'UT',
      options: [
        { value: 'UT:Counties', label: 'Counties', count: 2 },
        { value: 'UT:Education', label: 'Education', count: 5 },
      ],
    }]
    const onSubjectChange = vi.fn()
    const { rerender } = render(
      <SubjectFilterDropdown
        subjectGroups={groups}
        selectedSubjects={[]}
        onSubjectChange={onSubjectChange}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    fireEvent.click(screen.getByText('Counties'))
    expect(onSubjectChange).toHaveBeenCalledWith(['UT:Counties'])

    // Simulate the parent applying the change (this component is controlled).
    rerender(
      <SubjectFilterDropdown
        subjectGroups={groups}
        selectedSubjects={['UT:Counties']}
        onSubjectChange={onSubjectChange}
      />,
    )
    const isChecked = (label: string) =>
      (screen.getByText(label).closest('label')?.querySelector('input') as HTMLInputElement).checked

    expect(isChecked('Counties')).toBe(true)

    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'edu' } })
    expect(screen.queryByText('Counties')).not.toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: '' } })
    expect(isChecked('Counties')).toBe(true)
  })

  it('truncates a long subject label to a single line instead of wrapping', () => {
    const longLabel = 'Governor’s Office of Economic Opportunity and Interstate Commerce Regulation'
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 3 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const labelEl = screen.getByText(longLabel)
    const style = getComputedStyle(labelEl)
    expect(style.whiteSpace).toBe('nowrap')
    expect(style.overflow).toBe('hidden')
    expect(style.textOverflow).toBe('ellipsis')
  })

  it('puts the full, untruncated subject label in the title attribute for the native browser tooltip', () => {
    const longLabel = 'Department of Health and Human Services, Behavioral Health Division'
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 1 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    const labelEl = screen.getByText(longLabel)
    expect(labelEl).toHaveAttribute('title', longLabel)
  })

  it('still renders the count badge alongside a truncated long label', () => {
    const longLabel = 'Government Operations (State Issues) and Administrative Rulemaking Oversight'
    renderPanel({
      subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Long', label: longLabel, count: 42 }] }],
    })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(longLabel)).toBeInTheDocument()
    expect(screen.getByText('42')).toBeInTheDocument()
  })

  it('shows state headings only for groups with surviving matches after search; hides them when only one group survives', () => {
    renderPanel({
      subjectGroups: [
        { state: 'NJ', options: [{ value: 'NJ:Roads', label: 'Roads', count: 3 }] },
        { state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] },
      ],
    })
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText('NJ')).toBeInTheDocument()
    expect(screen.getByText('UT')).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'coun' } })
    // Only UT's group has a surviving match — heading noise for a single group
    // is dropped, matching the un-searched "single state, flat list" rule.
    expect(screen.queryByText('NJ')).not.toBeInTheDocument()
    expect(screen.queryByText('UT')).not.toBeInTheDocument()
    expect(screen.getByText('Counties')).toBeInTheDocument()
  })
})

// Both menus render `position: absolute; left: 0` relative to a wrapper the
// same width as the trigger button — fine when there's room, but it opens the
// menu off the right edge of the window for a trigger near it. The fix flips
// to `right: 0` (aligning the menu's right edge to the trigger's right edge)
// via the shared useMenuAlign hook (src/hooks/useMenuAlign.ts), so it must be
// exercised identically for both dropdowns.
describe('FilterDropdown — viewport edge flip', () => {
  it('right-aligns the menu when the trigger is near the right edge of the viewport', () => {
    const restore = stubMenuGeometry({ innerWidth: 800, triggerRect: { left: 700, right: 740 }, menuWidth: 200 })
    try {
      render(<FilterDropdown placeholder="Position" options={[{ value: 'Support' }]} selected={[]} onChange={() => {}} multi />)
      fireEvent.click(screen.getByText('Position'))
      const menu = screen.getByRole('group')
      expect(menu.style.right).toBe('0px')
      expect(menu.style.left).toBe('')
    } finally {
      restore()
    }
  })

  it('stays left-aligned when the trigger has room to the right', () => {
    const restore = stubMenuGeometry({ innerWidth: 800, triggerRect: { left: 20, right: 60 }, menuWidth: 200 })
    try {
      render(<FilterDropdown placeholder="Position" options={[{ value: 'Support' }]} selected={[]} onChange={() => {}} multi />)
      fireEvent.click(screen.getByText('Position'))
      const menu = screen.getByRole('group')
      expect(menu.style.left).toBe('0px')
      expect(menu.style.right).toBe('')
    } finally {
      restore()
    }
  })
})

describe('SubjectFilterDropdown — viewport edge flip', () => {
  it('right-aligns the menu when the trigger is near the right edge of the viewport', () => {
    const restore = stubMenuGeometry({ innerWidth: 800, triggerRect: { left: 700, right: 740 } })
    try {
      renderPanel({
        subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
      })
      fireEvent.click(screen.getByRole('button'))
      const panel = screen.getByRole('group')
      expect(panel.style.right).toBe('0px')
      expect(panel.style.left).toBe('')
    } finally {
      restore()
    }
  })

  // The flip decision must re-derive from the panel's *current* width, not
  // cache whatever it decided at mount — SubjectFilterDropdown's width
  // changes live via the drag-resize handle.
  it('re-derives the flip after a drag-resize widens the panel past the edge', () => {
    const restore = stubMenuGeometry({ innerWidth: 800, triggerRect: { left: 550, right: 590 } })
    try {
      renderPanel({
        subjectGroups: [{ state: 'UT', options: [{ value: 'UT:Counties', label: 'Counties', count: 2 }] }],
      })
      fireEvent.click(screen.getByRole('button'))
      // At the default width (220), the trigger at left=550 fits: 550+220=770 <= 792.
      let panel = screen.getByRole('group')
      expect(panel.style.left).toBe('0px')
      expect(panel.style.right).toBe('')

      const handle = screen.getByTestId('subject-panel-resize-handle')
      fireEvent.mouseDown(handle, { clientX: 100 })
      // Widens by 180px (220 -> 400): 550+400=950 > 792, must now flip.
      fireEvent.mouseMove(document, { clientX: 280, buttons: 1 })
      fireEvent.mouseUp(document)

      panel = screen.getByRole('group')
      expect(panel.style.right).toBe('0px')
      expect(panel.style.left).toBe('')
    } finally {
      restore()
    }
  })
})

// The API answers 400 past MAX_SUBJECT_FILTERS (#692), so the picker stops one
// short of sending it there. 80 options per state, every other one selected, so
// the virtualized window (the first couple of dozen rows) holds both checked
// and unchecked options.
describe('SubjectFilterDropdown — stops at the subject limit', () => {
  // The picked subjects list first, so the viewport is made tall enough here (every row renders) for the window to
  // hold both checked and unchecked options.
  let restoreHeight: (() => void) | undefined
  beforeAll(() => {
    const descriptors = (['clientHeight', 'offsetHeight'] as const).map(prop => [prop, Object.getOwnPropertyDescriptor(HTMLElement.prototype, prop)] as const)
    for (const [prop] of descriptors) Object.defineProperty(HTMLElement.prototype, prop, { configurable: true, value: 6000 })
    restoreHeight = () => { for (const [prop, d] of descriptors) if (d) Object.defineProperty(HTMLElement.prototype, prop, d) }
  })
  afterAll(() => { restoreHeight?.() })
  const HINT = `You can pick up to ${MAX_SUBJECT_FILTERS} subjects.`
  const everyOther = (state: string, n: number) => Array.from({ length: n }, (_, i) => `${state}:Subject ${i * 2}`)
  const rows = () => screen.getAllByRole('checkbox') as HTMLInputElement[]
  const unchecked = () => rows().filter(box => !box.checked)
  const checked = () => rows().filter(box => box.checked)

  function renderAt(selected: string[], onSubjectChange: (v: string[]) => void = () => {}, groups = makeSubjectGroups({ UT: 80 })) {
    const utils = render(
      <SubjectFilterDropdown subjectGroups={groups} selectedSubjects={selected} onSubjectChange={onSubjectChange} />,
    )
    fireEvent.click(screen.getByRole('button'))
    const rerenderWith = (next: string[]) => utils.rerender(
      <SubjectFilterDropdown subjectGroups={groups} selectedSubjects={next} onSubjectChange={onSubjectChange} />,
    )
    return { ...utils, rerenderWith }
  }

  it('lets the last allowed subject be picked: with one below the cap, nothing is disabled and no hint shows', () => {
    const selected = everyOther('UT', MAX_SUBJECT_FILTERS - 1)
    const onSubjectChange = vi.fn()
    renderAt(selected, onSubjectChange)
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => !box.disabled)).toBe(true)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()

    fireEvent.click(screen.getByText('Subject 1'))
    expect(onSubjectChange).toHaveBeenCalledTimes(1)
    expect(onSubjectChange.mock.calls[0][0]).toHaveLength(MAX_SUBJECT_FILTERS)
  })

  it('disables every unchecked option at the cap and says why', () => {
    renderAt(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(screen.getByText(HINT)).toBeInTheDocument()
  })

  it('keeps the selected options enabled at the cap, so any of them can be unchecked', () => {
    renderAt(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(checked().length).toBeGreaterThan(0)
    expect(checked().every(box => !box.disabled)).toBe(true)
  })

  it('does not select a 41st subject when a disabled option is clicked', () => {
    const onSubjectChange = vi.fn()
    renderAt(everyOther('UT', MAX_SUBJECT_FILTERS), onSubjectChange)
    fireEvent.click(screen.getByText('Subject 1'))
    expect(onSubjectChange).not.toHaveBeenCalled()
  })

  it('re-enables the rest and hides the hint once one of the 40 is unchecked', () => {
    const selected = everyOther('UT', MAX_SUBJECT_FILTERS)
    const onSubjectChange = vi.fn()
    const { rerenderWith } = renderAt(selected, onSubjectChange)

    fireEvent.click(screen.getByText('Subject 0'))
    const next = onSubjectChange.mock.calls[0][0] as string[]
    expect(next).toHaveLength(MAX_SUBJECT_FILTERS - 1)

    rerenderWith(next)
    expect(unchecked().every(box => !box.disabled)).toBe(true)
    expect(screen.queryByText(HINT)).not.toBeInTheDocument()
  })

  it('counts selected subjects across all states, not per state', () => {
    // 20 from each of two states: neither state is near 40 alone.
    const selected = [...everyOther('NJ', MAX_SUBJECT_FILTERS / 2), ...everyOther('UT', MAX_SUBJECT_FILTERS / 2)]
    renderAt(selected, () => {}, makeSubjectGroups({ NJ: 40, UT: 40 }))
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(screen.getByText(HINT)).toBeInTheDocument()
  })

  it('leaves the trigger count unchanged at the cap', () => {
    renderAt(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(screen.getByRole('button', { name: new RegExp(`\\(${MAX_SUBJECT_FILTERS}\\)$`) })).toBeInTheDocument()
  })

  it('keeps the options disabled while a search narrows the list, because the cap is on the selection', () => {
    renderAt(everyOther('UT', MAX_SUBJECT_FILTERS))
    fireEvent.change(screen.getByPlaceholderText(/search subjects/i), { target: { value: 'Subject 1' } })
    expect(unchecked().length).toBeGreaterThan(0)
    expect(unchecked().every(box => box.disabled)).toBe(true)
  })

  it('shows how far over a saved view or link already is, and still lets its subjects be unchecked', () => {
    const over = MAX_SUBJECT_FILTERS + 3
    const onSubjectChange = vi.fn()
    const { rerenderWith } = renderAt(everyOther('UT', over), onSubjectChange)
    expect(unchecked().every(box => box.disabled)).toBe(true)
    expect(checked().every(box => !box.disabled)).toBe(true)
    expect(screen.getByText(`${HINT} This filter has ${over}. Remove 3 to continue.`)).toBeInTheDocument()

    fireEvent.click(screen.getByText('Subject 0'))
    expect(onSubjectChange).toHaveBeenCalledTimes(1)
    expect((onSubjectChange.mock.calls[0][0] as string[]).length).toBe(over - 1)

    // Three removals later it is back at the cap: still full, but no overage to explain.
    rerenderWith(everyOther('UT', MAX_SUBJECT_FILTERS))
    expect(screen.getByText(HINT)).toBeInTheDocument()
    expect(screen.queryByText(/This filter has/)).not.toBeInTheDocument()
  })
})

describe('Bills sort hint', () => {
  const HINT = 'Bills from current sessions are listed first, then past sessions, most recent first.'

  it('explains which sessions come first in the default order', async () => {
    const user = userEvent.setup()
    render(<>{sortDescription('default', 'Position', 'Relevance')}</>)
    const session = screen.getByRole('button', { name: 'Session' })
    expect(session).toHaveAccessibleDescription(HINT)
    await user.click(session)
    expect(screen.getByRole('tooltip')).toHaveTextContent(HINT)
    expect(screen.getByRole('tooltip')).not.toHaveTextContent(/draft/i)
  })

  it('says drafts sort with current sessions when the instance has drafts', () => {
    render(<>{sortDescription('default', 'Position', 'Relevance', true)}</>)
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(`${HINT} Draft bills are listed with current ones.`)
  })

  it('shows Session after a selected sort column', () => {
    const { container } = render(<>{sortDescription('priority', 'Position', 'Relevance')}</>)
    expect(container).toHaveTextContent('Priority → Session')
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(HINT)
  })

  it.each(['year', 'session'] as const)('keeps the Session label and hover when the %s column is picked, in either direction', col => {
    const { container } = render(<>{sortDescription(col, 'Position', 'Relevance', true)}</>)
    expect(container).toHaveTextContent(/^Sorted by: Session.* → Priority → Position/)
    expect(container).not.toHaveTextContent('Year')
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(`${HINT} Draft bills are listed with current ones.`)
  })

  const REVERSED = 'Bills from past sessions are listed first, oldest first, then current sessions.'

  it.each(['year', 'session'] as const)('reverses the hover when the %s column is sorted ascending', async col => {
    const user = userEvent.setup()
    render(<>{sortDescription(col, 'Position', 'Relevance', false, 'asc')}</>)
    const session = screen.getByRole('button', { name: 'Session' })
    expect(session).toHaveAccessibleDescription(REVERSED)
    await user.click(session)
    expect(screen.getByRole('tooltip')).toHaveTextContent(REVERSED)
  })

  it('says drafts sort with current sessions in the reversed hover too', () => {
    render(<>{sortDescription('year', 'Position', 'Relevance', true, 'asc')}</>)
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(`${REVERSED} Draft bills are listed with current ones.`)
  })

  it('keeps the default hover when the Session column is sorted descending', () => {
    render(<>{sortDescription('year', 'Position', 'Relevance', false, 'desc')}</>)
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(HINT)
  })

  it.each(['priority', 'default'] as const)('keeps the default hover when %s leads, whatever its direction', col => {
    render(<>{sortDescription(col, 'Position', 'Relevance', false, 'asc')}</>)
    expect(screen.getByRole('button', { name: 'Session' })).toHaveAccessibleDescription(HINT)
  })
})
