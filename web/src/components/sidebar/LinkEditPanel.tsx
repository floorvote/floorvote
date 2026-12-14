import { useEffect, useRef, useState } from 'react'
import type { Ref } from 'react'
import { apiFetch } from '../../lib/api'
import { color, radius, fontSize, fontWeight, shadow } from '../../styles/tokens'
import { PopPanel, type PopPanelHandle } from '../ui/PopPanel'
import { primaryButtonColors } from '../../styles/primaryButton'
import type { SidebarLink } from './types'

export const MAX_LINKS = 5
export const MAX_LABEL = 40

/** Mirrors the server's rules for one sidebar link. */
export function validateLink(label: string, url: string): { label?: string; url?: string } {
  const errors: { label?: string; url?: string } = {}
  const l = label.trim()
  if (l.length === 0) errors.label = 'Enter a label.'
  else if (l.length > MAX_LABEL) errors.label = `Label must be ${MAX_LABEL} characters or fewer.`
  const u = url.trim()
  let ok = u.startsWith('https://')
  if (ok) { try { new URL(u) } catch { ok = false } }
  if (ok && new URL(u).hostname === '') ok = false
  if (!ok) errors.url = 'URL must be a full address starting with https://'
  return errors
}

const fieldStyle = {
  width: '100%', boxSizing: 'border-box' as const, fontSize: fontSize.sm, padding: '5px 8px',
  borderRadius: radius.sm, border: `1px solid ${color.borderDefault}`, fontFamily: 'inherit',
  background: color.white, color: color.textPrimary,
  // The global focus ring is offset 2px: that would paint over the caption above and the
  // counter or hint below, so hug the border and leave the gap to the captions' margins.
  outlineOffset: 0,
}
const errorStyle = { fontSize: fontSize.xs, color: color.textDanger, marginTop: 2 }
const buttonStyle = {
  fontSize: fontSize.sm, padding: '4px 10px', borderRadius: radius.sm, cursor: 'pointer',
  border: `1px solid ${color.borderDefault}`, background: 'none', color: color.textSecondary,
}
// The saved views' Delete confirmation (BillList/ViewSwitcher): red border, bold red text.
const dangerButtonStyle = {
  ...buttonStyle, border: `1px solid ${color.borderRedChip}`, background: color.white,
  color: color.textDanger, fontWeight: fontWeight.semibold,
}

