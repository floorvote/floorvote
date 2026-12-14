import { color, fontSize, fontWeight } from '../../styles/tokens'
import type { SidebarLink } from './types'

/** The admin-set links pinned near the bottom of the sidebar. Each sits under an
 *  inset rule (10px each side, like the nav rows), and the block renders nothing when there are none. Each opens in a new tab; a long label wraps. */
export function SidebarLinks({ links }: { links: SidebarLink[] }) {
  if (links.length === 0) return null
  return (
    <div style={{ flexShrink: 0 }}>
      <ul aria-label="Team links" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {links.map((l, i) => (
          <li key={`${i}-${l.url}`} style={{ paddingBottom: 8 }}>
            <div data-testid="sidebar-link-rule" style={{ borderTop: `1px solid ${color.borderDefault}`, margin: '0 10px 8px' }} />
            <a
              href={l.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6,
                padding: '2px 20px', textDecoration: 'none',
                fontSize: fontSize.sm, fontWeight: fontWeight.normal, color: color.textSecondary,
                overflowWrap: 'anywhere',
              }}
            >
              <span>{l.label}</span>
              <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base, flexShrink: 0 }}>open_in_new</span>
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}
