import { describe, it, expect } from 'vitest'
import { sessionDivider } from './sessionDivider'

// The divider row between current and past bills (#1331): where it goes, and what it says.
const cur = (id: string) => ({ id, sessionCurrent: true as boolean | null, isDraft: false })
const past = (id: string) => ({ id, sessionCurrent: false as boolean | null, isDraft: false })

describe('sessionDivider', () => {
  const list = [cur('a'), cur('b'), past('c'), past('d')]

  it('sits before the first past bill in the default order, naming the block below', () => {
    expect(sessionDivider(list, 'default', 'asc')).toEqual({ index: 2, label: 'Past sessions' })
  })

  it('is the same in the default order whatever the URL direction says', () => {
    expect(sessionDivider(list, 'default', 'desc')).toEqual({ index: 2, label: 'Past sessions' })
  })

  it('sits before the first past bill when the Session column is descending', () => {
    expect(sessionDivider(list, 'year', 'desc')).toEqual({ index: 2, label: 'Past sessions' })
    expect(sessionDivider(list, 'session', 'desc')).toEqual({ index: 2, label: 'Past sessions' })
  })

  it('sits before the first current bill, labeled Current sessions, when the Session column is ascending', () => {
    expect(sessionDivider([past('c'), past('d'), cur('a'), cur('b')], 'year', 'asc')).toEqual({ index: 2, label: 'Current sessions' })
  })

  it('is absent in every other sort', () => {
    expect(sessionDivider(list, 'default', 'desc')).not.toBeNull() // the same list does divide when session leads
    for (const col of ['priority', 'position', 'relevance', 'lastAction', 'status', 'bill'] as const) {
      expect(sessionDivider(list, col, 'desc')).toBeNull()
      expect(sessionDivider(list, col, 'asc')).toBeNull()
    }
  })

  it('is absent when every bill is on one side', () => {
    expect(sessionDivider([cur('a'), past('b')], 'default', 'asc')).not.toBeNull() // a mixed list does divide
    expect(sessionDivider([cur('a'), cur('b')], 'default', 'asc')).toBeNull()
    expect(sessionDivider([past('a'), past('b')], 'default', 'asc')).toBeNull()
    expect(sessionDivider([past('a'), past('b')], 'year', 'asc')).toBeNull()
    expect(sessionDivider([], 'default', 'asc')).toBeNull()
  })

  it('counts drafts and unknown sessions with the current bills', () => {
    const draft = { id: 'x', sessionCurrent: false as boolean | null, isDraft: true }
    const unknown = { id: 'y', sessionCurrent: null as boolean | null, isDraft: false }
    expect(sessionDivider([cur('a'), draft, unknown, past('c')], 'default', 'asc')).toEqual({ index: 3, label: 'Past sessions' })
    expect(sessionDivider([draft, unknown, cur('a')], 'default', 'asc')).toBeNull()
  })

  it('appears once even when the loaded pages hold the boundary and more past bills after it', () => {
    const pageOne = [cur('a'), cur('b'), cur('c')]
    const pageTwo = [past('d'), past('e'), past('f')]
    expect(sessionDivider([...pageOne, ...pageTwo], 'default', 'asc')).toEqual({ index: 3, label: 'Past sessions' })
    // Only the first page loaded: no past bill yet, no divider.
    expect(sessionDivider(pageOne, 'default', 'asc')).toBeNull()
  })
})
