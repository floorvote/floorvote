import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import TagTaxonomyTable from './TagTaxonomyTable'
import type { TaxonomyRow } from './taxonomyRows'
import { color } from '../../styles/tokens'

/** Wrapper that owns the rows, the way Config.tsx will. */
function Harness({ initial, onRows }: { initial: TaxonomyRow[]; onRows?: (r: TaxonomyRow[]) => void }) {
  const [rows, setRows] = useState<TaxonomyRow[]>(initial)
  return (
    <TagTaxonomyTable
      rows={rows}
      idPrefix="t"
      onChange={next => { setRows(next); onRows?.(next) }}
    />
  )
}

const tagFields = () => screen.getAllByLabelText(/^Tag name, row/)

// jsdom does not populate DataTransfer the way a real browser drag does, so a
// bare object standing in for it is passed through and read back by the
// component's own handlers — same helper ViewSwitcher.test.tsx uses for its
// saved-views reorder, since both components now read the source index back
// from dataTransfer rather than trusting state alone.
function fakeDataTransfer() {
  let stored = ''
  return {
    effectAllowed: '',
    dropEffect: '',
    setData: (_type: string, value: string) => { stored = value },
    getData: () => stored,
  }
}

describe('TagTaxonomyTable', () => {
  // An inline `outline: 'none'` beat the global *:focus-visible ring. The
  // fields fill their cells inside the table's overflow:hidden box, so the ring
  // is drawn inside them. jsdom can't evaluate :focus-visible, so pin the style.
  it('leaves every field to the keyboard focus ring, drawn inside the field', () => {
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    const fields = [...tagFields(), ...screen.getAllByLabelText(/^Description, row/)]
    expect(fields).toHaveLength(4)
    for (const field of fields) {
      expect(field.style.outline).toBe('')
      expect(field.style.outlineOffset).toBe('-2px')
    }
  })

  it('renders a field per row plus one trailing blank', () => {
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    expect(tagFields()).toHaveLength(2)
    expect(tagFields()[0]).toHaveValue('Elections')
    expect(tagFields()[1]).toHaveValue('')
  })

  it('Return from the tag field opens a new row below', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    await user.click(tagFields()[0])
    await user.keyboard('{Enter}')
    expect(tagFields()).toHaveLength(3)
    expect(tagFields()[1]).toHaveFocus()
  })

  it('Backspace on a wholly empty row deletes it', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: '', description: '' },
    ]} />)
    await user.click(tagFields()[1])
    await user.keyboard('{Backspace}')
    expect(tagFields()).toHaveLength(2)
    expect(tagFields()[0]).toHaveFocus()
  })




  it('two consecutive Returns in the trailing blank row never produce more than one blank row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    // displayed is [Elections, <blank>]; focus the trailing blank.
    await user.click(tagFields()[1])
    await user.keyboard('{Enter}')
    await user.keyboard('{Enter}')
    // A surplus blank would not be the last index, so it would sprout a grip
    // and an ordinal and become reorderable — the same harm the "+ Add tag"
    // fix already addressed, reached here by keyboard instead.
    expect(tagFields().map(f => (f as HTMLInputElement).value)).toEqual(['Elections', ''])
  })

  it('the delete button removes its row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    await user.click(screen.getByRole('button', { name: 'Delete row 1' }))
    expect(tagFields()[0]).toHaveValue('Housing')
  })

  it('names a duplicate in the cell that has it, on every colliding row', () => {
    render(<Harness initial={[
      { name: 'Elections', description: 'voting' },
      { name: 'Housing', description: '' },
      { name: 'elections', description: 'local admin' },
    ]} />)
    expect(screen.getAllByText('Duplicate')).toHaveLength(2)
    expect(tagFields()[0]).toHaveAttribute('aria-invalid', 'true')
    expect(tagFields()[1]).not.toHaveAttribute('aria-invalid')
  })

  it('describes the flagged field with its own message', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Elections', description: '' },
    ]} />)
    // A token list, not a single id: every reorderable row's fields also point
    // at the shared reorder-shortcut hint, and a flagged row points at both.
    const describedBy = tagFields()[0].getAttribute('aria-describedby')?.split(' ') ?? []
    const texts = describedBy.map(id => document.getElementById(id)?.textContent ?? '')
    expect(texts.some(t => t.includes('Duplicate'))).toBe(true)
  })

  it('raises "Needs a name" when a description is typed into a nameless row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: '', description: '' }]} />)
    expect(screen.queryByText('Needs a name')).not.toBeInTheDocument()
    await user.type(screen.getAllByLabelText(/^Description, row/)[0], 'broadband')
    expect(screen.getByText('Needs a name')).toBeInTheDocument()
  })

  it('shows no warning on a wholly empty row', () => {
    render(<Harness initial={[{ name: '', description: '' }]} />)
    expect(screen.queryByText('Needs a name')).not.toBeInTheDocument()
    expect(screen.queryByText('Duplicate')).not.toBeInTheDocument()
  })

  it('Tab crosses Tag then Description then the next row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    await user.click(tagFields()[0])
    await user.tab()
    expect(screen.getAllByLabelText(/^Description, row/)[0]).toHaveFocus()
    await user.tab()
    // The delete button sits between the description and the next row's tag.
    await user.tab()
    expect(tagFields()[1]).toHaveFocus()
  })

  it('reports edits through onChange', async () => {
    const user = userEvent.setup()
    const onRows = vi.fn()
    render(<Harness initial={[{ name: '', description: '' }]} onRows={onRows} />)
    await user.type(tagFields()[0], 'Courts')
    expect(onRows).toHaveBeenCalled()
    expect(onRows.mock.calls[onRows.mock.calls.length - 1][0][0].name).toBe('Courts')
  })

  it('renders the tag name as a textarea so long names wrap', () => {
    render(<TagTaxonomyTable rows={[{ name: 'Document Preparation, Domestic Partnerships & Lockbox', description: 'x' }]} onChange={() => {}} idPrefix="t" />)
    const field = screen.getByLabelText('Tag name, row 1')
    expect(field.tagName).toBe('TEXTAREA')
  })

  it('does not insert a newline when Enter is pressed in a tag name', () => {
    const onChange = vi.fn()
    render(<TagTaxonomyTable rows={[{ name: 'Elections', description: '' }]} onChange={onChange} idPrefix="t" />)
    const field = screen.getByLabelText('Tag name, row 1')
    fireEvent.keyDown(field, { key: 'Enter' })
    expect((field as HTMLTextAreaElement).value).not.toContain('\n')
  })

  it('grows the description textarea to fit its value on first render, without any input event', () => {
    const longDescription =
      'This is a long, wrapping description that spans several lines of text so that a ' +
      'single default row of height would clip most of it from view unless the textarea ' +
      'grows to fit the content as soon as it is mounted, before the user ever types.'
    render(<Harness initial={[{ name: 'Elections', description: longDescription }]} />)
    const textarea = screen.getAllByLabelText(/^Description, row/)[0] as HTMLTextAreaElement
    // jsdom always reports scrollHeight as 0, so this can't check a real pixel
    // value — it checks that the mount-time effect actually assigned an inline
    // height at all, rather than leaving the browser default (an empty string).
    expect(textarea.style.height).not.toBe('')
    expect(textarea.style.height).toMatch(/^\d+(\.\d+)?px$/)
  })

  it('recomputes every textarea height when a row is split, even though the joined dependency string is unchanged', () => {
    // The invariant: the resize effect's dependency must preserve the SHAPE of
    // the description array, not just its concatenated characters. A one-row
    // description "P<SEP>Q" and a two-row split into "P" / "Q" flatten to the
    // same text, so any dependency built by joining descriptions on a single
    // character fails to distinguish them for whichever character it picks —
    // and then a split, insert, or delete across that boundary leaves stale
    // textarea heights with no re-render to fix them. SEP is an ordinary
    // space: nothing here depends on matching the component's internals,
    // because a shape-preserving dependency (JSON.stringify) collides for no
    // separator at all.
    const SEP = ' '
    const onChange = vi.fn()
    const { rerender } = render(
      <TagTaxonomyTable
        rows={[{ name: 'A', description: `P${SEP}Q` }]}
        onChange={onChange}
        idPrefix="t"
      />,
    )
    const textareas = () => screen.getAllByLabelText(/^Description, row/) as HTMLTextAreaElement[]

    // Clear the heights the mount-time effect set, so we can tell whether the
    // effect runs again (and reassigns them) after the rerender below.
    textareas().forEach(ta => { ta.style.height = '' })

    rerender(
      <TagTaxonomyTable
        rows={[{ name: 'A', description: 'P' }, { name: 'B', description: 'Q' }]}
        onChange={onChange}
        idPrefix="t"
      />,
    )

    // The single row was split into two — every description actually
    // changed — so the resize effect must have run again and reassigned
    // every textarea's height.
    textareas().forEach(ta => expect(ta.style.height).not.toBe(''))
  })
})

