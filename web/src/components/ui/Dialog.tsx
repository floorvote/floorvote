import { useRef } from 'react'
import { createPortal } from 'react-dom'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { color, radius, shadow } from '../../styles/tokens'
import { useFocusTrap } from '../../lib/useFocusTrap'

interface DialogProps {
  onClose: () => void
  label?: string
  labelledBy?: string
  /** The id of the element whose text describes the dialog (its body copy). */
  describedBy?: string
  initialFocus?: 'first' | 'container' | RefObject<HTMLElement | null>
  cardStyle?: CSSProperties
  /** A class on the card, for a rule inline styles cannot hold (a `vh` value with a `dvh` override). */
  cardClassName?: string
  dismissOnBackdrop?: boolean
  /** Where the card sits: centered (default), or docked to the bottom edge as a sheet. A sheet sets its own width and corners through cardStyle. */
  align?: 'center' | 'bottom'
  children: ReactNode
}

export function Dialog({
  onClose, label, labelledBy, describedBy, initialFocus = 'first', cardStyle, cardClassName, dismissOnBackdrop = true, align = 'center', children,
}: DialogProps) {
  const cardRef = useRef<HTMLDivElement>(null)
  useFocusTrap({ active: true, containerRef: cardRef, onEscape: onClose, initialFocus })

  return createPortal(
    <div
      data-testid="dialog-backdrop"
      role="presentation"
      onClick={(e) => { if (dismissOnBackdrop && e.target === e.currentTarget) onClose() }}
      style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.3)',
               display: 'flex', alignItems: align === 'bottom' ? 'flex-end' : 'center', justifyContent: 'center', zIndex: 1000 }}
    >
      <div
        ref={cardRef}
        className={cardClassName}
        role="dialog"
        aria-modal="true"
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        tabIndex={-1}
        style={{ background: color.white, borderRadius: radius.lg, boxShadow: shadow.lg,
                 padding: 24, width: 400, maxWidth: 'calc(100vw - 32px)', position: 'relative',
                 outline: 'none', ...cardStyle }}
      >
        {children}
      </div>
    </div>,
    document.body,
  )
}
