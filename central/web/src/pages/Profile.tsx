import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { PageTitle } from '../components/PageTitle'
import { Section } from '../components/Section'
import { useAuth } from '../lib/auth'

type ProfileData = { email: string; name: string; title: string }

// Same look as the member app's profile card: small muted labels over bordered inputs.
const labelStyle = { display: 'block', fontSize: 12, fontWeight: 500, color: 'var(--muted)', marginBottom: 4 } as const
const inputStyle = {
  display: 'block', width: '100%', padding: '8px 12px', fontSize: 14, borderRadius: 6,
  border: '1px solid #cbd5e1', color: 'var(--fg)', boxSizing: 'border-box' as const,
}

export default function Profile() {
  const { setName: setFooterName } = useAuth()
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    api<ProfileData>('/admin/dash/profile')
      .then(p => { setEmail(p.email); setName(p.name); setTitle(p.title) })
      .catch(e => setErr(e?.message ?? 'Could not load your profile'))
      .finally(() => setLoaded(true))
  }, [])

  async function save() {
    setSaving(true); setSaved(false); setErr(null)
    try {
      const p = await api<ProfileData>('/admin/dash/profile', { method: 'PUT', body: JSON.stringify({ name, title }) })
      setName(p.name); setTitle(p.title); setSaved(true); setFooterName(p.name)
    } catch (e: any) {
      setErr(e?.message ?? 'Save failed')
    } finally {
      setSaving(false)
    }
  }

  if (!loaded) return <div style={{ color: 'var(--muted)' }}>Loading…</div>

  return (
    <div>
      <PageTitle>Profile</PageTitle>
      <p style={{ color: 'var(--muted)', fontSize: 14, marginBottom: 20, maxWidth: 560 }}>
        Your name and title are kept here once. Each time you sign in to an organization's instance, it
        updates its copy, so you appear the same way everywhere. The title also marks you as operator
        staff, for example "Operator support."
      </p>
      <div style={{ maxWidth: 560 }}>
        <Section title="Your details">
          <div style={{ padding: 20 }}>
            <div data-field="email" style={{ marginBottom: 20 }}>
              <span style={labelStyle}>Email</span>
              <div style={{ fontSize: 14, overflowWrap: 'anywhere' }}>{email}</div>
            </div>
            <div data-field="name" style={{ marginBottom: 20 }}>
              <label htmlFor="profile-name" style={labelStyle}>Name</label>
              <input id="profile-name" style={inputStyle} value={name} maxLength={100} placeholder="Your name"
                onChange={e => { setName(e.target.value); setSaved(false) }} />
            </div>
            <div data-field="title" style={{ marginBottom: 20 }}>
              <label htmlFor="profile-title" style={labelStyle}>Title</label>
              <input id="profile-title" style={inputStyle} value={title} maxLength={200} placeholder="Operator support"
                onChange={e => { setTitle(e.target.value); setSaved(false) }} />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
              <button type="button" onClick={save} disabled={saving}
                style={{ padding: '8px 20px', fontSize: 14, fontWeight: 500, borderRadius: 6, cursor: 'pointer',
                  border: 'none', background: 'var(--accent)', color: 'white', opacity: saving ? 0.6 : 1 }}>
                {saving ? 'Saving…' : 'Save'}
              </button>
              {saved && <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--success)' }}>Profile saved.</span>}
              {err && <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--danger)' }}>{err}</span>}
            </div>
          </div>
        </Section>
      </div>
    </div>
  )
}