describe('TagTaxonomyTable — narrow layout', () => {
  // jsdom never evaluates @media queries or computes layout, so nothing here
  // can assert that rows actually stack at 375px. What this pins instead is
  // the contract between the markup and web/src/styles/mobile.css's narrow
  // rules for `.tag-table`: that the class hooks the stylesheet selects on
  // are present, on the elements the stylesheet's selectors expect, in the
  // structural positions those selectors rely on (".tag-table .tag-table-row"
  // for each grid row, "> :nth-child(2)" landing on the Tag column in both
  // the header and body rows, and every row's leading cell — header, real
  // row, and trailing blank alike — carrying `.tag-table-reorder` so all
  // three are removed from grid placement the same way). If a future edit renames
  // a class, reorders the columns, wraps a row in an extra element, or
  // reintroduces an unhidden leading placeholder, this test breaks even
  // though jsdom can't see the resulting visual layout.
  it('exposes the class hooks mobile.css targets, on the elements and positions its selectors expect', () => {
    render(<Harness initial={[{ name: 'Elections', description: 'voting' }]} />)

    // `.tag-table` is the outer bordered div the stylesheet scopes off of.
    const table = document.querySelector('.tag-table')
    expect(table).toBeInTheDocument()

    // `.tag-table-row` must match one row per grid row (header + each
    // displayed row, including the trailing blank) — the class the
    // narrow-width rule uses to collapse each row's grid-template-columns.
    // Row-specific rather than positional (the old `.tag-table > div`) so
    // that a drop indicator inserted as a sibling of the rows is never
    // mistaken for one.
    const rows = document.querySelectorAll('.tag-table-row')
    expect(rows.length).toBe(3) // header + Elections row + trailing blank

    // `.tag-table-row > :nth-child(2)` must land on the Tag column in
    // every row so the narrow rule can span it full-width. In the header
    // that's the "Tag" label; in a body row it's the div wrapping the name
    // input.
    const headerSecondChild = rows[0].children[1]
    expect(headerSecondChild).toHaveTextContent('Tag')

    const bodyRowSecondChild = rows[1].children[1]
    expect(bodyRowSecondChild.querySelector('textarea[aria-label^="Tag name"]')).toBeInTheDocument()

    // `.tag-table-reorder` must sit on the grip/ordinal cell the narrow rule
    // hides — and only on that cell, not on the whole row, or hiding it
    // would take the Tag/Description columns down with it. (The class is no
    // longer unique to this cell — see below — so scope the query to the
    // real row rather than using the first document-wide match.)
    const reorderCell = rows[1].children[0]
    expect(reorderCell).toHaveClass('tag-table-reorder')
    expect(reorderCell?.textContent).toContain('⠿')

    // The header's leading placeholder and the trailing blank row's leading
    // placeholder must carry the same class as the real grip: `display:
    // none` removes a grid item from placement entirely, so if either of
    // these is missing the class it keeps claiming column 1 of row 1 and
    // grid auto-placement pushes the rest of that row into a broken
    // three-row stack instead of matching the two-row shape every other row
    // gets. All three leading cells — header, real row, trailing row — must
    // stack identically.
    expect(rows[0].children[0]).toHaveClass('tag-table-reorder')
    expect(rows[2].children[0]).toHaveClass('tag-table-reorder')
    expect(document.querySelectorAll('.tag-table-reorder')).toHaveLength(3)
  })
})