function Panel({ links, index, onSaved, close, onRemoved }: {
  links: SidebarLink[]
  /** Index being edited, or null when adding. */
  index: number | null
  onSaved: () => void | Promise<void>
  close: () => void
  onRemoved: () => void
}) {
  const editing = index !== null ? links[index] : null
  const [label, setLabel] = useState(editing?.label ?? '')
  const [url, setUrl] = useState(editing?.url ?? '')
  const [errors, setErrors] = useState<{ label?: string; url?: string }>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Remove asks first, as deleting a saved view does: the link goes for every member.
  const [confirmingRemove, setConfirmingRemove] = useState(false)
  const removeRef = useRef<HTMLButtonElement>(null)
  const confirmCancelRef = useRef<HTMLButtonElement>(null)
  const focusRemoveRef = useRef(false)
  useEffect(() => {
    if (confirmingRemove) confirmCancelRef.current?.focus()
    else if (focusRemoveRef.current) { focusRemoveRef.current = false; removeRef.current?.focus() }
  }, [confirmingRemove])
  const atLimit = index === null && links.length >= MAX_LINKS

  async function write(next: SidebarLink[], removed = false) {
    setBusy(true)
    setServerError(null)
    try {
      await apiFetch('/admin/config', { method: 'PUT', body: JSON.stringify({ sidebar_links: next }) })
      await onSaved()
      if (removed) onRemoved()
      close()
    } catch (e) {
      setServerError(e instanceof Error ? e.message : 'Could not save.')
      setBusy(false)
    }
  }

  function save() {
    const errs = validateLink(label, url)
    setErrors(errs)
    if (errs.label || errs.url) return
    const entry = { label: label.trim(), url: url.trim() }
    write(index === null ? [...links, entry] : links.map((l, i) => (i === index ? entry : l)))
  }

  return (
    <div
      style={{
        background: color.white, border: `1px solid ${color.borderDefault}`, borderRadius: radius.md,
        boxShadow: shadow.md, padding: 14, width: 280, maxWidth: '90vw',
      }}
    >
      <div style={{ fontSize: fontSize.sm, fontWeight: fontWeight.semibold, marginBottom: 8 }}>
        {index === null ? 'Add link' : 'Edit link'}
      </div>
      {atLimit ? (
        <>
          <div style={{ fontSize: fontSize.sm, color: color.textSecondary, marginBottom: 10 }}>
            The limit of {MAX_LINKS} links is reached. Remove one to add another.
          </div>
          <button type="button" style={buttonStyle} onClick={close}>Cancel</button>
        </>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); if (!busy) save() }}>
          <div style={{ fontSize: fontSize.xs, color: color.textSlate500, marginBottom: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
              <label htmlFor="sidebar-link-label">Label</label>
              {/* Red once typing has stopped: maxLength caps the raw value, so key on its length. */}
              <span style={label.length >= MAX_LABEL ? { color: color.textDanger } : undefined}>{label.length} of {MAX_LABEL} characters</span>
            </div>
            <input id="sidebar-link-label" type="text" value={label} maxLength={MAX_LABEL} onChange={(e) => setLabel(e.target.value)} style={fieldStyle} />
            {errors.label && <div role="alert" style={errorStyle}>{errors.label}</div>}
          </div>
          <div style={{ fontSize: fontSize.xs, color: color.textSlate500, marginBottom: 10 }}>
            <label htmlFor="sidebar-link-url" style={{ display: 'block', marginBottom: 4 }}>URL</label>
            <input id="sidebar-link-url" type="text" value={url} onChange={(e) => setUrl(e.target.value)} style={fieldStyle} />
            <div style={{ fontSize: fontSize.xs, color: color.textMuted, marginTop: 4 }}>Must start with https://</div>
            {errors.url && <div role="alert" style={errorStyle}>{errors.url}</div>}
          </div>
          {serverError && <div role="alert" style={{ ...errorStyle, marginBottom: 8 }}>{serverError}</div>}
          {confirmingRemove ? (
            <div style={{
              display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', borderRadius: radius.sm,
              background: color.bgDangerSoft, color: color.textDanger,
            }}>
              <span style={{ flex: 1, minWidth: 0, fontSize: fontSize.sm, fontWeight: fontWeight.medium }}>Remove this link for everyone?</span>
              <button
                ref={confirmCancelRef} type="button" style={{ ...buttonStyle, background: color.white }}
                onClick={() => { focusRemoveRef.current = true; setConfirmingRemove(false) }}
              >Cancel</button>
              <button
                type="button" disabled={busy} style={dangerButtonStyle}
                onClick={() => write(links.filter((_, i) => i !== index), true)}
              >Remove</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button type="submit" disabled={busy} style={{ ...buttonStyle, border: 'none', ...primaryButtonColors(busy) }}>Save</button>
              <button type="button" style={buttonStyle} onClick={close}>Cancel</button>
              {index !== null && (
                <button
                  ref={removeRef} type="button" disabled={busy} onClick={() => setConfirmingRemove(true)}
                  style={{ ...buttonStyle, marginLeft: 'auto', color: color.textDanger }}
                >Remove</button>
              )}
            </div>
          )}
        </form>
      )}
    </div>
  )
}

export function LinkEditPanel({ links, index, onSaved, onClose, onRemoved, anchor, triggerRef, ref }: {
  links: SidebarLink[]
  index: number | null
  onSaved: () => void | Promise<void>
  onClose: () => void
  onRemoved: () => void
  anchor: DOMRect | null
  triggerRef: React.RefObject<HTMLElement | null>
  ref: Ref<PopPanelHandle>
}) {
  // The panel closes itself through PopPanel's handle so the exit animation runs.
  const handle = ref as React.RefObject<PopPanelHandle | null>
  return (
    <PopPanel
      ref={ref}
      onClose={onClose}
      triggerRef={triggerRef}
      ariaLabel={index === null ? 'Add link' : 'Edit link'}
      transformOrigin="bottom left"
      enterOffsetY={6}
      positionStyle={{
        position: 'fixed',
        left: anchor ? anchor.left : 8,
        bottom: anchor ? window.innerHeight - anchor.top + 6 : 70,
        width: 280, maxHeight: 'min(70vh, 480px)', display: 'flex', flexDirection: 'column',
      }}
    >
      <Panel links={links} index={index} onSaved={onSaved} onRemoved={onRemoved} close={() => handle.current?.close()} />
    </PopPanel>
  )
}
