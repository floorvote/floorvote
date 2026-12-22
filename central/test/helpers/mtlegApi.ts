import sampleJson from '../fixtures/mtleg/20251-sample.json'
import { toMtRecords, type MtRecord } from '../../src/providers/mtleg/map'

/**
 * Six bills and resolutions of Montana's 2025 regular session with all their
 * statuses and hearings, as https://api-public.legmt.gov gave them in December
 * 2026, and HB 135's votes and files. To keep it short, a bill has at most two
 * cosponsors, a vote a few members of each kind, a committee one member, and
 * the legislators are those the rest names. Email addresses are replaced.
 */
export type Row = Record<string, any>
export type Sample = Record<'sessions' | 'bills' | 'cosponsors' | 'legislators' | 'committees' | 'hearings' | 'votes' | 'committeeVotes' | 'versions', Row[]>
export const sample = sampleJson as unknown as Sample

/** A copy of the sample, to change. */
export const lists = (): Sample => structuredClone(sample)

export const billRow = (from: Sample, number: string): Row => from.bills.find(b => `${b.billType.code}${b.billNumber}` === number)!

export const records = (l = lists(), hearings: Row[] = []): MtRecord[] =>
  toMtRecords({ session: { id: 2, ordinals: '20251', legislature: '69' }, bills: l.bills, cosponsors: l.cosponsors, legislators: l.legislators, committees: l.committees, hearings })
