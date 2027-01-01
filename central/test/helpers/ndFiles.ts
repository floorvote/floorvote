import assemblies from '../fixtures/ndleg/assemblies.json'
import bills from '../fixtures/ndleg/bills.json'
import members from '../fixtures/ndleg/members.json'
import rollCall from '../fixtures/ndleg/roll_call.json'
import type { NdAssemblyRow, NdBillRow, NdMemberRow, NdRollCallRow } from '../../src/providers/ndleg/client'

/**
 * Six measures of the 69th Legislative Assembly's regular session and one of
 * its January 2026 special session, from North Dakota's API as it was in
 * December 2026, with their roll calls and every member who sponsored or voted
 * on one. Two of the roll calls name no bill.
 */
export interface NdFeed {
  assemblies: Record<string, NdAssemblyRow>
  bills: { assembly: number; bills: Record<string, NdBillRow> }
  roll_call: { assembly: number; roll_call: NdRollCallRow[] }
  members: { assembly: number; members: NdMemberRow[] }
}

/** The files, as a copy to change. */
export const ndFeed = (): NdFeed => structuredClone({ assemblies, bills, roll_call: rollCall, members }) as unknown as NdFeed
