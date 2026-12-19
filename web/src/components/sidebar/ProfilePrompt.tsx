import { useNavigate } from 'react-router-dom'
import { apiFetch } from '../../lib/api'
import { useAuth } from '../../context/AuthContext'
import { color, radius, fontSize, fontWeight, shadow } from '../../styles/tokens'

/**
 * The card above the user card that asks a member for the name and title they
 * have left empty (#1270). It goes away once both are set, and the × hides it
 * for good: the dismissal is stored on the account, so it holds on every device.
 */
export function ProfilePrompt({ missingName, missingTitle }: { missingName: boolean; missingTitle: boolean }) {
  const navigate = useNavigate()
  const { setProfilePromptDismissed } = useAuth()
  const heading = missingName && missingTitle ? 'Add your name and title' : missingName ? 'Add your name' : 'Add your title'

  function dismiss() {
    setProfilePromptDismissed()
    // A failed write only means the card returns on the next load.
    apiFetch('/users/me', { method: 'PATCH', body: JSON.stringify({ profilePromptDismissed: true }) }).catch(() => {})
  }

  return (
    <div
      style={{
        position: 'relative', marginBottom: 8, padding: '10px 28px 10px 12px',
        background: color.bgWarnSoft, border: `1px solid ${color.borderAmber}`,
        borderRadius: radius.lg, boxShadow: shadow.sm,
      }}
    >
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismiss}
        style={{
          position: 'absolute', top: 6, right: 6, display: 'flex', padding: 2,
          background: 'none', border: 'none', cursor: 'pointer', color: color.textMuted,
        }}
      >
        <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.lg }}>close</span>
      </button>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: color.textAmberDark }}>
        <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.lg }}>badge</span>
        <span style={{ fontSize: fontSize.sm, fontWeight: fontWeight.bold }}>{heading}</span>
      </div>
      <div style={{ fontSize: fontSize.sm, color: color.textSecondary, lineHeight: 1.35, margin: '4px 0 8px' }}>
        Teammates see them in comments and @mentions.
      </div>
      <button
        type="button"
        onClick={() => navigate('/account', { state: { focusField: missingName ? 'name' : 'title' } })}
        style={{
          width: '100%', padding: '6px 10px', border: 'none', borderRadius: radius.md, cursor: 'pointer',
          background: color.billBadgeNavy, color: color.textOnFill,
          fontSize: fontSize.sm, fontWeight: fontWeight.semibold,
        }}
      >
        Add name and title…
      </button>
    </div>
  )
}
