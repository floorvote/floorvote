import { useEffect, useRef, useState } from 'react'
import { color, fontSize, fontWeight } from '../../styles/tokens'
import type { PopPanelHandle } from '../ui/PopPanel'
import { LinkEditPanel } from './LinkEditPanel'
import type { SidebarLink } from './types'

// Text inset from the sidebar's edge, matching "Customize widgets" (10 margin + 10 padding).
const ROW_INSET = 20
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

  const rule = <div data-testid="sidebar-link-rule" style={{ borderTop: `1px solid ${color.borderDefault}`, marginBottom: 8 }} />

  return (
    <div style={{ flexShrink: 0 }}>
      {links.length > 0 && (
        <ul aria-label="Team links" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {links.map((l, i) => (
            <li
              key={`${i}-${l.url}`}
              onMouseEnter={() => setActive(i)}
              onMouseLeave={() => setActive(null)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              style={{ paddingBottom: i === links.length - 1 && editable ? 2 : 8 }}
            >
              {rule}
              {/* The pencil is positioned against this box, below the rule, so its top matches the anchor's. */}
              <div style={{ position: 'relative' }}>
              <a
                href={l.url}
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 6,
                  padding: `2px ${ROW_INSET}px`, textDecoration: 'none', ...rowText, overflowWrap: 'anywhere',
                }}
              >
                <span>{l.label}</span>
                <span
                  className="material-symbols-outlined"
                  aria-hidden="true"
                  style={{ fontSize: fontSize.base, flexShrink: 0, visibility: editable && active === i ? 'hidden' : 'visible' }}
                >open_in_new</span>
              </a>
              {editable && (
                // Overlaid on the open-in-new icon's spot (same inset, same top), so it
                // sits on the label's line. A sibling of the anchor: a button can't nest in a link.
                <button
                  type="button"
                  aria-label={`Edit ${l.label}…`}
                  onClick={(e) => open(i, e.currentTarget)}
                  style={{
                    position: 'absolute', top: 2, right: ROW_INSET, display: 'flex', padding: 0,
                    background: 'none', border: 'none', cursor: 'pointer',
                    color: color.textSecondary, opacity: active === i ? 1 : 0,
                  }}
                >
                  <span className="material-symbols-outlined" aria-hidden="true" style={{ fontSize: fontSize.base }}>edit</span>
                </button>
              )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {editable && (
        <>
          {links.length === 0 && rule}
          <button
            ref={addRef}
            type="button"
            onClick={(e) => open(null, e.currentTarget)}
            style={{
              display: 'block', textAlign: 'left', width: '100%', padding: `2px ${ROW_INSET}px`, margin: '0 0 8px',
              ...rowText, background: 'none', border: 'none', cursor: 'pointer',
            }}
          >
            Add link…
          </button>
        </>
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