describe('TagTaxonomyTable — reordering', () => {
  it('Alt+ArrowDown moves the focused row down', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    await user.click(tagFields()[0])
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(tagFields()[0]).toHaveValue('Housing')
    expect(tagFields()[1]).toHaveValue('Elections')
  })

  it('Alt+ArrowUp moves the focused row up', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    await user.click(tagFields()[1])
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(tagFields()[0]).toHaveValue('Housing')
  })

  it('does nothing at the ends of the list', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    await user.click(tagFields()[0])
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(tagFields()[0]).toHaveValue('Elections')
  })

  it('announces the new position in a live region', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    await user.click(tagFields()[0])
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    // Two tags, so "of 2" — the trailing blank is not a tag, carries no
    // ordinal, and cannot be moved onto, so counting it would announce a
    // position the visible ordinals never show.
    expect(screen.getByRole('status')).toHaveTextContent('Elections moved to position 2 of 2')
  })

  it('returns focus to the column the move was initiated from', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: 'voting' },
      { name: 'Housing', description: 'zoning' },
    ]} />)
    const descriptions = () => screen.getAllByLabelText(/^Description, row/)
    await user.click(descriptions()[0])
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    // Elections is now row 2; focus must still be in the description column,
    // not thrown back to the name field a Tab away.
    expect(descriptions()[1]).toHaveFocus()
    expect(descriptions()[1]).toHaveValue('voting')
  })

  it('accepts a drop anywhere on the destination row, not only on its 34px grip', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} />)
    // .tag-table-row is the header followed by one row per displayed row.
    const gridRows = document.querySelectorAll('.tag-table-row')
    const courtsGrip = gridRows[3].children[0]
    const dataTransfer = fakeDataTransfer()

    fireEvent.dragStart(courtsGrip, { dataTransfer })

    // The whole row must advertise itself as a drop target: without a
    // preventDefault on dragover the browser shows "no drop allowed" over the
    // ~90% of the row that is not the grip. fireEvent returns false when the
    // event was cancelled.
    expect(fireEvent.dragOver(tagFields()[0], { dataTransfer })).toBe(false)

    // Release over row 1's NAME FIELD — the visible bulk of the row — rather
    // than its grip.
    fireEvent.drop(tagFields()[0], { dataTransfer })

    expect(tagFields().map(f => (f as HTMLInputElement).value))
      .toEqual(['Courts', 'Elections', 'Housing', ''])
  })

  it('leaves an ordinary drag (no reorder in progress) entirely to the browser', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    // No dragStart fired on any grip first, so dragFrom is null — this drag
    // did not originate from the reorder grip (e.g. the user selected text
    // elsewhere on the page and is dragging it toward a description
    // textarea). The row must not call preventDefault in that case, or the
    // browser's native "insert at caret" drop behavior breaks. fireEvent
    // returns true when the event was NOT cancelled.
    expect(fireEvent.dragOver(tagFields()[0])).toBe(true)
  })

  it('shows the drop indicator before the hovered row, but not at the drag source or the row right after it (the no-op positions)', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} />)
    const rows = () => document.querySelectorAll('.tag-table-row')
    const dataTransfer = fakeDataTransfer()
    // Drag "Elections" (displayed index 0, the first body row).
    fireEvent.dragStart(rows()[1].children[0], { dataTransfer })

    // The dragged row itself gets the opacity treatment while dragging.
    expect(rows()[1]).toHaveStyle({ opacity: '0.4' })

    // Hovering row C (Courts, displayed index 2) shows the indicator
    // immediately before it.
    fireEvent.dragOver(rows()[3], { dataTransfer })
    const indicators = document.querySelectorAll('.tag-table-drop-indicator')
    expect(indicators).toHaveLength(1)
    const indicator = indicators[0]
    // Geometry the brief specified.
    expect(indicator).toHaveStyle({ height: '2px', margin: '0px 12px', background: color.accentBlue })
    // Position: a sibling sitting immediately before the Courts row and
    // immediately after the Housing row — not merely present somewhere.
    expect(indicator.nextElementSibling).toBe(rows()[3])
    expect(indicator.previousElementSibling).toBe(rows()[2])

    // Hovering the drag source itself is a no-op position: no indicator.
    fireEvent.dragOver(rows()[1], { dataTransfer })
    expect(document.querySelector('.tag-table-drop-indicator')).not.toBeInTheDocument()

    // Hovering the row right after the source (Housing) is also a no-op
    // position — dropping there would just swap the two rows right back.
    fireEvent.dragOver(rows()[2], { dataTransfer })
    expect(document.querySelector('.tag-table-drop-indicator')).not.toBeInTheDocument()

    // dragEnd clears both the indicator and the source's opacity.
    fireEvent.dragOver(rows()[3], { dataTransfer })
    expect(document.querySelector('.tag-table-drop-indicator')).toBeInTheDocument()
    fireEvent.dragEnd(rows()[1])
    expect(document.querySelector('.tag-table-drop-indicator')).not.toBeInTheDocument()
    expect(rows()[1]).toHaveStyle({ opacity: '1' })
  })

  it('dropping on a row inserts the dragged row before it', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} />)
    const rows = () => document.querySelectorAll('.tag-table-row')
    const dataTransfer = fakeDataTransfer()
    // Drag Courts (displayed index 2) and drop it on Elections (index 0).
    fireEvent.dragStart(rows()[3].children[0], { dataTransfer })
    fireEvent.dragOver(rows()[1], { dataTransfer })
    fireEvent.drop(rows()[1], { dataTransfer })

    expect(tagFields().map(f => (f as HTMLInputElement).value))
      .toEqual(['Courts', 'Elections', 'Housing', ''])
  })

  it('hovering the trailing blank shows the indicator above it, and dropping there moves the dragged row to the last real position', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} />)
    const rows = () => document.querySelectorAll('.tag-table-row')
    const dataTransfer = fakeDataTransfer()
    // Drag Elections (displayed index 0) over the trailing blank row.
    fireEvent.dragStart(rows()[1].children[0], { dataTransfer })
    fireEvent.dragOver(rows()[4], { dataTransfer })
    expect(document.querySelectorAll('.tag-table-drop-indicator')).toHaveLength(1)

    fireEvent.drop(rows()[4], { dataTransfer })

    // Elections lands at the last REAL position — immediately before the
    // trailing blank, not after it (the blank stays last).
    expect(tagFields().map(f => (f as HTMLInputElement).value))
      .toEqual(['Housing', 'Courts', 'Elections', ''])
  })

  it('the trailing blank cannot be dragged, and a drop on it never lands a row after it or moves the blank itself', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    const rows = () => document.querySelectorAll('.tag-table-row')
    // displayed is [Elections, Housing, <blank>] — the blank is the 4th grid row.
    const blankRow = rows()[3]
    expect(blankRow.querySelector('[draggable="true"]')).not.toBeInTheDocument()

    // Dropping the last real row (Housing) on the blank is a no-op: nothing
    // can land after the blank, and the blank never changes position.
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[2].children[0], { dataTransfer })
    fireEvent.dragOver(blankRow, { dataTransfer })
    fireEvent.drop(blankRow, { dataTransfer })
    expect(tagFields().map(f => (f as HTMLInputElement).value)).toEqual(['Elections', 'Housing', ''])
  })

  it('numbers every row', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
  })

  it('the trailing blank row cannot be moved with Alt+ArrowUp', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    // displayed is [Elections, Housing, <blank>] — focus the blank at the end.
    const fields = tagFields()
    expect(fields).toHaveLength(3)
    await user.click(fields[2])
    await user.keyboard('{Alt>}{ArrowUp}{/Alt}')
    const after = tagFields()
    expect(after).toHaveLength(3)
    expect(after[0]).toHaveValue('Elections')
    expect(after[1]).toHaveValue('Housing')
    expect(after[2]).toHaveValue('')
  })

  it('moving the last real row down does not push it past the trailing blank', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    // displayed is [Elections, Housing, <blank>] — Housing is the last real row.
    const fields = tagFields()
    expect(fields).toHaveLength(3)
    await user.click(fields[1])
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    const after = tagFields()
    expect(after).toHaveLength(3)
    expect(after[0]).toHaveValue('Elections')
    expect(after[1]).toHaveValue('Housing')
    expect(after[2]).toHaveValue('')
  })
})

