import { describe, it, expect } from 'vitest'
import { sessionChipLabel, sessionMenuGroups, sessionPatchOf, sessionPicksOf } from './sessionMenu'

// The Session menu's rows and the one list of picks behind them (#1332): Current and Past, the years sessions met in,
// then each jurisdiction's named sessions. The menu, the phone sheet, and the filter bar all read them here.

const COUNTS = {
  sessionStatus: { current: 7, past: 5 },
  year: { '2026': 6, '2025': 4 },
  sessionName: {
    'CA:2023-2024 Regular Session': 2,
    'CA:2025-2026 Regular Session': 4,
    'NY:2025 Special Session #1': 3,
    'NY:2026 Regular Session': 3,
  },
  sessionInfo: {
    'CA:2023-2024 Regular Session': { state: 'CA', name: '2023-2024 Regular Session', current: false },
    'CA:2025-2026 Regular Session': { state: 'CA', name: '2025-2026 Regular Session', current: true },
    'NY:2025 Special Session #1': { state: 'NY', name: '2025 Special Session #1', current: false },
    'NY:2026 Regular Session': { state: 'NY', name: '2026 Regular Session', current: true },
  },
}

const labels = (groups: ReturnType<typeof sessionMenuGroups>) => groups.map(g => ({ heading: g.heading, rows: g.options.map(o => o.label) }))

describe('sessionMenuGroups', () => {
  it('lists Current and Past, then the Met in years, then each jurisdiction under its heading, newest first', () => {
    const groups = sessionMenuGroups({ counts: COUNTS, picked: [], flat: false })
    expect(labels(groups)).toEqual([
      { heading: null, rows: ['Current sessions', 'Past sessions'] },
      { heading: 'Met in', rows: ['2026', '2025'] },
      { heading: 'CA', rows: ['2025-2026 Regular Session', '2023-2024 Regular Session'] },
      { heading: 'NY', rows: ['2026 Regular Session', '2025 Special Session #1'] },
    ])
  })

  it('marks past named sessions and no others, and gives every row its count', () => {
    const groups = sessionMenuGroups({ counts: COUNTS, picked: [], flat: false })
    const rows = groups.flatMap(g => g.options)
    expect(rows.filter(r => r.past).map(r => r.label)).toEqual(['2023-2024 Regular Session', '2025 Special Session #1'])
    expect(rows.find(r => r.label === 'Past sessions')).toMatchObject({ value: 'status:past', count: 5 })
    expect(rows.find(r => r.label === '2025')).toMatchObject({ value: 'year:2025', count: 4 })
    expect(rows.find(r => r.label === '2025 Special Session #1')).toMatchObject({ value: 'name:NY:2025 Special Session #1', count: 3 })
  })

  it('goes flat for one jurisdiction: no headings and no years, the named sessions after Current and Past', () => {
    const one = { ...COUNTS, sessionName: { 'CA:2025-2026 Regular Session': 4, 'CA:2023-2024 Regular Session': 2 } }
    const groups = sessionMenuGroups({ counts: one, picked: [], flat: true })
    expect(groups.every(g => g.heading === null)).toBe(true)
    expect(groups.flatMap(g => g.options.map(o => o.label))).toEqual(['Current sessions', 'Past sessions', '2025-2026 Regular Session', '2023-2024 Regular Session'])
  })

  it('keeps a picked value the counts leave out, at zero, so it can be unpicked', () => {
    const groups = sessionMenuGroups({ counts: COUNTS, picked: ['year:2019', 'name:CA:2001 Regular Session'], flat: false })
    const rows = groups.flatMap(g => g.options)
    expect(rows.find(r => r.value === 'year:2019')).toMatchObject({ label: '2019', count: 0 })
    expect(rows.find(r => r.value === 'name:CA:2001 Regular Session')).toMatchObject({ label: '2001 Regular Session', count: 0 })
  })

  it('keeps a picked year in a flat list, as Met in a year, so an old year link can be seen and unchecked', () => {
    const one = { ...COUNTS, sessionName: { 'CA:2025-2026 Regular Session': 4 } }
    const rows = sessionMenuGroups({ counts: one, picked: ['year:2026'], flat: true }).flatMap(g => g.options)
    expect(rows.map(r => r.label)).toEqual(['Current sessions', 'Past sessions', 'Met in 2026', '2025-2026 Regular Session'])
    expect(rows.find(r => r.value === 'year:2026')).toMatchObject({ count: 6 })
  })

  it('shows Current and Past at zero when the counts hold none, and survives an API that sends no session counts', () => {
    const groups = sessionMenuGroups({ counts: { sessionStatus: undefined, year: {}, sessionName: {}, sessionInfo: undefined }, picked: [], flat: false })
    expect(groups.flatMap(g => g.options.map(o => [o.label, o.count]))).toEqual([['Current sessions', 0], ['Past sessions', 0]])
  })

  it('keeps a session name with a colon, a slash, and quotes whole, under its own state', () => {
    const odd = 'Special: "Budget" / 2026 (Extra)'
    const counts = { ...COUNTS, sessionName: { [`NY:${odd}`]: 1 }, sessionInfo: { [`NY:${odd}`]: { state: 'NY', name: odd, current: true } } }
    const row = sessionMenuGroups({ counts, picked: [], flat: false }).flatMap(g => g.options).find(r => r.label === odd)
    expect(row).toMatchObject({ value: `name:NY:${odd}` })
  })

  it('does not mark a named session whose currentness is unknown', () => {
    const counts = { ...COUNTS, sessionName: { 'CA:Mystery': 1 }, sessionInfo: { 'CA:Mystery': { state: 'CA', name: 'Mystery', current: null } } }
    expect(sessionMenuGroups({ counts, picked: [], flat: true }).flatMap(g => g.options).find(r => r.label === 'Mystery')!.past).toBeFalsy()
  })
})

