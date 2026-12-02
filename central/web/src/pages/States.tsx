import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api } from '../lib/api'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'
import { Tabs } from '../components/Tabs'
import { SessionEditor, SessionSummary, SyncSession, ScheduleDraft } from '../components/SessionEditor'
import SyncLog from './SyncLog'

type CallCoverage = 'full' | 'partial' | 'none'

// The row the states endpoint sends (central/src/lib/stateRows.ts).
type StateRow = {
  state: string
  tenantCount: number
  provider: {
    id: string
    name: string
    since: string | null
    sinceKind: 'default' | 'claim' | 'cutover'
    undoAvailable: boolean
    otherProviders: string[]
  }
  configured: { keyStatus: 'set' | 'missing' | 'not_required'; queue: 'default' | 'own' | 'shared'; warning: string | null }
  schedule: {
    fullHours: number[]
    rawHours: number[] | null
    override: boolean
    lastRead: string | null
    nextRead: string | null
    stale: boolean
    lastPass: { at: string | null; status: 'ok' | 'failed'; error: string | null; billsChecked: number; billsChanged: number; billsQueued: number } | null
  }
  waitingFirstIngest: number
  calls: { provider: string; count: number; coverage: CallCoverage }
  capabilities: { bodyEvents: boolean; deadlines: boolean; calendarEvents: { bill: number; body: number } }
}

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`

/** "3 hours ago" for a past time, "in 2 hours" for a future one. */
function relative(iso: string): string {
  const ms = new Date(iso).getTime() - Date.now()
  const minutes = Math.round(Math.abs(ms) / 60_000)
  const span = minutes < 1 ? 'less than a minute'
    : minutes < 60 ? plural(minutes, 'minute')
    : minutes < 60 * 24 ? plural(Math.round(minutes / 60), 'hour')
    : plural(Math.round(minutes / (60 * 24)), 'day')
  return ms < 0 ? `${span} ago` : `in ${span}`
}

const muted = { color: 'var(--muted)' } as const
const line = { marginBottom: 2 } as const

function callsText({ count, coverage }: StateRow['calls']): string {
  if (coverage === 'none') return 'Not recorded'
  const text = `${plural(count, 'call')} this month`
  return coverage === 'partial' ? `${text} (partial)` : text
}

const QUEUE_TEXT = { default: "LegiScan's queue", own: 'Own ingest queue', shared: "Shares LegiScan's queue" } as const
const KEY_TEXT = { set: 'Key set', missing: 'Key missing', not_required: 'No key needed' } as const

const columns: Column<StateRow>[] = [
  {
    key: 'state',
    header: 'State',
    width: 90,
    cell: r => (
      <>
        <strong>{r.state}</strong>
        <div style={{ ...muted, fontSize: 12 }}>{r.tenantCount === 0 ? 'No tenants' : plural(r.tenantCount, 'tenant')}</div>
      </>
    ),
  },
  {
    key: 'provider',
    header: 'Provider',
    cell: r => (
      <>
        <div style={line}><span>{r.provider.name}</span></div>
        {r.provider.sinceKind !== 'default' && r.provider.since && (
          <div style={{ ...line, ...muted }}>
            {r.provider.sinceKind === 'cutover' ? 'Cut over' : 'Claimed'} {new Date(r.provider.since).toLocaleDateString()}
          </div>
        )}
        {r.provider.undoAvailable && <div style={{ ...line, color: 'var(--warning)' }}>Undo available</div>}
        {r.provider.otherProviders.length > 0 && (
          <div style={{ ...line, ...muted }}>Also holds sessions from {r.provider.otherProviders.join(', ')}</div>
        )}
      </>
    ),
  },
  {
    key: 'configured',
    header: 'Configured',
    cell: r => (
      <>
        {r.configured.warning && <div role="alert" style={{ ...line, color: 'var(--danger)' }}>{r.configured.warning}</div>}
        <div style={line}>{KEY_TEXT[r.configured.keyStatus]}</div>
        <div style={{ ...line, ...muted }}>{QUEUE_TEXT[r.configured.queue]}</div>
      </>
    ),
  },
  {
    key: 'schedule',
    header: 'Schedule',
    cell: r => {
      const s = r.schedule
      return (
        <>
          <div style={line}>
            Full {s.fullHours.join(', ')} ET
            {s.override && <span style={{ color: 'var(--warning)' }}> · Override</span>}
          </div>
          {s.rawHours && <div style={{ ...line, ...muted }}>Raw {s.rawHours.join(', ')} ET</div>}
          <div style={line}>{s.lastRead ? `Last read ${relative(s.lastRead)}` : 'Never read'}</div>
          {s.stale && <div style={{ ...line, color: 'var(--warning)' }}>No recent read</div>}
          <div style={line}>{s.nextRead ? `Next read ${relative(s.nextRead)}` : 'Nothing scheduled'}</div>
          {!s.lastPass && <div style={{ ...line, ...muted }}>No pass logged</div>}
          {s.lastPass?.status === 'ok' && (
            <div style={{ ...line, ...muted }}>
              {`${s.lastPass.at ? `Last pass ${relative(s.lastPass.at)} · ` : ''}${s.lastPass.billsChecked} checked · ${s.lastPass.billsChanged} changed · ${s.lastPass.billsQueued} queued`}
            </div>
          )}
          {s.lastPass?.status === 'failed' && (
            <>
              <div style={{ ...line, color: 'var(--danger)' }}>
                {s.lastPass.at ? `Last pass failed ${relative(s.lastPass.at)}` : 'Last pass failed'}
              </div>
              {s.lastPass.error && <div style={{ ...line, ...muted, overflowWrap: 'anywhere' }}>{s.lastPass.error}</div>}
            </>
          )}
        </>
      )
    },
  },
  {
    key: 'waiting',
    header: 'After a cutover',
    cell: r => r.waitingFirstIngest > 0
      ? `${plural(r.waitingFirstIngest, 'bill')} waiting for first ingest`
      : <span style={muted}>—</span>,
  },
  {
    key: 'calls',
    header: 'Calls',
    cell: r => callsText(r.calls),
  },
  {
    key: 'capabilities',
    header: 'Capabilities',
    cell: r => {
      const c = r.capabilities
      const held = c.calendarEvents.bill + c.calendarEvents.body
      return (
        <>
          {c.bodyEvents && <div style={line}>Body events</div>}
          {c.deadlines && <div style={line}>Deadlines</div>}
          <div style={{ ...line, ...muted }}>{plural(held, 'calendar event')}</div>
        </>
      )
    },
  },
]

type Sessions = { active: SyncSession[]; sineDie: SyncSession[] }
type Drafts = Record<number, ScheduleDraft>

/** A state's sessions: a live one with its schedule editor, a concluded one marked as not synced. */
function StateSessions({ state, sessions, drafts, setDraft, onSaved }: {
  state: string; sessions: Sessions | null | 'error'; drafts: Drafts; setDraft: (id: number, d: ScheduleDraft | null) => void; onSaved: () => void
}) {
  if (sessions === 'error') return <div style={{ color: 'var(--danger)' }}>Couldn't load sessions.</div>
  if (sessions === null) return <div style={muted}>Loading…</div>
  const active = sessions.active.filter(s => s.state === state)
  const concluded = sessions.sineDie.filter(s => s.state === state)
  if (active.length === 0 && concluded.length === 0) return <div style={muted}>No sessions.</div>
  return (
    <div>
      {active.map(s => <SessionEditor key={s.sessionId} s={s} draft={drafts[s.sessionId]} onDraft={d => setDraft(s.sessionId, d)} onSaved={onSaved} />)}
      {concluded.map(s => (
        <div key={s.sessionId} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
          <SessionSummary s={s} />
          <span style={{ ...muted, fontSize: 13 }}> · Concluded — not synced</span>
        </div>
      ))}
    </div>
  )
}

function StatesTable({ drafts, setDraft }: { drafts: Drafts; setDraft: (id: number, d: ScheduleDraft | null) => void }) {
  const [rows, setRows] = useState<StateRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [sessions, setSessions] = useState<Sessions | null | 'error'>(null)
  // The health warning links here with ?state=XX, so that state's row starts open.
  const [params] = useSearchParams()
  const linked = params.get('state')
  const [open, setOpen] = useState<Record<string, boolean>>(() => (linked ? { [linked]: true } : {}))

  const loadRows = () => api<{ states: StateRow[] }>('/admin/dash/states').then(d => setRows(d.states), () => setFailed(true))
  const loadSessions = () => api<Sessions>('/admin/dash/sync/sessions').then(setSessions, () => setSessions('error'))
  useEffect(() => { void loadRows(); void loadSessions() }, [])

  return (
    <>
      <p style={{ ...muted, fontSize: 13, margin: '0 0 16px' }}>
        Which provider reads each state, whether it can run here, and how its reads are going. Expand a state for its
        sessions and their sync schedules. Calls are the provider's total for the month, since the call log doesn't
        record a state.
      </p>
      <div className="section-card">
        {failed ? <div style={{ padding: 16, color: 'var(--danger)' }}>Couldn't load states.</div>
          : rows === null ? <div style={{ padding: 16, ...muted }}>Loading…</div>
          : (
            <DataTable
              rows={rows}
              columns={columns}
              rowKey={r => r.state}
              empty="No states."
              expand={{
                isOpen: r => !!open[r.state],
                onToggle: r => setOpen(prev => ({ ...prev, [r.state]: !prev[r.state] })),
                label: r => r.state,
                render: r => <StateSessions state={r.state} sessions={sessions} drafts={drafts} setDraft={setDraft} onSaved={() => { void loadRows(); void loadSessions() }} />,
              }}
            />
          )}
      </div>
    </>
  )
}

const TABS = [{ id: 'states', label: 'States' }, { id: 'sync-log', label: 'Sync log' }]

export default function States() {
  const [params, setParams] = useSearchParams()
  // An unknown tab value falls back to the table.
  const tab = params.get('tab') === 'sync-log' ? 'sync-log' : 'states'
  // Unsaved schedule edits live here, so neither collapsing a row nor the Sync log tab discards them.
  const [drafts, setDrafts] = useState<Drafts>({})
  const setDraft = (id: number, d: ScheduleDraft | null) => setDrafts(prev => {
    const next = { ...prev }
    if (d) next[id] = d; else delete next[id]
    return next
  })

  function select(id: string) {
    const next = new URLSearchParams(params)
    if (id === 'sync-log') next.set('tab', 'sync-log')
    else next.delete('tab')
    setParams(next)
  }

  return (
    <div>
      <PageTitle>States</PageTitle>
      <Tabs label="States views" tabs={TABS} active={tab} onChange={select}>
        {tab === 'sync-log' ? <SyncLog /> : <StatesTable drafts={drafts} setDraft={setDraft} />}
      </Tabs>
    </div>
  )
}
