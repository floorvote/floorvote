// The real record of one bill the dated Lake Michigan seed names as a companion, from a narrower export (#1138).
//
// Exported 2026-12-03, read-only, from the demo's central (tenant `demo-lakemi`): every action
// `bill_history` holds for the bill dated 2026-03-02 through 2026-03-06. It is not the whole history
// (lakeMichigan2026Record.ts is, for the tracked bills), so it can show that the bill existed on the
// date and what it did in the week before, and nothing about how it began or what became of it.
// Each action's chamber was read again on 2026-12-04 from the dated demo's central, which holds it.
// Generated, never edited by hand.

import type { RecordAction } from './lakeMichigan2026Record'

export const RECORD_WINDOW_BILLS: ReadonlyArray<{ billId: number; state: string; billNumber: string; title: string }> = [
  {"billId": 2007625, "state": "WI", "billNumber": "SB128", "title": "Programs and requirements to address PFAS."},
]

export const RECORD_WINDOW_ACTIONS: ReadonlyArray<RecordAction> = [
  {"state": "WI", "billNumber": "SB128", "date": "2026-03-06", "seq": 0, "chamber": "S", "action": "Report passage as amended recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 5, Noes 0"},
  {"state": "WI", "billNumber": "SB128", "date": "2026-03-06", "seq": 1, "chamber": "S", "action": "Report adoption of Senate Substitute Amendment 2 recommended by Committee on Natural Resources, Veteran and Military Affairs, Ayes 5, Noes 0"},
  {"state": "WI", "billNumber": "SB128", "date": "2026-03-06", "seq": 2, "chamber": "S", "action": "Available for scheduling"},
  {"state": "WI", "billNumber": "SB128", "date": "2026-03-05", "seq": 3, "chamber": "S", "action": "Executive action taken"},
]
