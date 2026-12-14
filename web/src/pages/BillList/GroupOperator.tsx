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
const ALWAYS_APPLY = 'session year, search, My bills, New matches, Not yet voted, and Drafts'

/** `names` joined for a sentence: "A or B", "A, B, or C" (serial comma). */
export function joinNames(names: readonly string[], word: 'or' | 'and'): string {
  if (names.length <= 2) return names.join(` ${word} `)
  return `${names.slice(0, -1).join(', ')}, ${word} ${names[names.length - 1]}`
}

/**
 * The bracket's control (#1221). As the bracket's `lead` it reads ANY OF / ALL OF, and between two groups inside it
 * OR / AND: the same control, so each flips them all together. It governs the bracketed groups only, which `groups`
 * names (each group's own values always join with OR, so the hover says so under ALL OF).
 */
export function GroupOperator({ match, onToggle, lead, groups, multiPick = true }: {
  match: 'all' | 'any'; onToggle: () => void; lead?: boolean; groups: readonly string[]
  /** Some group in the box has two or more picks, so ALL OF says one within each is enough. */
  multiPick?: boolean
}) {
  const any = match === 'any'
  const joined = joinNames(groups, any ? 'or' : 'and')
  const other = any ? (groups.length === 2 ? 'Click to require both.' : 'Click to require all of them.') : 'Click to need just one.'
  const tooltipText = (
    <div>
      <div>
        Bills need to match <strong style={{ fontWeight: fontWeight.semibold, color: color.textPrimary }}>{joined}</strong>.
        {any || !multiPick ? '' : ' Within each, one of its picks is enough.'} {other}
      </div>
      <div style={{ marginTop: 4, color: color.textMuted }}>Filters outside the box always apply.</div>
    </div>
  )
  const ariaLabel = any
    ? `Matching any: bills need to match ${joined}. Activate to require ${groups.length === 2 ? 'both' : 'all of them'}. Other filters always apply: ${ALWAYS_APPLY}.`
    : `Matching all: bills need to match ${joined}${multiPick ? ', and one pick within each is enough' : ''}. Activate to need just one. Other filters always apply: ${ALWAYS_APPLY}.`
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
