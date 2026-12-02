import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { DataTable, Column } from '../components/DataTable'
import { PageTitle } from '../components/PageTitle'

type Attempt = {
  tenantId: string
  tenantName: string
  email: string
  ipCountry: string | null
  userAgent: string | null
  createdAt: string
}

const muted = { color: 'var(--muted)' }

const columns: Column<Attempt>[] = [
  { key: 'tenant', header: 'Tenant', cell: a => a.tenantName },
  { key: 'email', header: 'Email', cell: a => a.email },
  { key: 'country', header: 'Country', cell: a => <span style={muted}>{a.ipCountry ?? '—'}</span> },
  { key: 'time', header: 'Time', cell: a => <span style={muted}>{new Date(a.createdAt + 'Z').toLocaleString()}</span> },
]

export default function UnknownLogins() {
  const [attempts, setAttempts] = useState<Attempt[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api<{ attempts: Attempt[] }>('/admin/dash/unknown-logins')
      .then(d => setAttempts(d.attempts))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [])

  return (
    <div>
      <PageTitle>Unknown login attempts</PageTitle>
      <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20 }}>
        Login attempts from email addresses not registered on a particular tenant. Pulled from each tenant via RPC.
      </p>
      {loading ? (
        <div style={{ color: 'var(--muted)' }}>Loading…</div>
      ) : (
        <div className="section-card">
          <DataTable
            rows={attempts}
            columns={columns}
            rowKey={(a, i) => `${a.tenantId}-${a.email}-${i}`}
            empty="No unknown login attempts recorded."
          />
        </div>
      )}
    </div>
  )
}
