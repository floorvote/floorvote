import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { apiFetch, ApiError } from '../lib/api'
import { color, radius, fontSize, fontWeight } from '../styles/tokens'

interface MemberProfileEditorProps {
  member: { id: string; name: string; title: string | null }
  onCancel: () => void
  /** Called with the name and title as the server stored them. */
  onSaved: (profile: { name: string; title: string | null }) => void
}

const FIELD: React.CSSProperties = {
  flex: '1 1 140px', minWidth: 0, fontSize: fontSize.sm, padding: '5px 8px', boxSizing: 'border-box',
  border: `1px solid ${color.borderDefault}`, borderRadius: radius.md, color: color.textPrimary,
}

/**
 * The inline editor in a member's row for an admin to change their name and
 * title, laid out like the email editor. The server trims and caps both, and
 * refuses a superadmin and a superadmin-provisioned account, whose profile comes
 * from central. Its message shows here and nothing on the row changes.
 */
export function MemberProfileEditor({ member, onCancel, onSaved }: MemberProfileEditorProps) {
  const [name, setName] = useState(member.name)
  const [title, setTitle] = useState(member.title ?? '')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const errorId = useId()

  useEffect(() => { nameRef.current?.focus() }, [])

  async function handleSubmit(e?: FormEvent) {
    e?.preventDefault()
    if (sending) return
    setSending(true)
    setError(null)
    try {
      const res = await apiFetch<{ ok: true; name?: string; title?: string | null }>(`/admin/members/${member.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, title }),
      })
      onSaved({ name: res.name ?? name.trim(), title: res.title === undefined ? (title.trim() || null) : res.title })
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't save the name and title. Try again.")
      setSending(false)
      // The fields were disabled while saving, which drops focus.
      requestAnimationFrame(() => nameRef.current?.focus())
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape' && !sending) {
      e.preventDefault()
      onCancel()
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <input
          ref={nameRef}
          type="text"
          autoComplete="off"
          aria-label="Name"
          placeholder="Name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={sending}
          style={{ ...FIELD, opacity: sending ? 0.6 : 1 }}
        />
        <input
          type="text"
          autoComplete="off"
          aria-label="Title"
          placeholder="Title"
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-invalid={error ? 'true' : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={sending}
          style={{ ...FIELD, opacity: sending ? 0.6 : 1 }}
        />
        <button
          type="submit"
          disabled={sending}
          style={{
            padding: '5px 12px', background: color.billBadgeNavy, color: color.textOnFill,
            border: 'none', borderRadius: radius.md, fontSize: fontSize.sm, fontWeight: fontWeight.semibold,
            cursor: sending ? 'not-allowed' : 'pointer', opacity: sending ? 0.5 : 1,
          }}
        >
          {sending ? 'Saving…' : 'Save'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          onKeyDown={handleKeyDown}
          disabled={sending}
          style={{
            background: 'none', border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
            padding: '5px 10px', fontSize: fontSize.sm, color: color.textSecondary,
            cursor: sending ? 'not-allowed' : 'pointer',
          }}
        >
          Cancel
        </button>
      </div>
      {error && (
        <p id={errorId} role="alert" style={{ fontSize: fontSize.sm, color: color.textErrorRed, margin: '6px 0 0' }}>
          {error}
        </p>
      )}
    </form>
  )
}
