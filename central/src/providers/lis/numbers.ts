/**
 * Bill numbers as the LIS files key them, shared by the mapping (map.ts) and
 * the API client (client.ts), which keeps the client free of the mapping.
 */

/** "HB0001 " or "hb1" → "HB1". */
export function lisBillNumber(s: string): string {
  const t = s.trim().toUpperCase()
  const m = /^([A-Z]+)0*(\d+)$/.exec(t)
  return m ? `${m[1]}${m[2]}` : t
}

/**
 * A bill number from the text API as the CSVs key it (`lisBillNumber`). The
 * API writes joint resolutions as HJ and SJ, as the files do, and LegiScan
 * writes them HJR and SJR, so both spellings land on the same bill.
 */
export function lisTextBillNumber(s: string): string {
  return lisBillNumber(s.replace(/\s+/g, '')).replace(/^([HS]J)R(?=\d)/, '$1')
}
