import { color } from '../styles/tokens'

/** The rule between two adjacent items of a bill's comment thread, with the same space above and below. */
export function ThreadRule() {
  return <div role="separator" style={{ height: 1, background: color.surfaceMuted, margin: '14px 0' }} />
}