describe('sessionMenuGroups: newest first by the session copy\'s years (#1332)', () => {
  // Names that say nothing of years, so only the years can order them.
  const info = (name: string, yearStart: number | null, yearEnd: number | null, current: boolean | null = true) => ({ state: 'CA', name, current, yearStart, yearEnd })
  const order = (sessionInfo: Record<string, ReturnType<typeof info>>) => {
    const counts = { sessionName: Object.fromEntries(Object.keys(sessionInfo).map(k => [k, 1])), sessionInfo }
    return sessionMenuGroups({ counts, picked: [], flat: true }).flatMap(g => g.options).slice(2).map(o => o.label)
  }

  it('orders by end year, then start year, then current before past, then name', () => {
    expect(order({
      'CA:Alpha': info('Alpha', 2020, 2021, false),
      'CA:Bravo': info('Bravo', 2025, 2026),
      'CA:Charlie': info('Charlie', 2026, 2026),
      'CA:Delta': info('Delta', 2026, 2026, false),
      'CA:Echo': info('Echo', 2026, 2026),
    })).toEqual(['Charlie', 'Echo', 'Delta', 'Bravo', 'Alpha'])
  })

  it('falls back on the year in the name for a session the copy has no years for', () => {
    expect(order({
      'CA:Old 2019 session': info('Old 2019 session', null, null),
      'CA:Mid 2021 session': info('Mid 2021 session', null, null),
      'CA:Unlisted': info('Unlisted', 2022, 2022),
    })).toEqual(['Unlisted', 'Mid 2021 session', 'Old 2019 session'])
  })

  it('reads an API that sends no years as it did, by the year in the name', () => {
    const sessionInfo = { 'CA:2023 Regular': { state: 'CA', name: '2023 Regular', current: false }, 'CA:2025 Regular': { state: 'CA', name: '2025 Regular', current: true } }
    const counts = { sessionName: { 'CA:2023 Regular': 1, 'CA:2025 Regular': 1 }, sessionInfo }
    expect(sessionMenuGroups({ counts, picked: [], flat: true }).flatMap(g => g.options).slice(2).map(o => o.label)).toEqual(['2025 Regular', '2023 Regular'])
  })
})

describe('the picks and the URL keys', () => {
  it('reads the three keys as one list of picks and writes them back', () => {
    const picks = sessionPicksOf({ sessionStatus: ['current'], year: ['2026'], sessionName: ['CA:2023-2024 Regular Session'] })
    expect(picks).toEqual(['status:current', 'year:2026', 'name:CA:2023-2024 Regular Session'])
    expect(sessionPatchOf(picks)).toEqual({ sessionStatus: ['current'], year: ['2026'], sessionName: ['CA:2023-2024 Regular Session'] })
  })

  it('writes an empty list as three empty keys', () => {
    expect(sessionPatchOf([])).toEqual({ sessionStatus: [], year: [], sessionName: [] })
  })

  it('keeps a session name that contains a colon whole when it round-trips', () => {
    const picks = sessionPicksOf({ sessionStatus: [], year: [], sessionName: ['NY:Special: Budget'] })
    expect(sessionPatchOf(picks).sessionName).toEqual(['NY:Special: Budget'])
  })
})

describe('sessionChipLabel', () => {
  it('reads Current, Past, Met in a year, or the session name', () => {
    expect(sessionChipLabel('status:current', false)).toBe('Current')
    expect(sessionChipLabel('status:past', false)).toBe('Past')
    expect(sessionChipLabel('year:2026', false)).toBe('Met in 2026')
    expect(sessionChipLabel('name:CA:2025-2026 Regular Session', false)).toBe('2025-2026 Regular Session')
  })

  it('names the state before a session name only where the instance spans several', () => {
    expect(sessionChipLabel('name:CA:2025-2026 Regular Session', true)).toBe('CA: 2025-2026 Regular Session')
  })
})
