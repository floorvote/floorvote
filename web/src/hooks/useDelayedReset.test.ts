import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useDelayedReset } from './useDelayedReset'

describe('useDelayedReset', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('runs the callback after the delay', () => {
    const fn = vi.fn()
    const { result } = renderHook(() => useDelayedReset())
    result.current('saved', fn, 5000)
    vi.advanceTimersByTime(4999)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fn).toHaveBeenCalledTimes(1)
  })

  it('never runs the callback after unmount', () => {
    const fn = vi.fn()
    const { result, unmount } = renderHook(() => useDelayedReset())
    result.current('saved', fn, 5000)
    unmount()
    vi.advanceTimersByTime(10_000)
    expect(fn).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('restarts the countdown on a repeat schedule with the same key', () => {
    const first = vi.fn()
    const second = vi.fn()
    const { result } = renderHook(() => useDelayedReset())
    result.current('saved', first, 5000)
    vi.advanceTimersByTime(3000)
    result.current('saved', second, 5000)
    vi.advanceTimersByTime(3000)
    expect(first).not.toHaveBeenCalled()
    expect(second).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2000)
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('keeps different keys independent', () => {
    const a = vi.fn()
    const b = vi.fn()
    const { result } = renderHook(() => useDelayedReset())
    result.current('a', a, 1000)
    result.current('b', b, 2000)
    vi.advanceTimersByTime(1000)
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })
})
