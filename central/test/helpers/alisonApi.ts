import sampleJson from '../fixtures/alison/2026RS-sample.json'

/**
 * Thirteen instruments of Alabama's 2026 regular session, with their whole
 * histories and fiscal notes, as https://alaleg.gov/api gave them in December
 * 2026, and its sessions since 2025. A confirmation's attachment name is
 * replaced.
 */
export type Row = Record<string, unknown>
export type List = 'instruments' | 'histories' | 'fiscal-notes'
export const sample = sampleJson as unknown as Record<List | 'sessions', Row[]>

/** A copy of the sample's three lists, to change. */
export const lists = (): Record<List, Row[]> => structuredClone({
  instruments: sample.instruments, histories: sample.histories, 'fiscal-notes': sample['fiscal-notes'],
})

/** One instrument's row in a set of lists. */
export const instrument = (from: Record<List, Row[]>, number: string): Row => from.instruments.find(r => r.instrumentNbr === number)!
