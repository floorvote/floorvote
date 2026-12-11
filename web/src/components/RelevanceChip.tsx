import { useState } from 'react'
import { chipOutline } from '../lib/chipStyles'
import { color, fontSize, fontWeight, radius } from '../styles/tokens'
import { RELEVANCE_METER } from '../../../shared/billChipColors'

interface RelevanceChipProps {
  score: number | null
  showLabel?: boolean
  label?: string
  onClick?: () => void
  isActive?: boolean
}

export function RelevanceChip({ score, showLabel, label = 'topic relevance', onClick, isActive }: RelevanceChipProps) {
  const [hovered, setHovered] = useState(false)
  if (score == null) return null

  const chip = (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6,
      fontSize: fontSize.sm, fontWeight: fontWeight.semibold,
      padding: '3px 10px', borderRadius: radius.sm,
      border: '1px solid transparent', background: color.countChipBg, color: color.textSecondary,
      whiteSpace: 'nowrap',
      ...chipOutline(!!isActive, hovered, !!onClick),
    }}>
      <span aria-hidden="true" data-testid="relevance-meter" style={{
        display: 'inline-block', flexShrink: 0, boxSizing: 'border-box', overflow: 'hidden',
        width: RELEVANCE_METER.width, height: RELEVANCE_METER.height,
        background: RELEVANCE_METER.track, border: `1px solid ${RELEVANCE_METER.border}`, borderRadius: RELEVANCE_METER.radius,
      }}>
        <span data-testid="relevance-meter-fill" style={{
          display: 'block', height: '100%', width: `${score * 10}%`, background: RELEVANCE_METER.fill,
        }} />
      </span>
      {score}/10{showLabel ? ` ${label}` : ''}
    </span>
  )

  if (onClick) {
    return (
      <button
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); onClick() }}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        // justifySelf:start keeps the button content-sized in the bill-row grid's
        // trailing `auto` track — without it the blockified grid item stretches
        // across the empty cell, so hovering whitespace to the chip's right lit
        // the outline. (Ignored outside a grid.)
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', justifySelf: 'start' }}
      >
        {chip}
      </button>
    )
  }

  return chip
}
