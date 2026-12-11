import { color, radius, fontSize } from './tokens'

// Geometry of the mini chip/badge (sidebar bill rows, tooltips, and the email
// bill chip), shared so the size stays in lockstep across web and email. Colors
// and font-weight stay with each variant; this is only the dimensions.
export const CHIP_MINI_DIMS = { padding: '2px 6px', radius: radius.sm, fontSize: fontSize.xs } as const

// The relevance meter drawn inside the gray relevance chip (web bill list, split
// pane, bill page, and the digest email's new-bill cards): a white track with
// rounded ends and a Honey fill at score x 10% with a flat right edge. The web
// build resolves the colors to CSS variables, email uses the light literals. The
// track takes the stronger border because it sits on a gray chip.
export const RELEVANCE_METER = {
  width: 32,
  height: 8,
  radius: radius.sm,
  fill: color.accentAmber,
  track: color.white,
  border: color.borderStrong,
} as const

export const PRIORITY_COLORS: Record<string, { fill: string; text: string; dot: string; label: string }> = {
  high:   { fill: color.priorityHigh,   text: color.textOnFill, dot: color.priorityHigh,   label: 'High priority' },
  medium: { fill: color.priorityMedium, text: color.textOnFill, dot: color.priorityMedium, label: 'Medium priority' },
  low:    { fill: color.priorityLow,    text: color.textOnFill, dot: color.priorityLow,    label: 'Low priority' },
}

export const POSITION_COLORS: Record<string, { bg: string; color: string; border: string }> = {
  Support:       { bg: color.bgSuccessChip,   color: color.textSuccessDark,  border: color.borderGreenStrong },
  Oppose:        { bg: color.bgRedPriority,   color: color.textDanger,       border: color.bgRedDisabled },
  Neutral:       { bg: color.countChipBg,     color: color.textSlate500,     border: color.borderDefault },
  // Amend deepened (borderAmber fill + textAmberWarning) so it reads as its own
  // amber, apart from the old pale-amber relevance chip it was first tuned against
  // (#fef3c7 / textAmberDark, ΔE ~25 apart, no new hue). Relevance is gray now.
  // Its border was the same token as its fill, so Amend was the only position
  // chip drawn with no outline at all — visible wherever c.border is actually
  // painted, i.e. the CompactPositionSelect dropdown. accentAmber restores the
  // outline at the weight its siblings carry: Support, Oppose, and Monitor are
  // each a -100 fill against a -300 border, and since this fill is already
  // amber-200, ~amber-400 is the token two steps up. accentAmber is the only
  // existing amber in that range; the darker text ambers sit 5-6 steps past the
  // fill and would make Amend the heaviest chip in the row.
  Amend:         { bg: color.borderAmber,     color: color.textAmberWarning, border: color.accentAmber },
  Monitor:       { bg: color.bgVioletChip,    color: color.brandViolet,  border: color.borderVioletSoft },
  'No Position': { bg: color.countChipBg,     color: color.textSlate500,     border: color.borderDefault },
}

// Feed-row position icon tints (also mirrored into the digest emails). One step
// brighter than each POSITION_COLORS[*].color — those are tuned dark for AA text
// on their chip fills, which reads as near-black at icon size on the white feed
// row. These are icon-glyph colors, not text-on-fill, so they don't carry the
// same contrast requirement. buildBillCardModel (feed) and emailIcons (digest
// PNGs) both read this, so the two can't drift.
export const POSITION_FEED_ICON: Record<string, string> = {
  Support:       color.textSuccess,      // #16a34a
  Oppose:        color.textErrorRed,     // #dc2626
  Monitor:       color.brandViolet,      // #7c3aed
  Amend:         color.textAmberHearing, // #b45309
  Neutral:       color.textSlate500,     // #475569
  'No Position': color.textSlate500,
}
