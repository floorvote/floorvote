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
const ALWAYS_NARROW = 'Session year, search, My bills, New matches, Not yet voted, and Drafts always narrow.'

/**
 * The bracket's control (#1221). As the bracket's `lead` it reads ANY OF / ALL OF, and between two groups inside it
 * OR / AND: the same control, so each flips them all together. It governs the bracketed groups only.
 */
export function GroupOperator({ match, onToggle, lead }: { match: 'all' | 'any'; onToggle: () => void; lead?: boolean }) {
  const any = match === 'any'
  const tooltipText = any
    ? `Bills must match any of the bracketed groups. Click to require all of them instead. This applies to the bracketed groups only. ${ALWAYS_NARROW}`
    : `Bills must match all of the bracketed groups. Click to match any of them instead. This applies to the bracketed groups only. ${ALWAYS_NARROW}`
  const ariaLabel = any
    ? 'Currently matching any of the bracketed filter groups (OR). Activate to switch to matching all of them (AND) instead. This applies to the bracketed groups only, not to session year, search, my bills, new matches, not yet voted, or drafts, which always narrow the results.'
    : 'Currently matching all of the bracketed filter groups (AND). Activate to switch to matching any of them (OR) instead. This applies to the bracketed groups only, not to session year, search, my bills, new matches, not yet voted, or drafts, which always narrow the results.'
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
