import type { CentralMeasure, Provider } from '../providers'
import { relationshipKind, statusChangeLabel } from './vocabulary'

export type ChangeRecord = {
  changeType:
    | 'status_change'
    | 'title_changed'
    | 'description_changed'
    | 'action_added'
    | 'text_added'
    | 'amendment_added'
    | 'supplement_added'
    | 'sponsor_added'
    | 'sponsor_removed'
    | 'vote_added'
  oldValue: string | null
  newValue: string | null
  detail: string | null
  /** Chamber of the history entry an `action_added` record reports, as the provider gives it; left off when it names none. */
  chamber?: string
}

export type BillSnapshot = {
  status: number | null
  title: string
  description: string | null
  /**
   * Each stored history entry's date and action, as `historyEntryKey` writes
   * them. An action is added when the incoming history's newest entry isn't
   * one of these: a provider that fills in older lines (a longer history whose
   * newest line was already stored) adds none, and one whose history got
   * shorter but gained a new newest line still adds it.
   */
  historyEntries: Set<string>
  textDocIds: Set<number>
  supplementIds: Set<number>
  amendmentIds: Set<number>
  voteIds: Set<number>
  /** `p${peopleId}` when peopleId is truthy, `n${name}` otherwise */
  sponsorKeys: Set<string>
  /** key → "Role Name (Party)" — used as oldValue when a sponsor is removed */
  sponsorDetailByKey: Map<string, string>
}

/** A history entry as `BillSnapshot.historyEntries` holds it: its date and action. */
export function historyEntryKey(date: string, action: string): string {
  return `${date}\t${action}`
}

function sponsorKey(peopleId: number | null | undefined, name: string): string {
  return peopleId ? `p${peopleId}` : `n${name}`
}

function sponsorDetail(sponsor: { role?: string; name: string; party: string }): string {
  const role = sponsor.role ? `${sponsor.role} ` : ''
  return `${role}${sponsor.name} (${sponsor.party})`
}

export function detectChanges(
  snapshot: BillSnapshot,
  bill: CentralMeasure,
  provider: Provider,
): ChangeRecord[] {
  const changes: ChangeRecord[] = []
  const statusLabel = (status: number) => statusChangeLabel(provider, status)

  // 1. Status change (skip when snapshot.status is null — bill is new/unknown)
  if (snapshot.status !== null && bill.status !== snapshot.status) {
    changes.push({
      changeType: 'status_change',
      oldValue: statusLabel(snapshot.status),
      newValue: statusLabel(bill.status),
      detail: null,
    })
  }

  // 2. Title changed
  if (bill.title !== snapshot.title) {
    changes.push({
      changeType: 'title_changed',
      oldValue: snapshot.title,
      newValue: bill.title,
      detail: null,
    })
  }

  // 3. Description changed (normalize empty string to null)
  const incomingDesc = bill.description || null
  const snapshotDesc = snapshot.description || null
  if (incomingDesc !== snapshotDesc) {
    changes.push({
      changeType: 'description_changed',
      oldValue: snapshotDesc,
      newValue: incomingDesc,
      detail: null,
    })
  }

  // 4. Action added — the newest incoming entry, when it isn't one already stored.
  // Only the newest is reported: several new steps arriving between hourly cron
  // ticks is rare, and showing the latest is more useful than flooding the change log.
  const latestNew = bill.history.at(-1)
  if (latestNew && !snapshot.historyEntries.has(historyEntryKey(latestNew.date, latestNew.action))) {
    changes.push({
      changeType: 'action_added',
      oldValue: null,
      newValue: latestNew.action,
      detail: latestNew.date,
      ...(latestNew.chamber ? { chamber: latestNew.chamber } : {}),
    })
  }

  // 5. Text added (new doc_ids only)
  for (const text of bill.texts) {
    if (!snapshot.textDocIds.has(text.doc_id)) {
      changes.push({
        changeType: 'text_added',
        oldValue: null,
        newValue: String(text.doc_id),
        detail: text.type,
      })
    }
  }

  // 6. Amendment added
  for (const amendment of bill.amendments) {
    if (!snapshot.amendmentIds.has(amendment.amendment_id)) {
      changes.push({
        changeType: 'amendment_added',
        oldValue: null,
        newValue: String(amendment.amendment_id),
        detail: amendment.title || null,
      })
    }
  }

  // 7. Supplement added
  for (const supplement of bill.supplements) {
    if (!snapshot.supplementIds.has(supplement.supplement_id)) {
      changes.push({
        changeType: 'supplement_added',
        oldValue: null,
        newValue: String(supplement.supplement_id),
        detail: supplement.type || null,
      })
    }
  }

  // 8. Sponsor added / 9. Sponsor removed
  const incomingSponsorKeys = new Set<string>()
  for (const sponsor of bill.sponsors) {
    const key = sponsorKey(sponsor.people_id, sponsor.name)
    incomingSponsorKeys.add(key)
    if (!snapshot.sponsorKeys.has(key)) {
      changes.push({
        changeType: 'sponsor_added',
        oldValue: null,
        newValue: sponsorDetail(sponsor),
        detail: null,
      })
    }
  }
  for (const key of snapshot.sponsorKeys) {
    if (!incomingSponsorKeys.has(key)) {
      const detail = snapshot.sponsorDetailByKey.get(key) ?? key
      changes.push({
        changeType: 'sponsor_removed',
        oldValue: detail,
        newValue: null,
        detail: null,
      })
    }
  }

  // 10. Vote added
  for (const vote of bill.votes) {
    if (!snapshot.voteIds.has(vote.roll_call_id)) {
      changes.push({
        changeType: 'vote_added',
        oldValue: null,
        newValue: String(vote.roll_call_id),
        detail: vote.desc || null,
      })
    }
  }

  return changes
}

/**
 * A bill gaining or losing an identical companion. Recorded in the change log
 * only: instances are not told (the feed has no card for it yet), so these stay
 * out of `detectChanges` and the changes sent to tenants.
 */
export type CompanionChange = {
  changeType: 'companion_added' | 'companion_removed'
  oldValue: string | null
  newValue: string | null
  /** The relationship's label as the provider published it, such as "Same As". */
  detail: string
}

/** A relationship as central stores it (`bill_sasts`). */
export type StoredRelationship = { sastBillId: number; sastBillNumber: string; type: string }

/**
 * The identical companions a bill gained or lost: those the provider's
 * vocabulary calls `identical`, by the other bill's id. A relationship that
 * only changes its label between two identical ones isn't a change, and one
 * that moves between `identical` and another kind is. The stored relationships
 * are read with today's vocabulary, so changing a mapping records nothing.
 */
export function detectCompanionChanges(
  stored: StoredRelationship[],
  bill: CentralMeasure,
  provider: Provider,
): CompanionChange[] {
  const identical = <T extends { type: string }>(rows: T[], id: (r: T) => number) =>
    new Map(rows.filter(r => relationshipKind(provider, bill.state, r.type) === 'identical').map(r => [id(r), r]))
  const before = identical(stored, r => r.sastBillId)
  const after = identical(bill.sasts ?? [], r => r.sast_bill_id)

  const changes: CompanionChange[] = []
  for (const [id, r] of after) {
    if (!before.has(id)) changes.push({ changeType: 'companion_added', oldValue: null, newValue: r.sast_bill_number, detail: r.type })
  }
  for (const [id, r] of before) {
    if (!after.has(id)) changes.push({ changeType: 'companion_removed', oldValue: r.sastBillNumber, newValue: null, detail: r.type })
  }
  return changes
}
