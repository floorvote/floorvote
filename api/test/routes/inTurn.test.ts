import { describe, it, expect } from 'vitest'
import { inTurn } from '../../src/routes/billsApi/facetCounts'

describe('inTurn', () => {
  it('never lets more than max runs through at once, including one that arrives as a place frees, and runs them all', async () => {
    const gate = inTurn(2)
    let now = 0
    let most = 0
    const done: number[] = []
    const run = (i: number, ms: number) => gate(async () => {
      most = Math.max(most, ++now)
      await new Promise(r => setTimeout(r, ms))
      now--
      done.push(i)
      // A caller arriving just as this place is handed on must wait its turn too.
      if (i === 0) void late.push(run(99, 1))
      return i
    })
    const late: Promise<number>[] = []
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => run(i, 1 + (i % 3))))
    await Promise.all(late)
    expect(results).toEqual([0, 1, 2, 3, 4, 5, 6, 7])
    expect(done).toHaveLength(9)
    expect(most).toBe(2)
  })

  it('hands its place on when a run throws', async () => {
    const gate = inTurn(1)
    await expect(gate(async () => { throw new Error('boom') })).rejects.toThrow('boom')
    expect(await gate(async () => 'next')).toBe('next')
  })
})
