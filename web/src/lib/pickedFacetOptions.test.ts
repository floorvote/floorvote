import { describe, it, expect } from 'vitest'
import { subjectGroupsOf, yearKeysOf } from './pickedFacetOptions'

// The Subject and Session year filters list the facets' counts, and keep a picked value that the counts leave out at
// zero, so it can be unpicked (#1206), as the Committee filter does.

describe('subjectGroupsOf', () => {
  it('groups subjects by state, each state\'s by count and then by name', () => {
    const groups = subjectGroupsOf({ 'TX:Roads': 2, 'CA:Water': 5, 'TX:Bridges': 2, 'TX:Parks': 9 })
    expect(groups.map(g => g.state)).toEqual(['CA', 'TX'])
    expect(groups[1].options.map(o => o.label)).toEqual(['Parks', 'Bridges', 'Roads'])
  })

  it('keeps a picked subject that no bill carries at zero, checked-able, under its own state', () => {
    const groups = subjectGroupsOf({ 'TX:Roads': 3 }, ['CA:Water', 'TX:Parks'])
    expect(groups.map(g => g.state)).toEqual(['CA', 'TX'])
    expect(groups[0].options).toEqual([{ value: 'CA:Water', label: 'Water', count: 0 }])
    expect(groups[1].options).toEqual([
      { value: 'TX:Parks', label: 'Parks', count: 0 },
      { value: 'TX:Roads', label: 'Roads', count: 3 },
    ])
  })

  it('keeps every picked subject when the counts are empty', () => {
    const picked = ['CA:Water', 'CA:Air', 'TX:Parks']
    const groups = subjectGroupsOf({}, picked)
    expect(groups.flatMap(g => g.options.map(o => o.value)).sort()).toEqual([...picked].sort())
    expect(groups.every(g => g.options.every(o => o.count === 0))).toBe(true)
  })

  it('shows a picked subject with the count the facets give it, not zero', () => {
    const [ca] = subjectGroupsOf({ 'CA:Water': 4 }, ['CA:Water'])
    expect(ca.options).toEqual([{ value: 'CA:Water', label: 'Water', count: 4 }])
  })

  it('lists only the counted and the picked subjects, and nothing else', () => {
    expect(subjectGroupsOf({ 'CA:Water': 1 }, ['TX:Parks'])).toEqual([
      { state: 'CA', options: [{ value: 'CA:Water', label: 'Water', count: 1 }] },
      { state: 'TX', options: [{ value: 'TX:Parks', label: 'Parks', count: 0 }] },
    ])
  })

  it('keeps a colon inside the label and ignores a value with no state', () => {
    const groups = subjectGroupsOf({ 'nostate': 3 }, ['CA:Water: Quality', ':bad'])
    expect(groups).toEqual([{ state: 'CA', options: [{ value: 'CA:Water: Quality', label: 'Water: Quality', count: 0 }] }])
  })

  it('treats no counts as an empty list', () => {
    expect(subjectGroupsOf(undefined, [])).toEqual([])
  })
})

describe('subjectGroupsOf — picked subjects first', () => {
  const labels = (state: string, groups: ReturnType<typeof subjectGroupsOf>) => groups.find(g => g.state === state)!.options.map(o => o.label)

  it('sorts a picked subject with no bills first in its state', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 5, 'RI:Parks': 2 }, ['RI:Water'])
    expect(labels('RI', groups)).toEqual(['Water', 'Roads', 'Parks'])
  })

  it('sorts several picked subjects among themselves by count and then by name', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 9, 'RI:Bridges': 3, 'RI:Parks': 3, 'RI:Air': 50 }, ['RI:Roads', 'RI:Parks', 'RI:Bridges', 'RI:Water'])
    expect(labels('RI', groups)).toEqual(['Roads', 'Bridges', 'Parks', 'Water', 'Air'])
  })

  it('sorts a picked subject with a high count first, ahead of larger unpicked ones', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 100, 'RI:Parks': 1 }, ['RI:Parks'])
    expect(labels('RI', groups)).toEqual(['Parks', 'Roads'])
  })

  it('keeps the unpicked subjects in count-then-name order after the picked ones', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 2, 'RI:Air': 2, 'RI:Parks': 9, 'RI:Water': 1 }, ['RI:Water'])
    expect(labels('RI', groups)).toEqual(['Water', 'Parks', 'Air', 'Roads'])
  })

  it('gives today\'s order when nothing is picked', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 2, 'RI:Air': 2, 'RI:Parks': 9 }, [])
    expect(labels('RI', groups)).toEqual(['Parks', 'Air', 'Roads'])
  })

  it('does not let a picked subject from another state change this state\'s order', () => {
    const groups = subjectGroupsOf({ 'RI:Roads': 2, 'RI:Parks': 9, 'VT:Roads': 1 }, ['VT:Roads'])
    expect(groups.map(g => g.state)).toEqual(['RI', 'VT'])
    expect(labels('RI', groups)).toEqual(['Parks', 'Roads'])
  })
})

describe('yearKeysOf', () => {
  it('lists the years with bills, most recent first', () => {
    expect(yearKeysOf({ 2024: 3, 2026: 1, 2025: 2 })).toEqual(['2026', '2025', '2024'])
  })

  it('keeps a picked year that no bill has, in order', () => {
    expect(yearKeysOf({ 2025: 2 }, [2026, 2024])).toEqual(['2026', '2025', '2024'])
  })

  it('keeps every picked year when the counts are empty', () => {
    expect(yearKeysOf({}, [2025])).toEqual(['2025'])
  })

  it('does not list a year twice', () => {
    expect(yearKeysOf({ 2025: 2 }, [2025])).toEqual(['2025'])
  })

  it('leaves out an unpicked year with no bills, and years that are not positive numbers', () => {
    expect(yearKeysOf({ 0: 1, abc: 2, 2025: 1 }, [-1])).toEqual(['2025'])
  })
})
