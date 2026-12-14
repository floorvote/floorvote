import { useEffect, useRef, useState } from 'react'
import { color, fontSize, fontWeight } from '../../styles/tokens'
import type { PopPanelHandle } from '../ui/PopPanel'
import { LinkEditPanel } from './LinkEditPanel'
import type { SidebarLink } from './types'

const rowText = { fontSize: fontSize.sm, fontWeight: fontWeight.normal, color: color.textSecondary } as const

/** The admin-set links pinned near the bottom of the sidebar. Each opens in a
 *  new tab; a long label wraps. With `editable`, admins also get a pencil per
 *  link and an "Add link…" row. Renders nothing for a member with no links. */
export function SidebarLinks({ links, editable = false, onSaved }: {
  links: SidebarLink[]
  editable?: boolean
  onSaved?: () => void | Promise<void>
}) {
  const [editing, setEditing] = useState<{ index: number | null } | null>(null)
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const [active, setActive] = useState<number | null>(null)
  const triggerRef = useRef<HTMLElement | null>(null)
  const panelRef = useRef<PopPanelHandle>(null)
  const addRef = useRef<HTMLButtonElement>(null)
  const focusAddOnClose = useRef(false)

  // After the panel's focus trap has unmounted: while it is active the app root is
  // inert, and its cleanup then restores focus to the (removed) pencil.
  useEffect(() => {
    if (editing === null && focusAddOnClose.current) { focusAddOnClose.current = false; addRef.current?.focus() }
  }, [editing])

  if (links.length === 0 && !editable) return null

  function open(index: number | null, el: HTMLElement) {
    if (editing) { panelRef.current?.close(); return }
    triggerRef.current = el
    setAnchor(el.getBoundingClientRect())
    setEditing({ index })
  }

  return (
    <div style={{ flexShrink: 0, margin: '0 10px 8px' }}>
      {links.length > 0 && (
        <>
          <div data-testid="sidebar-links-divider" style={{ borderTop: `1px solid ${color.borderDefault}`, margin: '0 0 8px' }} />
          <ul aria-label="Team links" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {links.map((l, i) => (
              <li
                key={`${i}-${l.url}`}
                onMouseEnter={() => setActive(i)}
                onMouseLeave={() => setActive(null)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(null)}
                style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}
              >
                <a
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    flex: 1, minWidth: 0, display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6,
                    padding: '2px 10px', textDecoration: 'none', ...rowText, overflowWrap: 'anywhere',
                  }}
                >
                  <span>{l.label}</span>
                  <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base, flexShrink: 0 }}>open_in_new</span>
                </a>
                {editable && (
                  <button
                    type="button"
                    aria-label={`Edit ${l.label}…`}
                    onClick={(e) => open(i, e.currentTarget)}
                    style={{
                      flexShrink: 0, background: 'none', border: 'none', padding: '2px 4px', cursor: 'pointer',
                      color: color.textSecondary, opacity: active === i ? 1 : 0,
                    }}
                  >
                    <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base }}>edit</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {editable && (
        <button
          ref={addRef}
          type="button"
          onClick={(e) => open(null, e.currentTarget)}
          style={{
            display: 'block', textAlign: 'left', width: '100%', padding: '2px 10px', marginTop: links.length > 0 ? 4 : 0,
            ...rowText, background: 'none', border: 'none', cursor: 'pointer',
          }}
        >
          Add link…
        </button>
      )}
      {editing && (
        <LinkEditPanel
          ref={panelRef}
          links={links}
          index={editing.index}
          anchor={anchor}
          triggerRef={triggerRef}
          onSaved={() => onSaved?.()}
          onRemoved={() => { focusAddOnClose.current = true }}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}