describe('TagTaxonomyTable — drag-drop outcomes', () => {
  // Pins the exact resulting order for each drag/drop pairing, not just that
  // the indicator appeared in the right place. moveRow splices the source
  // OUT before inserting at the target, so a naive "drop on row i inserts at
  // i" call site is off by one on every downward drag: removing the source
  // shifts every later row up one, landing the dragged row AFTER row i
  // instead of before it, even though the indicator promised "before".
  function setup() {
    return render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} />)
  }
  const rows = () => document.querySelectorAll('.tag-table-row')
  const values = () => tagFields().map(f => (f as HTMLInputElement).value)

  it('drag Elections (row 1), drop on Courts (row 3) inserts Elections immediately before Courts', () => {
    setup()
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[1].children[0], { dataTransfer }) // Elections
    fireEvent.dragOver(rows()[3], { dataTransfer }) // Courts
    fireEvent.drop(rows()[3], { dataTransfer })
    expect(values()).toEqual(['Housing', 'Elections', 'Courts', ''])
  })

  it('drag Courts (row 3), drop on Elections (row 1) inserts Courts immediately before Elections', () => {
    setup()
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[3].children[0], { dataTransfer }) // Courts
    fireEvent.dragOver(rows()[1], { dataTransfer }) // Elections
    fireEvent.drop(rows()[1], { dataTransfer })
    expect(values()).toEqual(['Courts', 'Elections', 'Housing', ''])
  })

  it('drag Elections (row 1), drop on the trailing blank lands Elections in the last real position, blank still last', () => {
    setup()
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[1].children[0], { dataTransfer }) // Elections
    fireEvent.dragOver(rows()[4], { dataTransfer }) // trailing blank
    fireEvent.drop(rows()[4], { dataTransfer })
    expect(values()).toEqual(['Housing', 'Courts', 'Elections', ''])
  })

  it('drag Housing (row 2), drop on Courts (row 3) is a no-op: dropping a row onto the one immediately below it suppresses the indicator and changes nothing', () => {
    const onRows = vi.fn()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} onRows={onRows} />)
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[2].children[0], { dataTransfer }) // Housing
    fireEvent.dragOver(rows()[3], { dataTransfer }) // Courts — no-op position
    expect(document.querySelector('.tag-table-drop-indicator')).not.toBeInTheDocument()
    fireEvent.drop(rows()[3], { dataTransfer })
    expect(values()).toEqual(['Elections', 'Housing', 'Courts', ''])
    expect(onRows).not.toHaveBeenCalled()
  })

  it('drag Courts (row 3), drop on the trailing blank is a no-op: unchanged, no callback fired', () => {
    const onRows = vi.fn()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
      { name: 'Courts', description: '' },
    ]} onRows={onRows} />)
    const dataTransfer = fakeDataTransfer()
    fireEvent.dragStart(rows()[3].children[0], { dataTransfer }) // Courts
    fireEvent.dragOver(rows()[4], { dataTransfer }) // trailing blank — no-op position
    expect(document.querySelector('.tag-table-drop-indicator')).not.toBeInTheDocument()
    fireEvent.drop(rows()[4], { dataTransfer })
    expect(values()).toEqual(['Elections', 'Housing', 'Courts', ''])
    expect(onRows).not.toHaveBeenCalled()
  })
})

