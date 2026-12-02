import { useEffect, useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'
import { Wordmark } from '../../../../shared/Wordmark'

const NAV = [
  { to: '/', label: 'Overview' },
  { to: '/adoption', label: 'Adoption' },
  { to: '/tenants', label: 'Tenants' },
  { to: '/states', label: 'States' },
  { to: '/budget', label: 'Budget' },
]

export default function Layout() {
  const { identity, logout } = useAuth()
  const [operator, setOperator] = useState('')
  // Public endpoint, no auth. Any failure leaves the plain caption.
  useEffect(() => {
    let live = true
    fetch('/api/health')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (live && typeof d?.operator === 'string') setOperator(d.operator.trim()) })
      .catch(() => {})
    return () => { live = false }
  }, [])
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', minHeight: '100vh' }}>
      <aside style={{
        background: 'white',
        borderRight: '1px solid var(--border)',
        padding: '20px 12px',
        position: 'sticky',
        top: 0,
        height: '100vh',
        display: 'flex',
        flexDirection: 'column',
      }}>
        <div style={{ padding: '0 12px 16px' }}>
          <Wordmark size={20} />
          <div style={{ fontSize: 11, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--muted)', marginTop: 4 }}>
            {operator ? `Central Admin · ${operator}` : 'Central Admin'}
          </div>
        </div>
        <nav style={{ flex: 1, overflowY: 'auto' }}>
          {NAV.map(n => (
            <NavLink
              key={n.to}
              to={n.to}
              end={n.to === '/'}
              style={({ isActive }) => ({
                display: 'block',
                padding: '8px 12px',
                borderRadius: 6,
                fontSize: 14,
                color: isActive ? 'white' : 'var(--fg)',
                background: isActive ? 'var(--accent)' : 'transparent',
                marginBottom: 2,
              })}
            >
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div style={{ fontSize: 12, color: 'var(--muted)', paddingTop: 12 }}>
          <div style={{ color: 'var(--fg)', overflowWrap: 'anywhere' }}>{identity?.name?.trim() || identity?.email}</div>
          <NavLink
            to="/profile"
            style={({ isActive }) => ({
              display: 'block',
              marginTop: 6,
              padding: '6px 12px',
              borderRadius: 6,
              color: isActive ? 'white' : 'var(--accent)',
              background: isActive ? 'var(--accent)' : 'transparent',
            })}
          >
            Profile
          </NavLink>
          <button onClick={logout} style={{ display: 'block', marginTop: 6, background: 'transparent', border: 'none', color: 'var(--muted)', cursor: 'pointer', padding: 0 }}>
            Sign out
          </button>
        </div>
      </aside>
      <main style={{ padding: 24 }}>
        <Outlet />
      </main>
    </div>
  )
}
