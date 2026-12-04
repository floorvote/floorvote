import { useId } from 'react'
import { BillBadge } from './BillBadge'
import { HoverTooltip } from './HoverTooltip'
import { billUrl } from '../lib/sessionSlug'
import type { GroupBillLink } from '../../../shared/companionGroups'

/** What a companion badge's row, line, or comment is, for the sentence its hover opens. */
export type CompanionKind = 'action' | 'roll call' | 'hearing' | 'deadline' | 'document' | 'amendment' | 'comment' | 'change' | 'summary' | 'member' | 'suggestion'

/** The one place the badge sentences are worded: "<What> on <billNumber>, a companion bill in this group." */
export function companionSentence(kind: CompanionKind, billNumber: string): string {
  switch (kind) {
    case 'action': return `This action was taken on ${billNumber}, a companion bill in this group.`
    case 'roll call': return `This roll call was on ${billNumber}, a companion bill in this group.`
    case 'hearing': return `This hearing is for ${billNumber}, a companion bill in this group.`
    case 'deadline': return `This deadline is for ${billNumber}, a companion bill in this group.`
    case 'document': return `This document is from ${billNumber}, a companion bill in this group.`
    case 'amendment': return `This amendment is to ${billNumber}, a companion bill in this group.`
    case 'comment': return `This comment was posted on ${billNumber}, a companion bill in this group.`
    case 'change': return `This change was made on ${billNumber}, a companion bill in this group.`
    case 'summary': return `This summary is from ${billNumber}'s text, a companion bill in this group.`
    case 'member': return `${billNumber} is a companion bill in this group.`
    case 'suggestion': return `${billNumber} may be an identical companion of this bill, not yet in its group.`
  }
}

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
