import { describe, it, expect } from 'vitest'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ConfigContext, type AppConfig } from '../context/ConfigContext'
import { useDiscussionOn } from './useDiscussionOn'
import { isFilterDimensionVisible } from '../lib/filterDimensions'

const withConfig = (config: AppConfig | null) => ({ children }: { children: ReactNode }) => (
  <ConfigContext.Provider value={{ config, multiState: false, loading: false }}>{children}</ConfigContext.Provider>
)

// The operator's DISCUSSION_FEATURES setting (#1172) reaches the web as /api/config's `discussion`.
describe('useDiscussionOn', () => {
  it('is off only when the config says false, so an older API or a config still loading reads as on', () => {
    expect(renderHook(useDiscussionOn, { wrapper: withConfig(null) }).result.current).toBe(true)
    expect(renderHook(useDiscussionOn, { wrapper: withConfig({ states: [] }) }).result.current).toBe(true)
    expect(renderHook(useDiscussionOn, { wrapper: withConfig({ states: [], discussion: true }) }).result.current).toBe(true)
    expect(renderHook(useDiscussionOn, { wrapper: withConfig({ states: [], discussion: false }) }).result.current).toBe(false)
  })
})

describe('Not yet voted', () => {
  const ctx = { uniqueStates: ['RI'], isAdmin: false, isMultiState: false, hasDrafts: false, draftsActive: false, newMatchesActive: false }
  it('is offered unless discussion is off', () => {
    expect(isFilterDimensionVisible('unvoted', ctx)).toBe(true)
    expect(isFilterDimensionVisible('unvoted', { ...ctx, discussionOn: true })).toBe(true)
    expect(isFilterDimensionVisible('unvoted', { ...ctx, discussionOn: false })).toBe(false)
  })
})
