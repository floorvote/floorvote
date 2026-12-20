import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import EditableTable, { type EditableColumn } from './EditableTable'

type Person = { name: string; email: string }

const COLUMNS: EditableColumn<Person>[] = [
  { key: 'name', header: 'Name', ariaLabel: n => `Person name, row ${n}`, placeholder: 'Add a person…' },
  { key: 'email', header: 'Email', ariaLabel: n => `Person email, row ${n}`, placeholder: 'name@example.org' },
]

/** One person per line, "Name, email". */
function parsePeople(text: string): Person[] {
  return text.split('\n').filter(l => l.trim()).map(l => {
    const [name, email = ''] = l.split(',').map(s => s.trim())
    return { name, email }
  })
}

function problems(rows: Person[]): Record<number, string> {
  const out: Record<number, string> = {}
  rows.forEach((r, i) => { if (r.name && !r.email) out[i] = 'Needs an email' })
  return out
}

function Harness(props: {
  initial: Person[]
  reorderable?: boolean
  sortable?: boolean
  disabled?: boolean
  shouldInterceptPaste?: (text: string) => boolean
  onRows?: (r: Person[]) => void
  maxHeight?: number
}) {
  const [rows, setRows] = useState<Person[]>(props.initial)
  return (
    <EditableTable<Person>
      columns={COLUMNS}
      rows={rows}
      idPrefix="p"
      itemLabel="person"
      onChange={next => { setRows(next); props.onRows?.(next) }}
      parsePaste={parsePeople}
      rowProblems={problems}
      reorderable={props.reorderable}
      sortable={props.sortable}
      disabled={props.disabled}
      shouldInterceptPaste={props.shouldInterceptPaste}
      maxHeight={props.maxHeight}
    />
  )
}

const INITIAL: Person[] = [
  { name: 'Zed', email: 'z@example.org' },
  { name: 'Amy', email: 'a@example.org' },
]

describe('EditableTable disabled', () => {
  function setup() {
    const onRows = vi.fn()
    render(<Harness initial={INITIAL} reorderable sortable disabled onRows={onRows} />)
    return onRows
  }

  it('makes every cell read-only and offers no blank row to add to', () => {
    setup()
    const cells = screen.getAllByLabelText(/^Person (name|email), row/)
    expect(cells).toHaveLength(4)
    cells.forEach(c => expect(c).toHaveAttribute('readonly'))
  })

  it('ignores a paste', () => {
    const onRows = setup()
    fireEvent.paste(screen.getByLabelText('Person name, row 1'), { clipboardData: { getData: () => 'Ann, ann@example.org\nBob' } })
    expect(onRows).not.toHaveBeenCalled()
  })

  it('has no grip and moves nothing on Alt+Arrow', () => {
    const onRows = setup()
    expect(screen.queryByText('⠿')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByLabelText('Person name, row 1'), { key: 'ArrowDown', altKey: true })
    expect(onRows).not.toHaveBeenCalled()
  })

  it('does not sort from the header', async () => {
    const onRows = setup()
    await userEvent.click(screen.getByRole('button', { name: /Name/ }))
    expect(onRows).not.toHaveBeenCalled()
  })

  it('disables the delete buttons', async () => {
    const onRows = setup()
    const del = screen.getByRole('button', { name: 'Delete row 1' })
    expect(del).toBeDisabled()
    await userEvent.click(del)
    expect(onRows).not.toHaveBeenCalled()
  })
})

