import { describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DataTable, Column } from './DataTable'

type Row = { id: string; name: string; note?: string }
const cols: Column<Row>[] = [
  { key: 'id', header: 'ID', cell: r => r.id },
  { key: 'name', header: 'Name', cell: r => r.name },
]
const rows: Row[] = [{ id: 'a1', name: 'Alpha' }, { id: 'b2', name: 'Beta' }]

describe('DataTable basics', () => {
  it('renders a header and one row per item with the shared table class', () => {
    render(<DataTable rows={rows} columns={cols} rowKey={r => r.id} />)
    expect(screen.getByRole('table')).toHaveClass('data-table')
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(['ID', 'Name'])
    expect(screen.getAllByRole('row')).toHaveLength(3)
  })

  it('shows the default empty message and no table when there are no rows', () => {
    render(<DataTable rows={[]} columns={cols} rowKey={(r: Row) => r.id} />)
    expect(screen.getByText('No rows.')).toBeInTheDocument()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('shows a custom empty message', () => {
    render(<DataTable rows={[]} columns={cols} rowKey={(r: Row) => r.id} empty="No tenants." />)
    expect(screen.getByText('No tenants.')).toBeInTheDocument()
  })

  it('applies a row class', () => {
    render(<DataTable rows={rows} columns={cols} rowKey={r => r.id} rowClassName={r => r.id === 'a1' ? 'row-stale' : undefined} />)
    expect(screen.getByRole('row', { name: /Alpha/ })).toHaveClass('row-stale')
    expect(screen.getByRole('row', { name: /Beta/ })).not.toHaveClass('row-stale')
  })

  it('lets a cell span the following columns', () => {
    const spanCols: Column<Row>[] = [
      { key: 'id', header: 'ID', cell: r => r.id },
      { key: 'name', header: 'Name', cell: r => r.name, colSpan: r => r.id === 'b2' ? 2 : 1 },
      { key: 'x', header: 'Extra', cell: () => 'extra-cell' },
    ]
    render(<DataTable rows={rows} columns={spanCols} rowKey={r => r.id} />)
    const beta = screen.getByRole('row', { name: /Beta/ })
    expect(within(beta).getAllByRole('cell')).toHaveLength(2)
    expect(within(beta).queryByText('extra-cell')).toBeNull()
    expect(within(screen.getByRole('row', { name: /Alpha/ })).getByText('extra-cell')).toBeInTheDocument()
  })
})

function Harness({ toggle, onOpen }: { toggle?: (r: Row) => 'enabled' | 'disabled' | 'none'; onOpen?: (id: string) => void }) {
  const [open, setOpen] = useState<Record<string, boolean>>({})
  return (
    <DataTable
      rows={rows}
      columns={cols}
      rowKey={r => r.id}
      expand={{
        isOpen: r => !!open[r.id],
        onToggle: r => { onOpen?.(r.id); setOpen(p => ({ ...p, [r.id]: !p[r.id] })) },
        render: r => <div>details for {r.name}</div>,
        toggle,
      }}
    />
  )
}

describe('DataTable expandable rows', () => {
  it('adds a collapsed toggle button to every row', () => {
    render(<Harness />)
    const buttons = screen.getAllByRole('button', { name: 'Expand' })
    expect(buttons).toHaveLength(2)
    buttons.forEach(b => expect(b).toHaveAttribute('aria-expanded', 'false'))
    expect(screen.queryByText(/details for/)).toBeNull()
  })

  it('opens a row on click and shows its details under it', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(within(screen.getByRole('row', { name: /Alpha/ })).getByRole('button'))
    expect(screen.getByText('details for Alpha')).toBeInTheDocument()
    expect(screen.queryByText('details for Beta')).toBeNull()
    expect(screen.getByRole('button', { name: 'Collapse' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('toggles from the keyboard with Enter and with Space', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.tab()
    expect(screen.getAllByRole('button')[0]).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.getByText('details for Alpha')).toBeInTheDocument()
    await user.keyboard(' ')
    expect(screen.queryByText('details for Alpha')).toBeNull()
  })

  it('closes an open row on a second click', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    const btn = within(screen.getByRole('row', { name: /Beta/ })).getByRole('button')
    await user.click(btn)
    await user.click(screen.getByRole('button', { name: 'Collapse' }))
    expect(screen.queryByText('details for Beta')).toBeNull()
  })

  it('can hold two rows open at once', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    for (const b of screen.getAllByRole('button', { name: 'Expand' })) await user.click(b)
    expect(screen.getByText('details for Alpha')).toBeInTheDocument()
    expect(screen.getByText('details for Beta')).toBeInTheDocument()
  })

  it('spans the details across the table width', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(screen.getAllByRole('button', { name: 'Expand' })[0])
    const cell = screen.getByText('details for Alpha').closest('td')!
    expect(cell).toHaveAttribute('colspan', String(cols.length))
  })

  it('shows a disabled toggle for a row that cannot expand', async () => {
    const onOpen = vi.fn()
    const user = userEvent.setup()
    render(<Harness toggle={r => r.id === 'a1' ? 'disabled' : 'enabled'} onOpen={onOpen} />)
    const btn = within(screen.getByRole('row', { name: /Alpha/ })).getByRole('button')
    expect(btn).toBeDisabled()
    await user.click(btn)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('shows no toggle at all for a row marked none, but keeps the cell for alignment', () => {
    render(<Harness toggle={r => r.id === 'a1' ? 'none' : 'enabled'} />)
    const alpha = screen.getByRole('row', { name: /Alpha/ })
    expect(within(alpha).queryByRole('button')).toBeNull()
    expect(within(alpha).getAllByRole('cell')).toHaveLength(cols.length + 1)
  })

  it('still shows the empty message when there are no rows', () => {
    render(<DataTable rows={[]} columns={cols} rowKey={(r: Row) => r.id} empty="Nothing here."
      expand={{ isOpen: () => false, onToggle: () => {}, render: () => null }} />)
    expect(screen.getByText('Nothing here.')).toBeInTheDocument()
  })
})

describe('DataTable per-row toggle label', () => {
  it('names each row in the toggle when expand.label is given, and keeps the state word', async () => {
    const user = userEvent.setup()
    function Labeled() {
      const [open, setOpen] = useState<Record<string, boolean>>({})
      return (
        <DataTable rows={rows} columns={cols} rowKey={r => r.id}
          expand={{
            isOpen: r => !!open[r.id],
            onToggle: r => setOpen(p => ({ ...p, [r.id]: !p[r.id] })),
            render: r => <div>details for {r.name}</div>,
            label: r => r.name,
          }} />
      )
    }
    render(<Labeled />)
    expect(screen.getByRole('button', { name: 'Expand Alpha' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expand Beta' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Expand' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Expand Alpha' }))
    expect(screen.getByRole('button', { name: 'Collapse Alpha' })).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('button', { name: 'Expand Beta' })).toHaveAttribute('aria-expanded', 'false')
  })
})
