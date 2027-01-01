// Backlinks (#1345): the comments that quote a comment, worked out from the loaded comments.
import { describe, it, expect } from 'vitest'
import { replyBacklinks } from './replyBacklinks'

const quote = (id: string) => `<blockquote data-comment-id="${id}"><p>q</p></blockquote><p>answer</p>`
const c = (id: string, userId: string, userName: string, content: string) => ({ id, userId, userName, content })

const original = c('o1', 'u1', 'Aaron Greer', '<p>Notice should be thirty days.</p>')

describe('replyBacklinks', () => {
  it('lists three repliers in posted order', () => {
    const map = replyBacklinks([
      original,
      c('r1', 'u2', 'Karen Waters', quote('o1')),
      c('r2', 'u3', 'Devon Clarke', quote('o1')),
      c('r3', 'u4', 'Mina Okafor', quote('o1')),
    ])
    expect(map.get('o1')).toEqual([
      { commentId: 'r1', userId: 'u2', userName: 'Karen Waters' },
      { commentId: 'r2', userId: 'u3', userName: 'Devon Clarke' },
      { commentId: 'r3', userId: 'u4', userName: 'Mina Okafor' },
    ])
  })

  it('lists a person who replied twice once, linking to their latest reply', () => {
    const map = replyBacklinks([
      original,
      c('r1', 'u2', 'Karen Waters', quote('o1')),
      c('r2', 'u3', 'Devon Clarke', quote('o1')),
      c('r3', 'u2', 'Karen Waters', quote('o1')),
    ])
    expect(map.get('o1')!.map(b => [b.userName, b.commentId])).toEqual([['Devon Clarke', 'r2'], ['Karen Waters', 'r3']])
  })

  it('lists a person once when one comment quotes the original twice', () => {
    const map = replyBacklinks([original, c('r1', 'u2', 'Karen Waters', quote('o1') + quote('o1'))])
    expect(map.get('o1')).toHaveLength(1)
  })

  it('still produces a backlink for a reply directly below its original', () => {
    const map = replyBacklinks([original, c('r1', 'u2', 'Karen Waters', quote('o1'))])
    expect(map.get('o1')!.map(b => b.commentId)).toEqual(['r1'])
  })

  it('lists the author when they quote their own comment', () => {
    const map = replyBacklinks([original, c('r1', 'u1', 'Aaron Greer', quote('o1'))])
    expect(map.get('o1')).toEqual([{ commentId: 'r1', userId: 'u1', userName: 'Aaron Greer' }])
  })

  it('links a comment quoted from a companion bill (same list, other bill)', () => {
    const companion = { ...c('co1', 'u5', 'Priya Nair', '<p>On the companion.</p>'), billId: '43' }
    const map = replyBacklinks([companion, { ...c('r1', 'u2', 'Karen Waters', quote('co1')), billId: '42' }])
    expect(map.get('co1')!.map(b => b.commentId)).toEqual(['r1'])
  })

  it('gives each quoted comment its own list when one comment quotes two', () => {
    const second = c('o2', 'u3', 'Devon Clarke', '<p>Ten days.</p>')
    const map = replyBacklinks([original, second, c('r1', 'u2', 'Karen Waters', quote('o1') + quote('o2'))])
    expect(map.get('o1')!.map(b => b.commentId)).toEqual(['r1'])
    expect(map.get('o2')!.map(b => b.commentId)).toEqual(['r1'])
  })

  it('has no entry for a comment nobody quoted, and ignores a quote of a comment not loaded', () => {
    const map = replyBacklinks([original, c('r1', 'u2', 'Karen Waters', quote('gone'))])
    expect(map.has('o1')).toBe(false)
    expect(map.has('r1')).toBe(false)
  })

  it('ignores a plain blockquote and a data-comment-id on any other tag', () => {
    const map = replyBacklinks([
      original,
      c('r1', 'u2', 'Karen Waters', '<blockquote><p>typed</p></blockquote>'),
      c('r2', 'u3', 'Devon Clarke', '<p data-comment-id="o1">x</p>'),
    ])
    expect(map.size).toBe(0)
  })

  it('handles plain-text (non-HTML) comments', () => {
    expect(replyBacklinks([original, c('r1', 'u2', 'Karen Waters', 'just words')]).size).toBe(0)
  })
})