describe('EditableTable', () => {
  it('shows no grip and moves nothing on Alt+Arrow when drag reorder is off', () => {
    const onRows = vi.fn()
    render(<Harness initial={INITIAL} onRows={onRows} />)
    // Positive control: the rows are there.
    expect(screen.getAllByLabelText(/^Person name, row/)).toHaveLength(3)
    expect(screen.queryByText('⠿')).not.toBeInTheDocument()
    fireEvent.keyDown(screen.getByLabelText('Person name, row 1'), { key: 'ArrowDown', altKey: true })
    expect(onRows).not.toHaveBeenCalled()
  })

  it('shows a grip and moves the row on Alt+Arrow when drag reorder is on', () => {
    const onRows = vi.fn()
    render(<Harness initial={INITIAL} reorderable onRows={onRows} />)
    expect(screen.getAllByText('⠿')).toHaveLength(2)
    fireEvent.keyDown(screen.getByLabelText('Person name, row 1'), { key: 'ArrowDown', altKey: true })
    expect(onRows.mock.calls[0][0].map((r: Person) => r.name)).toEqual(['Amy', 'Zed', ''])
  })

  it('does not make the header a sort control when sorting is off', () => {
    render(<Harness initial={INITIAL} />)
    expect(screen.getAllByLabelText(/^Person name, row/)).toHaveLength(3)
    expect(screen.getByText('Name')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Name/ })).not.toBeInTheDocument()
  })

  it('sorts from the header when sorting is on', async () => {
    const onRows = vi.fn()
    render(<Harness initial={INITIAL} sortable onRows={onRows} />)
    await userEvent.click(screen.getByRole('button', { name: /Name/ }))
    expect(onRows.mock.calls[0][0].map((r: Person) => r.name)).toEqual(['Amy', 'Zed', ''])
  })

  it('inserts the parsed rows on a multi-line paste and shows each row\'s problem in that row', () => {
    render(<Harness initial={[]} />)
    const blank = screen.getByLabelText('Person name, row 1')
    fireEvent.paste(blank, { clipboardData: { getData: () => 'Ann, ann@example.org\nBob' } })
    expect(screen.getByLabelText('Person name, row 1')).toHaveValue('Ann')
    expect(screen.getByLabelText('Person email, row 1')).toHaveValue('ann@example.org')
    expect(screen.getByLabelText('Person name, row 2')).toHaveValue('Bob')
    const bob = screen.getByLabelText('Person name, row 2')
    expect(bob).toHaveAccessibleDescription(/Needs an email/)
    expect(screen.getAllByText('Needs an email')).toHaveLength(1)
  })

  it('emits the position classes the narrow-screen collapse keys on, with and without a grip', () => {
    const { unmount } = render(<Harness initial={INITIAL} reorderable />)
    expect(document.querySelector('.tag-table')).toHaveAttribute('data-reorderable', 'true')
    expect(document.querySelectorAll('.tag-table-reorder').length).toBeGreaterThan(0)
    expect(document.querySelectorAll('.tag-table-first')).toHaveLength(4)
    expect(document.querySelectorAll('.tag-table-last')).toHaveLength(4)
    unmount()
    render(<Harness initial={INITIAL} />)
    expect(document.querySelector('.tag-table')).toHaveAttribute('data-reorderable', 'false')
    expect(document.querySelectorAll('.tag-table-reorder')).toHaveLength(0)
    expect(document.querySelectorAll('.tag-table-first')).toHaveLength(4)
    expect(document.querySelectorAll('.tag-table-last')).toHaveLength(4)
  })

  describe('shouldInterceptPaste', () => {
    const paste = (text: string) =>
      fireEvent.paste(screen.getByLabelText('Person name, row 1'), { clipboardData: { getData: () => text } })

    it('by default leaves a single-line paste to the browser', () => {
      render(<Harness initial={[]} />)
      paste('Ann, ann@example.org')
      expect(screen.getByLabelText('Person name, row 1')).toHaveValue('')
    })

    it('intercepts a single-line paste when the caller says so', () => {
      render(<Harness initial={[]} shouldInterceptPaste={t => t.includes('@')} />)
      paste('Ann, ann@example.org')
      expect(screen.getByLabelText('Person name, row 1')).toHaveValue('Ann')
      expect(screen.getByLabelText('Person email, row 1')).toHaveValue('ann@example.org')
    })

    it('does not intercept a paste the caller refuses, even with a line break', () => {
      render(<Harness initial={[]} shouldInterceptPaste={() => false} />)
      paste('Ann, ann@example.org\nBob')
      expect(screen.getByLabelText('Person name, row 1')).toHaveValue('')
    })
  })
})

describe('EditableTable maxHeight', () => {
  const frame = () => document.querySelector('.tag-table') as HTMLElement
  const header = () => frame().firstElementChild as HTMLElement

  it('scrolls inside the frame past the cap, with the header pinned', () => {
    render(<Harness initial={INITIAL} maxHeight={320} />)
    expect(frame().style.maxHeight).toBe('320px')
    expect(frame().style.overflowY).toBe('auto')
    expect(header().style.position).toBe('sticky')
    expect(header().style.top).toBe('0px')
  })

  it('grows to fit every row when no cap is given', () => {
    render(<Harness initial={INITIAL} />)
    expect(frame().style.maxHeight).toBe('')
    expect(frame().style.overflow).toBe('hidden')
    expect(header().style.position).toBe('')
  })
})