describe('TagTaxonomyTable — header sort', () => {
  function sortButton() {
    // The accessible name now leads with the visible "Tag" text (see the
    // Label-in-Name fix below), rather than an aria-label that hid it.
    return screen.getByRole('button', { name: /^Tag,/i })
  }

  it('shows one arrow after the label: hidden idle, half strength on hover, full when sorted', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Mango', description: '' },
      { name: 'Apple', description: '' },
      { name: 'Zoning', description: '' },
    ]} />)
    const arrow = () => sortButton().querySelector('[aria-hidden="true"]') as HTMLElement
    expect(sortButton().textContent).not.toContain('▲▼')
    expect(arrow().parentElement).toHaveStyle({ position: 'relative' })
    expect(arrow().parentElement!.textContent).toContain('Tag')
    expect(arrow()).toHaveStyle({ opacity: '0' })
    fireEvent.mouseEnter(sortButton())
    expect(arrow()).toHaveStyle({ opacity: '0.5' })
    await user.click(sortButton())
    expect(arrow()).toHaveStyle({ opacity: '1' })
    expect(arrow().textContent).toBe('▼')
    await user.click(sortButton())
    expect(arrow().textContent).toBe('▲')
  })

  it('clicking the Tag header sorts the rows and reports them through the callback', async () => {
    const user = userEvent.setup()
    const onRows = vi.fn()
    render(<Harness initial={[
      { name: 'Zoning', description: '' },
      { name: 'Elections', description: '' },
    ]} onRows={onRows} />)
    await user.click(sortButton())
    expect(tagFields().map(f => (f as HTMLInputElement).value)).toEqual(['Elections', 'Zoning', ''])
    // Assert the actual payload, not just that the callback fired, so the
    // callback's contract (it is handed the sorted array) is explicit.
    expect(onRows).toHaveBeenCalledWith([
      { name: 'Elections', description: '' },
      { name: 'Zoning', description: '' },
      { name: '', description: '' },
    ])
  })

  it('clicking again reverses the direction', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Zoning', description: '' },
      { name: 'Elections', description: '' },
    ]} />)
    await user.click(sortButton())
    await user.click(sortButton())
    expect(tagFields().map(f => (f as HTMLInputElement).value)).toEqual(['Zoning', 'Elections', ''])
  })

  it('is not aria-sort (which this table-less grid cannot support) but the button name, that carries state — unsorted, then ascending, then descending', async () => {
    const user = userEvent.setup()
    // Zoning > Mango is descending, but Mango > Elections is ALSO
    // descending... use a genuinely mixed order instead: Mango < Zoning
    // (ascending) but Zoning > Elections (descending) — neither direction's
    // sort leaves this order unchanged, so it starts out truly unsorted.
    render(<Harness initial={[
      { name: 'Mango', description: '' },
      { name: 'Zoning', description: '' },
      { name: 'Elections', description: '' },
    ]} />)
    // No table/columnheader semantics anywhere — aria-sort would be inert.
    expect(document.querySelector('[aria-sort]')).toBeNull()
    expect(sortButton()).toHaveAccessibleName(/^Tag, unsorted\. Click to sort A to Z\.$/i)
    await user.click(sortButton())
    expect(sortButton()).toHaveAccessibleName(/^Tag, sorted A to Z\. Click to sort Z to A\.$/i)
    await user.click(sortButton())
    expect(sortButton()).toHaveAccessibleName(/^Tag, sorted Z to A\. Click to sort A to Z\.$/i)
  })

  it('the header is a real button whose accessible name contains the visible "Tag" label and the direction', () => {
    // A single real row can never be reordered either (nothing to compare
    // it against), so it now hits Finding 1's "cannot be reordered" state
    // rather than "unsorted" — two differently-named rows in a mixed order
    // are used here instead, so this test still exercises the "unsorted"
    // wording it is named for.
    render(<Harness initial={[
      { name: 'Zoning', description: '' },
      { name: 'Elections', description: '' },
      { name: 'Mango', description: '' },
    ]} />)
    expect(sortButton().tagName).toBe('BUTTON')
    expect(sortButton()).toHaveAccessibleName(/^Tag,/)
    expect(sortButton()).toHaveAccessibleName(/unsorted/i)
  })

  it('a no-op sort does not fire the callback at all', async () => {
    const user = userEvent.setup()
    const onRows = vi.fn()
    // Two DIFFERENT row objects that tie under the name comparator
    // ("Housing"/"housing", case-insensitively equal, with distinct
    // descriptions so they are not literally the same row duplicated) plus
    // the trailing blank. This is a genuine, non-trivial no-op: with a
    // single real row, reordering is arithmetically impossible (nothing to
    // compare), which would pass even against a component that always
    // fired. Here there ARE two real rows to compare, and the reason
    // neither an ascending nor a descending sort changes anything is that
    // they tie under the comparator (the index tiebreaker keeps them in
    // their original relative order regardless of direction) — a logical
    // impossibility, not an arithmetic one. This input is also the one
    // Finding 1 disables (aria-disabled), but NOT via the native `disabled`
    // attribute, so the click still reaches handleHeaderSort and this test
    // still exercises its own "sorted === displayed, skip the callback"
    // guard rather than merely a browser refusing to dispatch the click.
    render(<Harness initial={[
      { name: 'Housing', description: 'zoning' },
      { name: 'housing', description: 'permits' },
    ]} onRows={onRows} />)
    await user.click(sortButton())
    expect(onRows).not.toHaveBeenCalled()
  })

  it('calls onSort instead of onChange when onSort is supplied', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    const onSort = vi.fn()
    render(
      <TagTaxonomyTable
        rows={[{ name: 'Zoning', description: '' }, { name: 'Elections', description: '' }]}
        onChange={onChange}
        onSort={onSort}
        idPrefix="t"
      />,
    )
    await user.click(sortButton())
    expect(onSort).toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('reports itself unsorted after rows come back in a different order (e.g. an Undo), rather than still claiming a direction', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <TagTaxonomyTable
        rows={[{ name: 'Elections', description: '' }, { name: 'Zoning', description: '' }]}
        onChange={onChange}
        idPrefix="t"
      />,
    )
    // Already ascending, with no click needed — the direction is derived
    // straight from the rows, not tracked as separate state.
    expect(sortButton()).toHaveAccessibleName(/sorted A to Z/i)

    // Rows come back in an order that is neither ascending nor descending —
    // as an Undo, a Reset, or a fresh load would hand them in, without going
    // through this component's own sort at all. (Zoning > Mango is
    // descending, but Mango < Elections is ascending — mixed.)
    rerender(
      <TagTaxonomyTable
        rows={[
          { name: 'Mango', description: '' },
          { name: 'Zoning', description: '' },
          { name: 'Elections', description: '' },
        ]}
        onChange={onChange}
        idPrefix="t"
      />,
    )
    expect(sortButton()).toHaveAccessibleName(/^Tag, unsorted\./i)
  })

  it('reports itself unavailable, rather than promising a sort, when every real row ties under the comparator', async () => {
    const user = userEvent.setup()
    const onRows = vi.fn()
    // Elections/elections tie case-insensitively, so neither an ascending
    // nor a descending sort would reorder these rows — the concrete case
    // this feature exists to surface. The button must not claim a
    // direction is available (which would be a promise the click can never
    // keep) and clicking it must fire no callback.
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'elections', description: '' },
    ]} onRows={onRows} />)
    const button = sortButton()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveAccessibleName(/^Tag, rows cannot be reordered by name\.$/i)
    expect(button).not.toHaveAccessibleName(/click to sort/i)
    await user.click(button)
    expect(onRows).not.toHaveBeenCalled()
  })

  it('reports itself unavailable for a table of only nameless, description-only rows', () => {
    render(<Harness initial={[
      { name: '', description: 'municipal broadband' },
      { name: '', description: 'zoning appeals' },
    ]} />)
    expect(sortButton()).toHaveAttribute('aria-disabled', 'true')
    expect(sortButton()).toHaveAccessibleName(/rows cannot be reordered by name/i)
  })

  it('falls back to onChange when onSort is absent', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(
      <TagTaxonomyTable
        rows={[{ name: 'Zoning', description: '' }, { name: 'Elections', description: '' }]}
        onChange={onChange}
        idPrefix="t"
      />,
    )
    await user.click(sortButton())
    expect(onChange).toHaveBeenCalled()
  })
})

