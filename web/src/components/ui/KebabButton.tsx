import { forwardRef } from 'react'
import type { ButtonHTMLAttributes } from 'react'
import { color, radius, fontSize } from '../../styles/tokens'

/**
 * The vertical, centered "more" button (⋮) that opens an options menu: the one the bill page's OverflowMenu
 * draws, shared so a menu elsewhere (the composer's bill quote) gets the same icon, size, and look. It takes
 * a ref and passes its other props through, so a menu library can use it as its trigger.
 */
export const KebabButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement>>(
  function KebabButton({ style, ...rest }, ref) {
    return (
      <button
        ref={ref}
        type="button"
        data-kebab-button=""
        {...rest}
        style={{
          background: 'none',
          border: 'none',
          cursor: 'pointer',
          padding: '2px 4px',
          color: color.textSecondary,
          borderRadius: radius.sm,
          display: 'flex',
          alignItems: 'center',
          ...style,
        }}
      >
        <span className="material-symbols-outlined" style={{ fontSize: fontSize.xxl }} aria-hidden="true">more_vert</span>
      </button>
    )
  },
)
