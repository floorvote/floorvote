import { describe, it, expect } from 'vitest'
import { threadItems } from './threadItems'
import type { ThreadLine } from './groupingLine'

const line = (key: string): ThreadLine => ({ kind: 'change', key, event: { id: key } as never })
const c = (id: string) => ({ id })
const shape = (items: ReturnType<typeof threadItems<{ id: string }>>) =>
  items.map(i => (i.kind === 'comment' ? i.comment.id : i.lines.map(l => l.key).join('+')))

describe('threadItems', () => {
  it('is empty for an empty thread', () => {
    expect(threadItems([], { before: new Map(), after: [] })).toEqual([])
  })

  it('lists comments alone in order', () => {
    expect(shape(threadItems([c('a'), c('b')], { before: new Map(), after: [] }))).toEqual(['a', 'b'])
  })

  it('puts a comment\'s leading lines before it as one activity item', () => {
    const items = threadItems([c('a'), c('b')], { before: new Map([['b', [line('x')]]]), after: [] })
    expect(shape(items)).toEqual(['a', 'x', 'b'])
    expect(items[1].kind).toBe('activity')
  })

  it('groups consecutive lines into one activity item', () => {
    const items = threadItems([c('a'), c('b')], { before: new Map([['b', [line('x'), line('y'), line('z')]]]), after: [] })
    expect(shape(items)).toEqual(['a', 'x+y+z', 'b'])
  })

  it('puts activity before the first comment and after the last', () => {
    const items = threadItems([c('a')], { before: new Map([['a', [line('x')]]]), after: [line('y'), line('z')] })
    expect(shape(items)).toEqual(['x', 'a', 'y+z'])
  })

  it('is one activity item for a thread of only activity', () => {
    expect(shape(threadItems([], { before: new Map(), after: [line('x'), line('y')] }))).toEqual(['x+y'])
  })

  it('ignores an empty run', () => {
    expect(shape(threadItems([c('a')], { before: new Map([['a', []]]), after: [] }))).toEqual(['a'])
  })
})
