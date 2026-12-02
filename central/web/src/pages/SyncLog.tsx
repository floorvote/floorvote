import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { DataTable, Column } from '../components/DataTable'
import { Section } from '../components/Section'

type KwUnion = { state: string; contributingTenants: string[]; keywordCount: number; sampleKeywords: string[] }
type SyncRow = { id: number; sessionId: number; sessionName: string; state: string; syncedAt: string; billsChecked: number; billsChanged: number; billsQueued: number; status: 'ok' | 'failed'; error: string | null }
type ChangeEntry = { billId: number; state: string; billNumber: string; changeType: string; oldValue: string | null; newValue: string | null; detail: string | null; detectedAt: string }

const FEED_PAGE = 50
const muted = { color: 'var(--muted)' } as const
const danger = { color: 'var(--danger)' } as const

function fmt(d: string | null): string { return d ? new Date(d).toLocaleString() : '—' }
const fromTo = (c: ChangeEntry) => `${c.oldValue ?? '∅'} → ${c.newValue ?? '∅'}`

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
  { key: 'ft', header: 'From → To', cell: fromTo },
  { key: 'when', header: 'When', cell: c => new Date(c.detectedAt).toLocaleString() },
]
const feedCols: Column<ChangeEntry>[] = [
  { key: 'bill', header: 'Bill', cell: r => `${r.state} ${r.billNumber}` },
  { key: 'change', header: 'Change', cell: r => r.changeType },
  { key: 'val', header: 'From → To', cell: fromTo },
  { key: 'when', header: 'When', cell: r => new Date(r.detectedAt).toLocaleString() },
]
const kwCols: Column<KwUnion>[] = [
  { key: 's', header: 'State', cell: r => r.state },
  { key: 'ct', header: 'Contributing tenants', cell: r => r.contributingTenants.join(', ') },
  { key: 'kc', header: '# keywords', cell: r => r.keywordCount.toLocaleString() },
  { key: 'sk', header: 'Sample', cell: r => r.sampleKeywords.join(', ') },
]

function RecentSyncs() {
  const [syncs, setSyncs] = useState<SyncRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [expanded, setExpanded] = useState<Record<number, ChangeEntry[] | 'loading' | 'error'>>({})
  const [openBills, setOpenBills] = useState<Record<string, boolean>>({})

  useEffect(() => {
    api<{ syncs: SyncRow[] }>('/admin/dash/sync/ticks').then(r => setSyncs(r.syncs), () => setFailed(true))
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

  function changesFor(s: SyncRow) {
    const content = expanded[s.id]
    if (content === 'loading') return <div style={muted}>Loading changes…</div>
    if (content === 'error') return <div style={danger}>Failed to load changes.</div>
    if (!Array.isArray(content)) return null
    if (content.length === 0) {
      return <div style={muted}>No field-level changes recorded for bills queued in this sync's window.</div>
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
    <Section title="Recent syncs">
      {failed ? <div style={{ padding: 16, ...danger }}>Couldn't load syncs.</div>
        : syncs === null ? <div style={{ padding: 16, ...muted }}>Loading syncs…</div>
        : (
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
        )}
    </Section>
  )
}

/** The bill changes feed that used to sit on the Overview: newest first, a page at a time. */
function RecentBillChanges() {
  const [entries, setEntries] = useState<ChangeEntry[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  async function loadMore(offset: number) {
    setLoading(true)
    try {
      const r = await api<{ entries: ChangeEntry[]; hasMore: boolean }>(`/admin/dash/activity?limit=${FEED_PAGE}&offset=${offset}`)
      setEntries(prev => [...(prev ?? []), ...(r?.entries ?? [])])
      setHasMore(r?.hasMore ?? false)
      setFailed(false)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => { void loadMore(0) }, [])

  return (
    <Section title="Recent bill changes">
      {failed && <div style={{ padding: 16, ...danger }}>Couldn't load bill changes.</div>}
      {entries === null ? (!failed && <div style={{ padding: 16, ...muted }}>Loading…</div>) : (
        <>
          <DataTable rows={entries} columns={feedCols} rowKey={(r, i) => `${r.billId}-${r.detectedAt}-${r.changeType}-${i}`} empty="No recent bill changes." />
          {hasMore && (
            <div style={{ padding: 12 }}>
              <button type="button" onClick={() => { void loadMore(entries.length) }} disabled={loading}>Load more</button>
            </div>
          )}
        </>
      )}
    </Section>
  )
}

function KeywordUnion() {
  const [rows, setRows] = useState<KwUnion[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    api<{ states: KwUnion[] }>('/admin/dash/sync/keyword-union').then(r => setRows(r.states), () => setFailed(true))
  }, [])
  return (
    <Section title="Per-state keyword union">
      {failed ? <div style={{ padding: 16, ...danger }}>Couldn't load keywords.</div>
        : rows === null ? <div style={{ padding: 16, ...muted }}>Loading…</div>
        : <DataTable rows={rows} columns={kwCols} rowKey={r => r.state} empty="No keywords." />}
    </Section>
  )
}

/** The States page's Sync log tab: recent syncs, the bill changes feed, and the keyword union. */
export default function SyncLog() {
  return (
    <>
      <RecentSyncs />
      <RecentBillChanges />
      <KeywordUnion />
    </>
  )
}
