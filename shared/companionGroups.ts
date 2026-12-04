/**
 * Companion groups: bills linked by `identical` relationships in either
 * direction (see **Companion group** in CONTEXT.md). The shapes the instance
 * API stores and serves for them, shared with the web app.
 */

/** A bill in a group, as an event or a comment names it. */
export type GroupBill = { billId: string; billNumber: string }

/**
 * A bill in the group a bill page shows: what a badge's link needs, with the
 * state and session slug that make the bill's canonical URL, and the bill's own
 * status as stored (the page decodes it), so the header can label each member.
 */
export type GroupBillLink = GroupBill & { state: string; sessionSlug: string; status: string }

/** One version of a bill's text, as the bill page's text list has it. */
export type GroupTextVersion = {
  docId: string
  type: string
  date: string
  mime: string
  stateLink: string | null
  altStateLink: string | null
}

/**
 * A bill in the group a bill page shows, with its text versions newest first:
 * what the page's Bill texts needs to list every member's versions under the
 * member's badge (#712).
 */
export type GroupBillTexts = GroupBillLink & { texts: GroupTextVersion[] }

/**
 * One action on the bill page's Actions panel when the page's bill is in a
 * group: a history entry of any bill in the group, tagged with its bill. The
 * list is newest first, the page's own bill first on a shared date, each bill's
 * stored order kept. `date` is null for an entry with no usable date.
 */
export type GroupAction = {
  billId: string
  billNumber: string
  date: string | null
  action: string
  chamber?: string
  importance?: number
  videoUrl?: string
}

/**
 * What the page needs of one group bill to tell whether its stored actions lag
 * its last action (a summary-level bill): its stored last action and date.
 */
export type GroupActionSource = {
  billId: string
  billNumber: string
  lastAction: string | null
  lastActionDate: string | null
}

/** The `team_events.type` of a group forming around a bill, or splitting from it. */
export type GroupingEventType = 'grouped' | 'split'

/**
 * A team field value one bill held that grouping replaced with another bill's
 * (see **Team field** in CONTEXT.md). A group reads each team field from the
 * member where it was set most recently, so when bills with different values
 * group, the older ones give way. Values are as the page shows them ("High",
 * "Energy, Labor"), and `label` names the field ("position", "priority", or a
 * custom field's name).
 */
export type ReplacedTeamValue = {
  field: 'position' | 'priority' | 'customField'
  /** The custom field's id, for a custom field. */
  fieldId?: string
  label: string
  billId: string
  billNumber: string
  value: string
  replacedBy: { billId: string; billNumber: string; value: string }
}

/** `team_events.metadata` for a grouping event, one row per bill. */
export type GroupingEventMetadata = {
  /** The bills this bill joined (grouped) or left (split), by bill number. */
  with: GroupBill[]
  /** Every bill in the bill's group once the event took effect, sorted. Just the bill itself after a split leaves it alone. */
  groupBillIds: string[]
  replaced: ReplacedTeamValue[]
  /**
   * The splits an admin's grouping by hand undid, each a pair of bills by bill number, when it did. Grouping a
   * bill again with one it was split from undoes that split and every other split between the two groups. Absent
   * from an event that undid none, and from one written before this was recorded.
   */
  undoneSplits?: Array<[GroupBill, GroupBill]>
}

/**
 * A grouping event as the bill page reads it. `actorName` is null when
 * FloorVote grouped or split the bills automatically, from the provider's data.
 */
export type GroupingEvent = {
  id: string
  type: GroupingEventType
  createdAt: string
  actorName: string | null
  with: GroupBill[]
  /**
   * The subset of `with` that had a comment posted on it before the event, which is what makes the line worth
   * showing when FloorVote grouped or split the bills itself: those comments now appear in this thread (grouped)
   * or no longer do (split). Computed when the bill is read, from the comments table, so a split still names the
   * bills whose comments it took away.
   */
  commentBills: GroupBill[]
  /** The team field values the grouping replaced. Always empty for a split. */
  replaced: ReplacedTeamValue[]
  /** The splits the grouping undid (see `GroupingEventMetadata`). Absent when it undid none. */
  undoneSplits?: Array<[GroupBill, GroupBill]>
}

/** One of a member's private notes in a group, as the bill page and note route serve them. */
export type GroupNote = { billId: string; billNumber: string; content: string; updatedAt: string }

/** A row tagged with the bill of a companion group it belongs to, for a list that reads across the group (#1154). */
export type BillTagged<T> = T & { billId: string; billNumber: string }

/**
 * The companions' amendments, hearings, documents, and roll-call votes on a grouped
 * bill page, each row tagged with its bill (#1157). The page bill's own rows stay in
 * the response's own fields; `pageBill` says which bill those belong to. Absent in no group.
 */
export type GroupSupplements<Amendment, Hearing, Document, Vote> = {
  pageBill: GroupBill
  amendments: BillTagged<Amendment>[]
  calendar: BillTagged<Hearing>[]
  supplements: BillTagged<Document>[]
  votes: BillTagged<Vote>[]
}
