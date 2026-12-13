import type { SyncSession } from '../sdk'

const UNITS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9,
  tenth: 10, eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15,
  sixteenth: 16, seventeenth: 17, eighteenth: 18, nineteenth: 19,
}
const TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
}
const TENTHS: Record<string, number> = {
  twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90,
}
const ROMAN: Record<string, number> = { I: 1, V: 5, X: 10 }

// Texas calls its specials "Called Sessions".
const KIND = '(?:special|extraordinary|called)'
const WORD = '[a-z]+(?:-[a-z]+)?'

/** "Ninth" is 9, "Twenty-First" is 21; anything else is null. */
function ordinalWord(word: string): number | null {
  const w = word.toLowerCase()
  if (w in UNITS) return UNITS[w]
  if (w in TENTHS) return TENTHS[w]
  const [tens, unit] = w.split('-')
  if (unit && tens in TENS && unit in UNITS && UNITS[unit] < 10) return TENS[tens] + UNITS[unit]
  return null
}

/** I through XX; anything else is null. */
function roman(numeral: string): number | null {
  let total = 0
  const chars = numeral.toUpperCase()
  for (let i = 0; i < chars.length; i++) {
    const v = ROMAN[chars[i]]
    if (!v) return null
    const next = ROMAN[chars[i + 1]] ?? 0
    total += v < next ? -v : v
  }
  return total > 0 && total <= 20 ? total : null
}

/**
 * The special session's number as its name gives it, or null when the name
 * has none. Only the ordinal right before "Special", "Extraordinary", or
 * "Called", or a numeral right after "Special Session" (one or two digits, or
 * I through XX), counts, so a legislature's own number ("Fifty-seventh
 * Legislature - Second Special Session") or a year ("Special Session 2021") is
 * not read as the special's.
 */
export function specialOrdinal(name: string): number | null {
  const digits = new RegExp(`\\b(\\d+)(?:st|nd|rd|th)\\s+${KIND}\\b`, 'i').exec(name)
  if (digits) return Number(digits[1])
  const word = new RegExp(`\\b(${WORD})\\s+${KIND}\\b`, 'i').exec(name)
  const fromWord = word ? ordinalWord(word[1]) : null
  if (fromWord !== null) return fromWord
  const after = new RegExp(`\\b${KIND}\\s+session\\s+(\\d{1,2}|[ivx]+)\\b`, 'i').exec(name)
  if (after) return /^\d+$/.test(after[1]) ? Number(after[1]) : roman(after[1])
  return null
}

/**
 * Give each session LegiScan lists its sequence: 0 for a regular session; for a
 * special, the ordinal in its name, or, when the name has none, its order by
 * session_id among the state's specials for its year. The name comes first
 * because LegiScan created some backfilled years' specials out of order.
 */
export function withSequence<S extends SyncSession>(listed: S[]): S[] {
  const specialsByYear = new Map<number, number[]>()
  for (const s of listed) {
    if (!s.special) continue
    const ids = specialsByYear.get(s.year_start) ?? []
    ids.push(s.session_id)
    specialsByYear.set(s.year_start, ids)
  }
  for (const ids of specialsByYear.values()) ids.sort((a, b) => a - b)
  return listed.map(s => {
    if (!s.special) return { ...s, sequence: 0 }
    const named = specialOrdinal(s.session_name)
    return { ...s, sequence: named ?? specialsByYear.get(s.year_start)!.indexOf(s.session_id) + 1 }
  })
}
