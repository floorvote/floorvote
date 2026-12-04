import { useId } from 'react'
import { BillBadge } from './BillBadge'
import { HoverTooltip } from './HoverTooltip'
import { billUrl } from '../lib/sessionSlug'
import type { GroupBillLink } from '../../../shared/companionGroups'

/**
 * The marker for something that came from another bill in the page's companion
 * group: a mini bill badge (with its state on a multi-state instance) that links
 * to that bill and says, at once on hover or focus, what was done on it. Show it
 * only for a companion's rows, never for the page's own bill.
 *
 * `sentence` reads "<What> on <billNumber>, a companion bill in this group."
 * A bill no longer in the group (split off since the page loaded) has no state
 * or session in `groupBills`, so it links by id.
 */
export function CompanionBadge({ billId, billNumber, sentence, groupBills, link, inline }: {
  billId: string
  billNumber: string
  sentence: string
  groupBills?: GroupBillLink[]
  /** The bill's state and session, for one not in `groupBills` (a suggested companion). */
  link?: Pick<GroupBillLink, 'state' | 'sessionSlug'>
  /**
   * The badge sits inside a sentence: the bubble opens on hover and focus, but no copy of it is added for a
   * screen reader, so the sentence reads straight through with its bill numbers.
   */
  inline?: boolean
}) {
  const describeId = useId()
  const posted = link ?? groupBills?.find(g => g.billId === billId)
  return (
    <HoverTooltip text={sentence} placement="top" describe={inline ? undefined : { id: describeId, interactive: true }}>
      <BillBadge
        mini
        billNumber={billNumber}
        state={posted?.state}
        to={billUrl({ id: billId, state: posted?.state, sessionSlug: posted?.sessionSlug, billNumber })}
        describedBy={inline ? undefined : describeId}
      />
    </HoverTooltip>
  )
}
