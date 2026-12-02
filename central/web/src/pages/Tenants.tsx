import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { StackedBar } from '../components/StackedBar'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'

type StateCounts = { state: string; keyword: number; manual: number; null: number; total: number }
type T = {
  id: string
  name: string
  states: string[]
  billCounts: { keyword: number; manual: number; null: number; total: number }
  stateBreakdown: StateCounts[]
  keywordCount: number
  lastBillIngestedAt: string | null
  lastActivityAt: string | null
}

function fmt(d: string | null): string { return d ? new Date(d).toLocaleDateString() : '—' }

function split(c: { keyword: number; manual: number; null: number }) {
  return (
    <div style={{ minWidth: 140 }}>
      <StackedBar segments={[
        { label: 'keyword', value: c.keyword, color: 'var(--accent)' },
        { label: 'manual', value: c.manual, color: '#7c3aed' },
        { label: 'stub', value: c.null, color: '#cbd5e1' },
      ]} />
    </div>
  )
}

const columns: Column<T>[] = [
  { key: 'id', header: 'ID', cell: r => <Link to={`/tenants/${r.id}`}>{r.id}</Link> },
  { key: 'name', header: 'Name', cell: r => r.name },
  { key: 'states', header: 'States', cell: r => r.states.join(', ') },
  { key: 'tracked', header: 'Tracked', cell: r => (r.billCounts.keyword + r.billCounts.manual).toLocaleString() },
  { key: 'split', header: 'Match split', cell: r => split(r.billCounts) },
  { key: 'kw', header: '# keywords', cell: r => r.keywordCount.toLocaleString() },
  { key: 'last', header: 'Last bill', cell: r => fmt(r.lastBillIngestedAt) },
]

const stateColumns: Column<StateCounts>[] = [
  { key: 'state', header: 'State', cell: s => <strong>{s.state}</strong> },
  { key: 'tracked', header: 'Tracked', cell: s => (s.keyword + s.manual).toLocaleString() },
  { key: 'keyword', header: 'Keyword', cell: s => s.keyword.toLocaleString() },
  { key: 'manual', header: 'Manual', cell: s => s.manual.toLocaleString() },
  { key: 'stub', header: 'Stub', cell: s => s.null.toLocaleString() },
  { key: 'split', header: 'Match split', cell: s => split(s) },
]

export default function Tenants() {
  const [rows, setRows] = useState<T[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  useEffect(() => { api<{ tenants: T[] }>('/admin/dash/tenants').then(r => setRows(r.tenants)) }, [])

  return (
    <div>
      <PageTitle>Tenants</PageTitle>
      <div className="section-card">
        <DataTable
          rows={rows}
          columns={columns}
          rowKey={r => r.id}
          empty="No tenants."
          expand={{
            isOpen: r => !!expanded[r.id],
            onToggle: r => setExpanded(prev => ({ ...prev, [r.id]: !prev[r.id] })),
            label: r => r.name,
            toggle: r => (r.states.length > 1 || r.states.includes('*') ? 'enabled' : 'none'),
            render: r => r.stateBreakdown.length === 0
              ? <div style={{ color: 'var(--muted)', fontSize: 12 }}>No bills ingested yet for this tenant.</div>
              : <DataTable compact rows={r.stateBreakdown} columns={stateColumns} rowKey={s => s.state} />,
          }}
        />
      </div>
    </div>
  )
}
