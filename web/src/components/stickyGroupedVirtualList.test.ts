import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import { computeStickyPushOffset, computeRowOffsets, activeStickyIndexAt, useStickyGroupedVirtualList } from './stickyGroupedVirtualList'
import type { StickyVirtualRow, StickyVirtualGroup } from './stickyGroupedVirtualList'

describe('computeStickyPushOffset', () => {
  const HEADER_HEIGHT = 24

  it('is 0 when the pinned header has not reached its pinning point yet', () => {
    expect(computeStickyPushOffset({
      scrollOffset: 0,
      pinnedHeaderTop: 40, // header hasn't scrolled up to the top yet
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: 200,
    })).toBe(0)
  })

  it('is 0 when there is no next header to push it out', () => {
    expect(computeStickyPushOffset({
      scrollOffset: 500,
      pinnedHeaderTop: 40,
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: undefined,
    })).toBe(0)
  })

  it('is 0 while the next header is further away than the pinned header\'s own height', () => {
    // nextHeaderTop - scrollOffset = 300 - 100 = 200, which is >= 24 (not close yet)
    expect(computeStickyPushOffset({
      scrollOffset: 100,
      pinnedHeaderTop: 40,
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: 300,
    })).toBe(0)
  })

  it('ramps up as the next header arrives within the pinned header\'s height', () => {
    // distance = nextHeaderTop - scrollOffset = 210 - 200 = 10; offset = 24 - 10 = 14
    expect(computeStickyPushOffset({
      scrollOffset: 200,
      pinnedHeaderTop: 40,
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: 210,
    })).toBe(14)
  })

  it('is fully displaced (offset === height) the instant the next header reaches the top', () => {
    expect(computeStickyPushOffset({
      scrollOffset: 200,
      pinnedHeaderTop: 40,
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: 200,
    })).toBe(HEADER_HEIGHT)
  })

  it('the offset itself never goes negative (clamped, not merely "small")', () => {
    // distance = nextHeaderTop - scrollOffset = 300 - 100 = 200 >= height -> 0,
    // not a negative "already past" value.
    expect(computeStickyPushOffset({
      scrollOffset: 100,
      pinnedHeaderTop: 40,
      pinnedHeaderHeight: HEADER_HEIGHT,
      nextHeaderTop: 300,
    })).toBeGreaterThanOrEqual(0)
  })
})

describe('computeRowOffsets', () => {
  it('computes cumulative offsets from fixed per-type row heights', () => {
    const rows: StickyVirtualRow[] = [
      { type: 'header', key: 'h1', label: 'NJ' },
      { type: 'option', key: 'o1', value: 'a', label: 'A' },
      { type: 'option', key: 'o2', value: 'b', label: 'B' },
      { type: 'header', key: 'h2', label: 'UT' },
      { type: 'option', key: 'o3', value: 'c', label: 'C' },
    ]
    expect(computeRowOffsets(rows, 24, 32)).toEqual([0, 24, 56, 88, 112])
  })

  it('returns an empty array for no rows', () => {
    expect(computeRowOffsets([], 24, 32)).toEqual([])
  })
})

describe('activeStickyIndexAt', () => {
  // Rows: 0 option, 1 option, 2 header (Met in), 3 option, 4 header, 5 option
  const sticky = [2, 4]

  it('is -1 while the first visible row is above the first heading (a headless group leads)', () => {
    expect(activeStickyIndexAt(sticky, 0)).toBe(-1)
    expect(activeStickyIndexAt(sticky, 1)).toBe(-1)
  })

  it('pins the heading once the list reaches or passes it', () => {
    expect(activeStickyIndexAt(sticky, 2)).toBe(2)
    expect(activeStickyIndexAt(sticky, 3)).toBe(2)
    expect(activeStickyIndexAt(sticky, 5)).toBe(4)
  })

  it('pins the first heading from the very top when it is row 0 (the Subject menu)', () => {
    expect(activeStickyIndexAt([0, 3], 0)).toBe(0)
    expect(activeStickyIndexAt([0, 3], 2)).toBe(0)
  })

  it('is -1 with no headings', () => {
    expect(activeStickyIndexAt([], 0)).toBe(-1)
  })
})

describe('useStickyGroupedVirtualList', () => {
  const opt = (value: string) => ({ value, label: value, count: 1 })
  function setup(groups: StickyVirtualGroup[], scrollTop = 0) {
    const el = document.createElement('div')
    Object.defineProperty(el, 'clientHeight', { value: 200 })
    Object.defineProperty(el, 'offsetHeight', { value: 200 })
    el.scrollTop = scrollTop
    return renderHook(() => useStickyGroupedVirtualList({ groups, headerHeight: 20, optionHeight: 20, getScrollElement: () => el }))
  }

  it('keeps a lone heading beside a headless group', () => {
    const { result } = setup([
      { key: 'status', heading: null, options: [opt('a')] },
      { key: 'years', heading: 'Met in', options: [opt('2026'), opt('2025')] },
    ])
    expect(result.current.rows.map(r => r.type)).toEqual(['option', 'header', 'option', 'option'])
  })

  it('draws no heading for a single headed group', () => {
    const { result } = setup([{ key: 'a', heading: 'A', options: [opt('a1')] }])
    expect(result.current.rows.map(r => r.type)).toEqual(['option'])
  })
})
