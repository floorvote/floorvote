import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useGroupsOrderedAtOpen } from './useGroupsOrderedAtOpen'

type Opt = { value: string; label: string; count: number }
type G = { state: string; options: Opt[] }
const opt = (name: string, count: number): Opt => ({ value: `XX:${name}`, label: name, count })
const labels = (groups: G[]) => groups.flatMap(g => g.options.map(o => o.label))

function setup(initial: { open: boolean; groups: G[]; picked: string[] }) {
  return renderHook(p => useGroupsOrderedAtOpen(p.open, p.groups, p.picked), { initialProps: initial })
}

describe('useGroupsOrderedAtOpen', () => {
  const before: G[] = [{ state: 'XX', options: [opt('Budget', 3), opt('Energy', 40), opt('Roads', 20), opt('Water', 10)] }]

  it('lists picked options first, then the rest by count, while closed', () => {
    const { result } = setup({ open: false, groups: before, picked: ['XX:Budget'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Roads', 'Water'])
  })

  it('moves no row when a pick changes the counts while the list is open', () => {
    // Picking Energy refetches the counts. Under "match any" a pick widens the bill set, so the counts change, and Energy's drops below the rest.
    const { result, rerender } = setup({ open: true, groups: before, picked: ['XX:Budget'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Roads', 'Water'])
    const after: G[] = [{ state: 'XX', options: [opt('Budget', 3), opt('Energy', 2), opt('Roads', 25), opt('Water', 30)] }]
    rerender({ open: true, groups: after, picked: ['XX:Budget', 'XX:Energy'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Roads', 'Water'])
    // The counts shown are the live ones.
    expect(result.current[0].options.map(o => o.count)).toEqual([3, 2, 25, 30])
  })

  it('puts the new pick with the other picked options the next time the list opens', () => {
    const { result, rerender } = setup({ open: true, groups: before, picked: ['XX:Budget'] })
    const after: G[] = [{ state: 'XX', options: [opt('Budget', 3), opt('Energy', 2), opt('Roads', 25), opt('Water', 30)] }]
    rerender({ open: true, groups: after, picked: ['XX:Budget', 'XX:Energy'] })
    rerender({ open: false, groups: after, picked: ['XX:Budget', 'XX:Energy'] })
    rerender({ open: true, groups: after, picked: ['XX:Budget', 'XX:Energy'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Water', 'Roads'])
  })

  it('moves no row when counts arrive late while the list is open', () => {
    const { result, rerender } = setup({ open: true, groups: before, picked: [] })
    const late: G[] = [{ state: 'XX', options: [opt('Budget', 50), opt('Energy', 1), opt('Roads', 20), opt('Water', 10)] }]
    rerender({ open: true, groups: late, picked: [] })
    expect(labels(result.current)).toEqual(['Energy', 'Roads', 'Water', 'Budget'])
  })

  it('places options that first appear while open after the ones it opened with, in count order', () => {
    const { result, rerender } = setup({ open: true, groups: before, picked: [] })
    const more: G[] = [{ state: 'XX', options: [...before[0].options, opt('Parks', 5), opt('Ports', 7)] }]
    rerender({ open: true, groups: more, picked: [] })
    expect(labels(result.current)).toEqual(['Energy', 'Roads', 'Water', 'Budget', 'Ports', 'Parks'])
  })

  it('keeps an option picked at open in place, at 0, when it leaves the counts', () => {
    const { result, rerender } = setup({ open: true, groups: before, picked: ['XX:Water'] })
    const gone: G[] = [{ state: 'XX', options: [opt('Budget', 3), opt('Energy', 40), opt('Roads', 20)] }]
    rerender({ open: true, groups: gone, picked: [] })
    expect(labels(result.current)).toEqual(['Water', 'Energy', 'Roads', 'Budget'])
    expect(result.current[0].options[0].count).toBe(0)
  })

  it('keeps states in alphabetical order with each state frozen on its own', () => {
    const two: G[] = [
      { state: 'YY', options: [{ value: 'YY:A', label: 'A', count: 1 }, { value: 'YY:B', label: 'B', count: 9 }] },
      { state: 'XX', options: [opt('Roads', 2), opt('Water', 8)] },
    ]
    const { result, rerender } = setup({ open: true, groups: two, picked: [] })
    expect(labels(result.current)).toEqual(['Water', 'Roads', 'B', 'A'])
    const flipped: G[] = [
      { state: 'YY', options: [{ value: 'YY:A', label: 'A', count: 20 }, { value: 'YY:B', label: 'B', count: 0 }] },
      { state: 'XX', options: [opt('Roads', 30), opt('Water', 1)] },
    ]
    rerender({ open: true, groups: flipped, picked: [] })
    expect(labels(result.current)).toEqual(['Water', 'Roads', 'B', 'A'])
  })

  it('fixes the order when the options first load after the list opened empty', () => {
    const { result, rerender } = setup({ open: true, groups: [], picked: ['XX:Budget'] })
    expect(result.current).toEqual([])
    rerender({ open: true, groups: before, picked: ['XX:Budget'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Roads', 'Water'])
    const after: G[] = [{ state: 'XX', options: [opt('Budget', 3), opt('Energy', 2), opt('Roads', 25), opt('Water', 30)] }]
    rerender({ open: true, groups: after, picked: ['XX:Budget', 'XX:Energy'] })
    expect(labels(result.current)).toEqual(['Budget', 'Energy', 'Roads', 'Water'])
  })

  it('keeps a pick made before the options loaded out of the picked rows until the next open', () => {
    const { result, rerender } = setup({ open: true, groups: [], picked: [] })
    rerender({ open: true, groups: before, picked: ['XX:Water'] })
    expect(labels(result.current)).toEqual(['Energy', 'Roads', 'Water', 'Budget'])
  })
})
