import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'
import { Section } from '../components/Section'

type StateRow = { state: string; activeSessions: number; lastSyncedAt: string | null; lastBillChangeAt: string | null; stale: boolean }
type SessionRow = {
  sessionId: number
  state: string
  sessionName: string
  yearStart: number
  yearEnd: number
  billCount: number
  lastSyncedAt: string | null
  fullSyncHours: number[]
  fullSyncIsDefault: boolean
  rawSyncHours: number[]
  rawSyncIsDefault: boolean
  syncEnabled: boolean
  sineDie: boolean
}
type KwUnion = { state: string; contributingTenants: string[]; keywordCount: number; sampleKeywords: string[] }
type SyncRow = { id: number; sessionId: number; sessionName: string; state: string; syncedAt: string; billsChecked: number; billsChanged: number; billsQueued: number; status: 'ok' | 'failed'; error: string | null }
type ChangeEntry = { billId: number; state: string; billNumber: string; changeType: string; oldValue: string | null; newValue: string | null; detail: string | null; detectedAt: string }

function fmt(d: string | null): string { return d ? new Date(d).toLocaleString() : '—' }
function fmtHours(hours: number[], isDefault: boolean): string {
  const str = hours.length ? hours.join(', ') : '—'
  return isDefault ? `${str} (default)` : str
}

type BillGroup = { billId: number; state: string; billNumber: string; entries: ChangeEntry[] }
function groupByBill(entries: ChangeEntry[]): BillGroup[] {
  const map = new Map<number, BillGroup>()
  for (const c of entries) {
    if (!map.has(c.billId)) map.set(c.billId, { billId: c.billId, state: c.state, billNumber: c.billNumber, entries: [] })
    map.get(c.billId)!.entries.push(c)
  }
  return Array.from(map.values()).sort((a, b) => b.entries.length - a.entries.length)
}

function countTypes(entries: ChangeEntry[]): { type: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const e of entries) counts.set(e.changeType, (counts.get(e.changeType) ?? 0) + 1)
  return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).map(([type, count]) => ({ type, count }))
}

