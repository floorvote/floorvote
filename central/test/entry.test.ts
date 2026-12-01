// Central's entry file has a provider-neutral name, src/index.ts (#393). The
// LegiScan-named entry alias was removed in #627.
import { describe, expect, it } from 'vitest'
import * as neutral from '../src/index'

describe('central entry file', () => {
  it('exports the worker, its entrypoints, and the app from src/index.ts', () => {
    expect(Object.keys(neutral)).toEqual(expect.arrayContaining(['default', 'app', 'TenantApi', 'StatsApi']))
  })
})
