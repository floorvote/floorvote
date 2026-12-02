import { KeyboardEvent, ReactNode, useId, useRef } from 'react'

export type TabDef = { id: string; label: ReactNode }

/**
 * Accessible tabs: a tablist of buttons plus one tabpanel for the active tab's content.
 * Controlled, so the page can keep the active tab in the address. Arrow keys, Home, and End
 * move focus and select; only the selected tab is in the tab order.
 */
export function Tabs({ tabs, active, onChange, label, children }: {
  tabs: TabDef[]
  active: string
  onChange: (id: string) => void
  label: string
  children: ReactNode
}) {
  const base = useId()
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const tabId = (id: string) => `${base}-tab-${id}`
  const panelId = `${base}-panel`

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const i = tabs.findIndex(t => t.id === active)
    let next = -1
    if (e.key === 'ArrowRight') next = (i + 1) % tabs.length
    else if (e.key === 'ArrowLeft') next = (i - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = tabs.length - 1
    if (next < 0) return
    e.preventDefault()
    onChange(tabs[next].id)
    refs.current[tabs[next].id]?.focus()
  }

  return (
    <div>
      <div role="tablist" aria-label={label} className="tabs" onKeyDown={onKeyDown}>
        {tabs.map(t => {
          const selected = t.id === active
          return (
            <button
              key={t.id}
              ref={el => { refs.current[t.id] = el }}
              type="button"
              role="tab"
              id={tabId(t.id)}
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              className="tab"
              onClick={() => onChange(t.id)}
            >
              {t.label}
            </button>
          )
        })}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={tabId(active)} tabIndex={0}>
        {children}
      </div>
    </div>
  )
}
