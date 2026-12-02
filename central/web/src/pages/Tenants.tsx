import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { StackedBar } from '../components/StackedBar'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'
import { Tabs } from '../components/Tabs'
import { Warning, warningSentences } from '../lib/warnings'
import { absolute, relative } from '../lib/time'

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
  lastStatsPullAt: string | null
  stalledAi: number
  stalledAiOldestHours: number
  aiContextPersonalized: boolean
}
type Row = T & { health: string[] }
type Attempt = {
  tenantId: string
  tenantName: string
  email: string
  ipCountry: string | null
  userAgent: string | null
  createdAt: string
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

const columns: Column<Row>[] = [
  { key: 'id', header: 'ID', cell: r => <Link to={`/tenants/${r.id}`}>{r.id}</Link> },
  { key: 'name', header: 'Name', cell: r => r.name },
  {
    key: 'status',
    header: 'Status',
    cell: r => r.health.length === 0
      ? <span style={{ color: 'var(--success)' }}>OK</span>
      : r.health.map(sentence => <div key={sentence} style={{ color: 'var(--warning)' }}>{sentence}</div>),
  },
  { key: 'states', header: 'States', cell: r => r.states.join(', ') },
  { key: 'tracked', header: 'Tracked', cell: r => (r.billCounts.keyword + r.billCounts.manual).toLocaleString() },
  { key: 'split', header: 'Match split', cell: r => split(r.billCounts) },
  { key: 'kw', header: '# keywords', cell: r => r.keywordCount.toLocaleString() },
  { key: 'last', header: 'Last bill', cell: r => fmt(r.lastBillIngestedAt) },
  { key: 'stats', header: 'Last stats pull', cell: r => <span title={absolute(r.lastStatsPullAt)}>{relative(r.lastStatsPullAt)}</span> },
  { key: 'stalled', header: 'AI stalled', cell: r => (r.stalledAi > 0 ? `${r.stalledAi} (oldest ${r.stalledAiOldestHours}h)` : '0') },
  {
    key: 'ai',
    header: 'AI instructions',
    cell: r => (
      <span style={{ color: r.aiContextPersonalized ? 'var(--success)' : 'var(--warning)' }}>
        {r.aiContextPersonalized ? 'personalized' : 'generic default'}
      </span>
    ),
  },
]

const muted = { color: 'var(--muted)' }
const attemptColumns: Column<Attempt>[] = [
  { key: 'tenant', header: 'Tenant', cell: a => a.tenantName },
  { key: 'email', header: 'Email', cell: a => a.email },
  { key: 'country', header: 'Country', cell: a => <span style={muted}>{a.ipCountry ?? '—'}</span> },
  { key: 'time', header: 'Time', cell: a => <span style={muted}>{new Date(a.createdAt + 'Z').toLocaleString()}</span> },
]

const TABS = [
  { id: 'tenants', label: 'Tenants' },
  { id: 'logins', label: 'Unknown logins' },
]


const stateColumns: Column<StateCounts>[] = [
  { key: 'state', header: 'State', cell: s => <strong>{s.state}</strong> },
  { key: 'tracked', header: 'Tracked', cell: s => (s.keyword + s.manual).toLocaleString() },
  { key: 'keyword', header: 'Keyword', cell: s => s.keyword.toLocaleString() },
  { key: 'manual', header: 'Manual', cell: s => s.manual.toLocaleString() },
  { key: 'stub', header: 'Stub', cell: s => s.null.toLocaleString() },
  { key: 'split', header: 'Match split', cell: s => split(s) },
]

function UnknownLogins() {
  const [attempts, setAttempts] = useState<Attempt[] | null>(null)
  useEffect(() => {
    api<{ attempts: Attempt[] }>('/admin/dash/unknown-logins')
      .then(d => setAttempts(d.attempts))
      .catch(() => setAttempts([]))
  }, [])
  return (
    <>
      <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20 }}>
        Login attempts from email addresses not registered on a particular tenant. Pulled from each tenant via RPC.
      </p>
      {attempts === null ? (
        <div style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <div className="section-card">
          <DataTable
            rows={attempts}
            columns={attemptColumns}
            rowKey={(a, i) => `${a.tenantId}-${a.email}-${i}`}
            empty="No unknown login attempts recorded."
          />
        </div>
      )}
    </>
  )
}

export default function Tenants() {
  const [rows, setRows] = useState<T[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [params, setParams] = useSearchParams()
  // An unknown tab value falls back to the table.
  const tab = params.get('tab') === 'logins' ? 'logins' : 'tenants'

  useEffect(() => {
    api<{ tenants: T[] }>('/admin/dash/tenants').then(r => setRows(r.tenants), () => setFailed(true))
    api<{ warnings: Warning[] }>('/admin/dash/health').then(d => setWarnings(d?.warnings ?? [])).catch(() => setWarnings([]))
  }, [])

  const view: Row[] = (rows ?? []).map(r => ({ ...r, health: warningSentences(warnings, r.id) }))

  function select(id: string) {
    const next = new URLSearchParams(params)
    if (id === 'logins') next.set('tab', 'logins')
    else next.delete('tab')
    setParams(next)
  }

  return (
    <div>
      <PageTitle>Tenants</PageTitle>
      <Tabs label="Tenants views" tabs={TABS} active={tab} onChange={select}>
        {tab === 'logins' ? <UnknownLogins /> : failed ? (
          <div className="section-card"><div style={{ padding: 16, color: 'var(--danger)' }}>Couldn't load tenants.</div></div>
        ) : rows === null ? (
          <div className="section-card"><div style={{ padding: 16, color: 'var(--muted)' }}>Loading…</div></div>
        ) : (
          <div className="section-card">
            <DataTable
              rows={view}
              columns={columns}
              rowKey={r => r.id}
              empty="No tenants."
              rowClassName={r => (r.health.length > 0 ? 'row-warning' : undefined)}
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
        )}
      </Tabs>
    </div>
  )
}
