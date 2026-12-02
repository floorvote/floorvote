import { useState } from 'react'
import { api } from '../lib/api'
import { presetsFor, matchPreset } from '../lib/syncPresets'
import { relative, absolute } from '../lib/time'

/** One session as the sessions endpoint (`/admin/dash/sync/sessions`) sends it. */
export type SyncSession = {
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
  defaultFullHours: number[]
  defaultRawHours: number[]
  /** A snapshot provider's session has no raw pass, so no raw hours to set. */
  snapshot: boolean
  syncEnabled: boolean
  sineDie: boolean
}

const muted = { color: 'var(--muted)' } as const

/** An unsaved edit of one session's schedule, kept by the page so it outlives the editor. */
export type ScheduleDraft = { full: number[]; raw: number[]; enabled: boolean }

/** The session's name, years, bill count, and last sync, shared by live and concluded sessions. */
export function SessionSummary({ s }: { s: SyncSession }) {
  const bills = `${s.billCount.toLocaleString()} bill${s.billCount === 1 ? '' : 's'}`
  return (
    <>
      <strong style={{ fontSize: 14 }}>{s.sessionName}</strong>
      {' '}
      <span style={{ ...muted, fontSize: 13 }}>
        {s.yearStart}–{s.yearEnd} · {bills} ·{' '}
        <span title={absolute(s.lastSyncedAt)}>{s.lastSyncedAt ? `Last synced ${relative(s.lastSyncedAt)}` : 'Never synced'}</span>
      </span>
    </>
  )
}

function HourGrid({ label, value, onChange }: { label: string; value: number[]; onChange: (hrs: number[]) => void }) {
  const set = new Set(value)
  return (
    <div role="group" aria-label={label} style={{ display: 'grid', gridTemplateColumns: 'repeat(12, 1fr)', gap: 4, maxWidth: 420 }}>
      {Array.from({ length: 24 }, (_, h) => {
        const on = set.has(h)
        return (
          <button
            key={h}
            type="button"
            aria-pressed={on}
            onClick={() => {
              const next = new Set(set)
              if (on) next.delete(h); else next.add(h)
              onChange(Array.from(next).sort((a, b) => a - b))
            }}
            style={{
              padding: '4px 0', fontSize: 11, borderRadius: 4, cursor: 'pointer',
              border: '1px solid var(--border)',
              background: on ? 'var(--accent)' : 'white',
              color: on ? 'white' : 'var(--fg)',
            }}
          >{h}</button>
        )
      })}
    </div>
  )
}

/**
 * The schedule editor for one live session: full and raw sync hours, the enabled switch, and presets.
 * It keeps its own edit, so a failed save shows the error and leaves the edit in place.
 */
export function SessionEditor({ s, draft, onDraft, onSaved }: {
  s: SyncSession
  /** The unsaved edit, if any; the page owns it so collapsing the row or leaving the tab keeps it. */
  draft?: ScheduleDraft
  onDraft: (d: ScheduleDraft | null) => void
  onSaved: () => void
}) {
  const full = draft?.full ?? s.fullSyncHours
  const raw = draft?.raw ?? s.rawSyncHours
  const enabled = draft?.enabled ?? s.syncEnabled
  const setFull = (f: number[]) => onDraft({ full: f, raw, enabled })
  const setRaw = (r: number[]) => onDraft({ full, raw: r, enabled })
  const setEnabled = (e: boolean) => onDraft({ full, raw, enabled: e })
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const presets = presetsFor(s)
  const preset = matchPreset(presets, full, raw, s.snapshot)

  function applyPreset(id: string) {
    const p = presets.find(p => p.id === id)
    if (!p) return
    onDraft({ full: p.full, raw: p.raw, enabled })
  }

  async function save() {
    setSaving(true); setErr(null)
    try {
      await api(`/admin/dash/sync/session/${s.sessionId}`, {
        method: 'PUT',
        body: JSON.stringify({ fullSyncHoursEt: full, rawSyncHoursEt: raw, syncEnabled: enabled }),
      })
      onDraft(null)
      onSaved()
    } catch (e: any) {
      setErr(e?.message ?? 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ padding: '12px 0', borderBottom: '1px solid var(--border)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <div><SessionSummary s={s} /></div>
        <label style={{ fontSize: 13, color: 'var(--muted)' }}>
          <input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> sync enabled
        </label>
      </div>
      <div style={{ marginTop: 10, fontSize: 12, color: 'var(--muted)' }}>Preset</div>
      <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
        {presets.map(p => (
          <button key={p.id} type="button" onClick={() => applyPreset(p.id)}
            style={{ padding: '4px 10px', fontSize: 12, borderRadius: 4, cursor: 'pointer',
              border: '1px solid var(--border)', background: preset === p.id ? 'var(--accent)' : 'white',
              color: preset === p.id ? 'white' : 'var(--fg)' }}>{p.label}</button>
        ))}
        <span style={{ alignSelf: 'center', fontSize: 12, color: 'var(--muted)' }}>
          {preset === 'custom' ? '(custom)' : ''}
        </span>
      </div>
      <div style={{ marginTop: 12, fontSize: 12, color: 'var(--muted)' }}>Full sync hours (ET)</div>
      <div style={{ marginTop: 4 }}><HourGrid label="Full sync hours (ET)" value={full} onChange={setFull} /></div>
      {!s.snapshot && (
        <>
          <div style={{ marginTop: 12, fontSize: 12, color: 'var(--muted)' }}>Raw sync hours (ET)</div>
          <div style={{ marginTop: 4 }}><HourGrid label="Raw sync hours (ET)" value={raw} onChange={setRaw} /></div>
        </>
      )}
      {err && <div style={{ marginTop: 8, color: 'var(--danger)', fontSize: 13 }}>{err}</div>}
      <div style={{ marginTop: 12 }}>
        <button type="button" onClick={save} disabled={saving}
          style={{ padding: '6px 14px', fontSize: 13, borderRadius: 6, cursor: 'pointer',
            border: 'none', background: 'var(--accent)', color: 'white', opacity: saving ? 0.6 : 1 }}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