describe('TagTaxonomyTable — paste', () => {
  it('fills the table from a pasted two-column list, replacing the empty row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: '', description: '' }]} />)
    await user.click(tagFields()[0])
    await user.paste('Elections\tvoting\nHousing\tzoning')
    expect(tagFields()[0]).toHaveValue('Elections')
    expect(tagFields()[1]).toHaveValue('Housing')
    expect(screen.getAllByLabelText(/^Description, row/)[0]).toHaveValue('voting')
  })

  it('inserts after a row that already has content', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: 'Courts', description: '' }]} />)
    await user.click(tagFields()[0])
    await user.paste('Elections\nHousing')
    expect(tagFields().map(f => (f as HTMLInputElement).value).slice(0, 3))
      .toEqual(['Courts', 'Elections', 'Housing'])
  })

  it('leaves a single-line paste to the browser, inserting at the caret rather than replacing the row', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[{ name: '', description: '' }]} />)
    await user.click(tagFields()[0])
    await user.type(tagFields()[0], 'Elec')
    // Caret is at the end of "Elec" after typing. A single-line paste with no
    // tab or newline must be inserted there by the browser, not intercepted
    // and spliced in as a new row — which would silently drop the "Elec"
    // the user already typed and leave a stray extra row behind.
    await user.paste('tions')
    expect(tagFields()).toHaveLength(2)
    expect(tagFields()[0]).toHaveValue('Elections')
  })

  it('visually hides the sort button caption and the live region with the shared SR_ONLY style', () => {
    // Asserts on `margin: -1`, which the shared SR_ONLY style carries and a
    // hand-rolled clip-rect copy previously lacked — a regression back to a
    // local duplicate would fail this without changing anything visible.
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)

    const sortCaption = screen.getByText(
      (_, el) => el?.tagName === 'SPAN'
        && el.children.length === 0
        && /Click to sort/.test(el.textContent ?? ''),
    )
    expect(sortCaption.style.margin).toBe('-1px')

    const status = screen.getByRole('status')
    expect(status.style.margin).toBe('-1px')
  })

  it('positions the outer wrapper so the SR_ONLY children cannot escape to a distant ancestor', () => {
    const { container } = render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.style.position).toBe('relative')
  })
})

