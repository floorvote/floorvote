import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { SummaryCard } from '../components/SummaryCard'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'
import { Section } from '../components/Section'
import { Sparkline } from '../components/Sparkline'
import { Warning, warningSentences } from '../lib/warnings'
import { Series, metricValues, sumDown, lastValue, latestTotal, useExcludeInternal, useShowInactive } from '../lib/adoptionSeries'

type TenantLink = { id: string; name: string; url: string | null; active: boolean }

const CARDS: { key: string; label: string }[] = [
  { key: 'active_members_7d', label: 'Active members (7d)' },
  { key: 'total_members', label: 'Total members' },
  { key: 'votes_cast', label: 'Votes cast' },
  { key: 'comments_written', label: 'Comments' },
]

// An instance's Site link signs the operator in to it: the instance's operator
// sign-in start sends the browser back here for a one-time handoff. Tenants
// self-report their URL, so only link http(s) values.
function siteHref(url: string | null): { href: string; host: string } | null {
  if (!url) return null
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    return { href: `${u.origin}/api/auth/operator/start`, host: u.host }
  } catch {
    return null
  }
}

function Trend({ label, values }: { label: string; values: (number | null)[] }) {
  const points = values.filter((v): v is number => v !== null)
  return (
    <span role="img" aria-label={`${label} trend`} style={{ display: 'inline-block' }}>
      <Sparkline values={points} width={120} height={28} />
    </span>
  )
}

type Row = { tenant: TenantLink; members: number; active: number; trend: (number | null)[]; health: string[] }

export default function Overview() {
  const [tenants, setTenants] = useState<TenantLink[] | null>(null)
  const [series, setSeries] = useState<Series | null>(null)
  const [failed, setFailed] = useState(false)
  const [warnings, setWarnings] = useState<Warning[]>([])
  const [days, setDays] = useState(90)
  const [excludeInternal, setExcludeInternal] = useExcludeInternal()
  const [showInactive, setShowInactive] = useShowInactive()

  useEffect(() => {
    api<{ tenants: { list: TenantLink[] } }>('/admin/dash/overview').then(d => setTenants(d?.tenants?.list ?? []), () => setFailed(true))
    api<{ warnings: Warning[] }>('/admin/dash/health').then(d => setWarnings(d?.warnings ?? [])).catch(() => setWarnings([]))
  }, [])

  useEffect(() => {
    let stale = false
    api<Series>(`/admin/dash/engagement/series?days=${days}`).then(s => { if (!stale) setSeries(s) }, () => { if (!stale) setFailed(true) })
    return () => { stale = true }
  }, [days])

  const view = useMemo(() => {
    if (!tenants || !series) return null
    const shown = tenants.filter(t => showInactive || t.active)
    const rows: Row[] = shown.map(tenant => {
      const total = metricValues(series, 'total_members', tenant.id, excludeInternal)
      const active = metricValues(series, 'active_members_7d', tenant.id, excludeInternal)
      return {
        tenant,
        members: lastValue(total) ?? 0,
        active: lastValue(active) ?? 0,
        trend: active,
        health: warningSentences(warnings, tenant.id),
      }
    })
    const cards = CARDS.map(c => {
      const perTenant = shown.map(t => metricValues(series, c.key, t.id, excludeInternal))
      return { ...c, aggregate: sumDown(perTenant), value: latestTotal(perTenant) ?? 0 }
    })
    return { rows, cards }
  }, [tenants, series, warnings, excludeInternal, showInactive])

  const columns: Column<Row>[] = [
    {
      key: 'name',
      header: 'Tenant',
      cell: r => (
        <>
          <Link to={`/tenants/${r.tenant.id}`}>{r.tenant.name}</Link>
          {!r.tenant.active && <span style={{ marginLeft: 8, fontSize: 11, color: 'var(--muted)' }}>(inactive)</span>}
        </>
      ),
    },
    {
      key: 'site',
      header: 'Site',
      cell: r => {
        const site = siteHref(r.tenant.url)
        if (!site) return '—'
        // The instance starts an operator sign-in from another site only when the
        // Referer's origin is this dashboard's, so the link sends its origin.
        return <a href={site.href} target="_blank" rel="noopener" referrerPolicy="strict-origin-when-cross-origin" aria-label={`${r.tenant.name} site`}>{site.host}</a>
      },
    },
    { key: 'members', header: 'Members', cell: r => r.members.toLocaleString() },
    { key: 'active', header: 'Active (7d)', cell: r => r.active.toLocaleString() },
    { key: 'trend', header: 'Trend', cell: r => <Trend label={r.tenant.name} values={r.trend} /> },
    {
      key: 'health',
      header: 'Health',
      cell: r => r.health.length === 0
        ? 'OK'
        : r.health.map(s => <div key={s} style={{ color: 'var(--warning)' }}>{s}</div>),
    },
  ]

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 12 }}>
        <PageTitle>Overview</PageTitle>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center', fontSize: 13 }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={excludeInternal} onChange={e => setExcludeInternal(e.target.checked)} />
            Exclude internal users
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}>
            <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
            Show inactive tenants
          </label>
          <select
            aria-label="Date range"
            value={days}
            onChange={e => setDays(Number(e.target.value))}
            style={{ padding: '6px 10px', border: '1px solid var(--border)', borderRadius: 6, fontSize: 13 }}
          >
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last 365 days</option>
          </select>
        </div>
      </div>

      {warnings.length > 0 && (
        <section
          aria-label="Warnings"
          style={{ border: '1px solid var(--warning)', borderLeftWidth: 4, borderRadius: 6, padding: '12px 16px', marginBottom: 24, background: 'var(--card)' }}
        >
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {warnings.map(w => (
              <li key={`${w.kind}-${w.link}-${w.sentence}`}><Link to={w.link}>{w.sentence}</Link></li>
            ))}
          </ul>
        </section>
      )}

      {failed ? (
        <div style={{ color: 'var(--danger)' }}>Couldn't load tenants.</div>
      ) : !view ? (
        <div style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16, marginBottom: 24 }}>
            {view.cards.map(c => (
              <SummaryCard
                key={c.key}
                label={c.label}
                value={c.value.toLocaleString()}
                footnote={<Trend label={c.label} values={c.aggregate} />}
              />
            ))}
          </div>
          <Section title="Tenants">
            <DataTable rows={view.rows} columns={columns} rowKey={r => r.tenant.id} empty="No tenants." />
          </Section>
        </>
      )}
    </div>
  )
}