export default function Sync() {
  const [states, setStates] = useState<StateRow[]>([])
  const [activeSessions, setActiveSessions] = useState<SessionRow[]>([])
  const [sineDieSessions, setSineDieSessions] = useState<SessionRow[]>([])
  const [kw, setKw] = useState<KwUnion[]>([])
  const [syncs, setSyncs] = useState<SyncRow[]>([])
  const [expanded, setExpanded] = useState<Record<number, ChangeEntry[] | 'loading' | 'error'>>({})
  const [openBills, setOpenBills] = useState<Record<string, boolean>>({})
  const [sineDieOpen, setSineDieOpen] = useState(false)

  useEffect(() => {
    api<{ states: StateRow[] }>('/admin/dash/sync/states').then(r => setStates(r.states))
    api<{ active: SessionRow[]; sineDie: SessionRow[] }>('/admin/dash/sync/sessions').then(r => {
      setActiveSessions(r.active)
      setSineDieSessions(r.sineDie)
    })
    api<{ states: KwUnion[] }>('/admin/dash/sync/keyword-union').then(r => setKw(r.states))
    api<{ syncs: SyncRow[] }>('/admin/dash/sync/ticks').then(r => setSyncs(r.syncs))
  }, [])

  async function toggleExpand(id: number) {
    if (expanded[id] !== undefined) {
      const next = { ...expanded }
      delete next[id]
      setExpanded(next)
      return
    }
    setExpanded(prev => ({ ...prev, [id]: 'loading' }))
    try {
      const r = await api<{ changes: ChangeEntry[] }>(`/admin/dash/sync/ticks/${id}/changes`)
      setExpanded(prev => ({ ...prev, [id]: r.changes }))
    } catch {
      setExpanded(prev => ({ ...prev, [id]: 'error' }))
    }
  }

  const stateCols: Column<StateRow>[] = [
    { key: 's', header: 'State', cell: r => <strong style={{ color: r.stale ? 'var(--danger)' : 'inherit' }}>{r.state}</strong> },
    { key: 'as', header: '# sessions', cell: r => r.activeSessions.toLocaleString() },
    { key: 'ls', header: 'Last sync', cell: r => fmt(r.lastSyncedAt) },
    { key: 'lb', header: 'Last bill change', cell: r => fmt(r.lastBillChangeAt) },
  ]
  const sessionCols: Column<SessionRow>[] = [
    { key: 's', header: 'State', cell: r => r.state },
    { key: 'n', header: 'Session', cell: r => r.sessionName },
    { key: 'y', header: 'Years', cell: r => `${r.yearStart}–${r.yearEnd}` },
    { key: 'b', header: '# bills', cell: r => r.billCount.toLocaleString() },
    { key: 'ls', header: 'Last synced', cell: r => fmt(r.lastSyncedAt) },
    { key: 'f', header: 'Full sync (ET)', cell: r => fmtHours(r.fullSyncHours, r.fullSyncIsDefault) },
    { key: 'r', header: 'Raw sync (ET)', cell: r => fmtHours(r.rawSyncHours, r.rawSyncIsDefault) },
  ]
  const sineDieCols: Column<SessionRow>[] = [
    { key: 's', header: 'State', cell: r => r.state },
    { key: 'n', header: 'Session', cell: r => r.sessionName },
    { key: 'y', header: 'Years', cell: r => `${r.yearStart}–${r.yearEnd}` },
    { key: 'b', header: '# bills', cell: r => r.billCount.toLocaleString() },
    { key: 'ls', header: 'Last synced', cell: r => fmt(r.lastSyncedAt) },
  ]
  const kwCols: Column<KwUnion>[] = [
    { key: 's', header: 'State', cell: r => r.state },
    { key: 'ct', header: 'Contributing tenants', cell: r => r.contributingTenants.join(', ') },
    { key: 'kc', header: '# keywords', cell: r => r.keywordCount.toLocaleString() },
    { key: 'sk', header: 'Sample', cell: r => r.sampleKeywords.join(', ') },
  ]

  const syncCols: Column<SyncRow>[] = [
    { key: 'when', header: 'When', cell: s => fmt(s.syncedAt) },
    { key: 'state', header: 'State', cell: s => s.state },
    { key: 'session', header: 'Session', cell: s => s.sessionName },
    {
      key: 'checked', header: 'Bills checked', title: "Bills examined in the session's masterlist this sync",
      colSpan: s => s.status === 'failed' ? 3 : 1,
      cellStyle: s => s.status === 'failed' ? { color: 'var(--danger)', overflowWrap: 'anywhere' } : undefined,
      cell: s => s.status === 'failed' ? `Failed${s.error ? `: ${s.error}` : ''}` : s.billsChecked.toLocaleString(),
    },
    { key: 'changed', header: 'Changed bills', title: 'Bills whose change_hash differed from what was stored (bill-level count)', cell: s => s.billsChanged.toLocaleString() },
    { key: 'queued', header: 'Queued bills', title: 'Subset of changed bills forwarded to the ingestor for full fetch', cell: s => s.billsQueued.toLocaleString() },
  ]
  const billCols: Column<BillGroup>[] = [
    { key: 'bill', header: 'Bill', cell: g => <strong>{g.state} {g.billNumber}</strong> },
    { key: 'n', header: '# changes', cell: g => g.entries.length },
    { key: 'types', header: 'Change types', cell: g => countTypes(g.entries).map(t => `${t.type}${t.count > 1 ? ` ×${t.count}` : ''}`).join(', ') },
  ]
  const changeCols: Column<ChangeEntry>[] = [
    { key: 'change', header: 'Change', cell: c => c.changeType },
    { key: 'ft', header: 'From → To', cell: c => `${c.oldValue ?? '∅'} → ${c.newValue ?? '∅'}` },
    { key: 'when', header: 'When', cell: c => new Date(c.detectedAt).toLocaleString() },
  ]

  function changesFor(s: SyncRow) {
    const content = expanded[s.id]
    if (content === 'loading') return <div style={{ color: 'var(--muted)' }}>Loading changes…</div>
    if (content === 'error') return <div style={{ color: 'var(--danger)' }}>Failed to load changes.</div>
    if (!Array.isArray(content)) return null
    if (content.length === 0) {
      return <div style={{ color: 'var(--muted)' }}>No field-level changes recorded for bills queued in this sync's window.</div>
    }
    const groups = groupByBill(content)
    return (
      <div>
        <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 6 }}>
          {content.length.toLocaleString()} field change{content.length === 1 ? '' : 's'} across {groups.length} bill{groups.length === 1 ? '' : 's'} — click a bill to see its changes
        </div>
        <DataTable
          compact
          rows={groups}
          columns={billCols}
          rowKey={g => g.billId}
          expand={{
            isOpen: g => !!openBills[`${s.id}:${g.billId}`],
            label: g => `${g.state} ${g.billNumber}`,
            onToggle: g => setOpenBills(p => ({ ...p, [`${s.id}:${g.billId}`]: !p[`${s.id}:${g.billId}`] })),
            render: g => (
              <DataTable
                compact
                rows={g.entries}
                columns={changeCols}
                rowKey={(c, i) => `${c.detectedAt}-${c.changeType}-${i}`}
              />
            ),
          }}
        />
      </div>
    )
  }

  return (
    <div>
      <PageTitle>Sync</PageTitle>
      <Section title="Per-state status">
        {states.some(s => s.stale) && (
          <div style={{ padding: '8px 12px', fontSize: 12, color: 'var(--muted)' }}>
            <span style={{ color: 'var(--danger)' }}>●</span> No sync in 48+ hours
          </div>
        )}
        <DataTable rows={states} columns={stateCols} rowKey={r => r.state}
          rowClassName={r => r.stale ? 'row-stale' : undefined} />
      </Section>
      <Section title={`Active sessions (${activeSessions.length})`}>
        <DataTable rows={activeSessions} columns={sessionCols} rowKey={r => r.sessionId} empty="No active sessions." />
      </Section>
      <Section
        bare={!sineDieOpen}
        title={
          <button
            onClick={() => setSineDieOpen(o => !o)}
            style={{
              border: 'none',
              background: 'transparent',
              padding: 0,
              font: 'inherit',
              cursor: 'pointer',
              color: 'inherit',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
            aria-expanded={sineDieOpen}
          >
            <span style={{ fontSize: 12, color: 'var(--muted)' }}>{sineDieOpen ? '▾' : '▸'}</span>
            Sine die sessions ({sineDieSessions.length})
          </button>
        }
      >
        {sineDieOpen && <DataTable rows={sineDieSessions} columns={sineDieCols} rowKey={r => r.sessionId} empty="No sine die sessions." />}
      </Section>
      <Section title="Per-state keyword union">
        <DataTable rows={kw} columns={kwCols} rowKey={r => r.state} />
      </Section>
      <Section title="Recent syncs">
        <DataTable
          rows={syncs}
          columns={syncCols}
          rowKey={s => s.id}
          empty="No syncs."
          expand={{
            isOpen: s => expanded[s.id] !== undefined,
            onToggle: s => { void toggleExpand(s.id) },
            label: s => `${s.sessionName} sync`,
            toggle: s => s.billsChanged === 0 ? 'disabled' : 'enabled',
            render: changesFor,
          }}
        />
      </Section>
    </div>
  )
}