describe('TagTaxonomyTable — the grip as a keyboard control', () => {
  const grips = () => screen.getAllByRole('button', { name: /^Reorder / })

  it('names the tag and the shortcut, so the grip is not a mystery to a screen reader', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    // One per REAL row: the trailing blank is not a tag and gets no grip.
    expect(grips()).toHaveLength(2)
    expect(grips()[0]).toHaveAccessibleName('Reorder Elections. Press Alt with the up or down arrow keys.')
  })

  it('names a nameless row rather than announcing an empty string', () => {
    render(<Harness initial={[
      { name: '', description: 'voting' },
      { name: 'Housing', description: '' },
    ]} />)
    expect(grips()[0]).toHaveAccessibleName('Reorder Untitled tag. Press Alt with the up or down arrow keys.')
  })

  it('keeps the grip out of the tab order, since both fields in the row already reorder', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    expect(grips()[0]).toHaveAttribute('tabindex', '-1')
    // Tabbing out of row 1 reaches row 2's tag field, not a third stop in
    // between — the order the whole table is navigated in is unchanged.
    await user.click(tagFields()[0])
    await user.tab()
    await user.tab()
    await user.tab()
    expect(tagFields()[1]).toHaveFocus()
  })

  // The grip is deliberately not a Tab stop here, so its accessible name —
  // otherwise the only statement of the shortcut — is never reached by
  // tabbing a row. The shortcut still has to be discoverable from the fields:
  // aria-keyshortcuts on every real row (cheap, ignored by readers that don't
  // support it) plus the prose hint recited once, on the first row only, so
  // tabbing a 30-tag taxonomy doesn't speak the sentence sixty times.
  it('tells the first real row about the shortcut in prose, and every real row via aria-keyshortcuts', () => {
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    const hintOf = (el: HTMLElement) =>
      (el.getAttribute('aria-describedby') ?? '').split(' ')
        .map(id => document.getElementById(id)?.textContent ?? '').join(' ')
    const names = tagFields()
    const descriptions = screen.getAllByLabelText(/^Description, row/)

    // First real row: the prose recital, plus the shortcut attribute.
    expect(hintOf(names[0])).toContain('Press Alt with the up or down arrow keys.')
    expect(hintOf(descriptions[0])).toContain('Press Alt with the up or down arrow keys.')
    expect(names[0]).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
    expect(descriptions[0]).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')

    // Second real row: no repeated recital, but still the shortcut attribute
    // — the row is not left without any statement of the shortcut.
    expect(hintOf(names[1])).not.toContain('Press Alt with the up or down arrow keys.')
    expect(hintOf(descriptions[1])).not.toContain('Press Alt with the up or down arrow keys.')
    expect(names[1]).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
    expect(descriptions[1]).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
  })

  it('does not promise the shortcut on the trailing blank, which cannot be reordered', () => {
    render(<Harness initial={[{ name: 'Elections', description: '' }]} />)
    const fields = tagFields()
    const blank = fields[fields.length - 1]
    expect(blank).not.toHaveAttribute('aria-describedby')
    expect(blank).not.toHaveAttribute('aria-keyshortcuts')
    const blankDescription = screen.getAllByLabelText(/^Description, row/).pop()
    expect(blankDescription).not.toHaveAttribute('aria-describedby')
    expect(blankDescription).not.toHaveAttribute('aria-keyshortcuts')
  })

  it('reorders from the grip itself, and focus follows the row it moved', async () => {
    const user = userEvent.setup()
    render(<Harness initial={[
      { name: 'Elections', description: '' },
      { name: 'Housing', description: '' },
    ]} />)
    grips()[0].focus()
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(tagFields()[0]).toHaveValue('Housing')
    expect(tagFields()[1]).toHaveValue('Elections')
    expect(screen.getByRole('status')).toHaveTextContent('Elections moved to position 2 of 2')
    // Focus is on Elections' grip in its new position, so a second press moves
    // Elections again rather than whatever slid under the old focus.
    expect(grips()[1]).toHaveFocus()
  })
})
