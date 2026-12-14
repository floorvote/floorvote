import { Fragment, type ReactNode } from 'react'
import { HoverTooltip } from '../../components/HoverTooltip'
import { color, radius, fontSize, fontWeight } from '../../styles/tokens'

// Renders the operator that already existed implicitly between chip groups.
//
// HoverTooltip is used here WITHOUT its `toggletip` prop, so it takes the
// plain-wrapper branch (HoverTooltip.tsx's final `else`), not the toggletip
// branch's own `<button>` — nesting this button inside that one would be
// invalid HTML, so toggletip mode is not an option here. In the plain-wrapper
// branch the bubble is rendered `aria-hidden` and gets neither a
// `role="tooltip"` nor an `aria-describedby` link (those are wired only on
// the toggletip branch, a path this component never takes). It is also
// mouse-only: HoverTooltip's handlePointerEnter ignores non-mouse pointer
// types, so a touch tap reveals nothing. In short, the bubble is a sighted
// mouse/keyboard-only visual affordance and reaches neither a touch user nor
// a screen-reader user. The `aria-label` below is what actually carries the
// state-and-effect semantics to assistive tech; the tooltip is a visual
// enhancement layered on top of it, not the accessibility mechanism.
/** `names` joined for a sentence: "A or B", "A, B, or C" (serial comma). */
export function joinNames(names: readonly string[], word: 'or' | 'and'): string {
  if (names.length <= 2) return names.join(` ${word} `)
  return `${names.slice(0, -1).join(', ')}, ${word} ${names[names.length - 1]}`
}

/** `items` joined like `joinNames`, for a sentence of nodes: "A and B", "A, B, and C". */
function joinNodes(items: readonly ReactNode[], word: 'and'): ReactNode {
  return items.map((item, i) => (
    <Fragment key={i}>
      {i === 0 ? '' : items.length === 2 ? ` ${word} ` : i === items.length - 1 ? `, ${word} ` : ', '}
      {item}
    </Fragment>
  ))
}

/** A filter outside the box that is on: its name, in bold, after an optional plain lead ("your search for "). */
export type AlsoApplied = { name: string; lead?: string }

const boldStyle = { fontWeight: fontWeight.semibold } as const

/**
 * The bracket's control (#1221). As the bracket's `lead` it reads ANY OF / ALL OF, and between two groups inside it
 * OR / AND: the same control, so each flips them all together. It governs the bracketed groups only, which `groups`
 * names; `also` names the filters outside the box that are on, which always apply, and is empty when none are.
 */
export function GroupOperator({ match, onToggle, lead, groups, also = [] }: {
  match: 'all' | 'any'; onToggle: () => void; lead?: boolean; groups: readonly string[]; also?: readonly AlsoApplied[]
}) {
  const any = match === 'any'
  const named = joinNames(groups, 'and')
  const scope = any ? 'any of' : 'each of'
  const other = any ? 'Click to require a match from each filter instead.' : 'Click to show bills matching any of these filters instead.'
  const alsoLine = also.length > 0 ? `Also applied: ${joinNames(also.map(a => `${a.lead ?? ''}${a.name}`), 'and')}` : null
  // Each name is bold on its own; the commas and "and" between them stay plain.
  const groupNames = joinNodes(groups.map(g => <strong style={{ ...boldStyle, color: color.textPrimary }}>{g}</strong>), 'and')
  const alsoNames = joinNodes(also.map(a => <>{a.lead}<strong style={boldStyle}>{a.name}</strong></>), 'and')
  const tooltipText = (
    <div>
      <div>
        Bills need to match at least one selected value from {scope} the {groupNames} filters. {other}
      </div>
      {alsoLine && <div style={{ marginTop: 4, color: color.textMuted }}>Also applied: {alsoNames}</div>}
    </div>
  )
  const ariaLabel = `Matching ${any ? 'any' : 'all'}: bills need to match at least one selected value from ${scope} the ${named} filters. `
    + `Activate to ${any ? 'require a match from each filter' : 'show bills matching any of these filters'} instead.`
    + (alsoLine ? ` ${alsoLine}.` : '')
  return (
    <HoverTooltip maxWidth={300} text={tooltipText}>
      <button
        type="button"
        onClick={onToggle}
        aria-label={ariaLabel}
        aria-pressed={any}
        // The bracket's lead is the one control a keyboard or a screen reader meets: a joiner flips the same setting, so it
        // is left out of the tab order and the accessibility tree, and a mouse click on it still toggles.
        {...(lead ? {} : { tabIndex: -1, 'aria-hidden': true as const })}
        style={{
          fontSize: fontSize.xs, fontWeight: fontWeight.semibold, letterSpacing: '0.05em',
          padding: '1px 6px', margin: '0 2px', cursor: 'pointer',
          borderRadius: radius.sm, border: `1px dotted ${color.linkBlue}`,
          background: color.white, color: color.linkBlue,
        }}
      >
        {lead ? (any ? 'ANY OF' : 'ALL OF') : (any ? 'OR' : 'AND')}
      </button>
    </HoverTooltip>
  )
}
