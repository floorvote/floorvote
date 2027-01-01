import { describe, it, expect, beforeEach } from 'vitest'
import { commentQuoteParagraphs, replyQuoteFor } from './replyQuote'

const mention = (id: string, label: string) =>
  `<span data-type="mention" data-id="user:${id}" data-label="${label}">@${label}</span>`

describe('commentQuoteParagraphs', () => {
  it('is one paragraph per block of the comment, as plain text', () => {
    expect(commentQuoteParagraphs('<p>First point.</p><p>Second <strong>point</strong>.</p>'))
      .toEqual(['First point.', 'Second point.'])
  })

  it('turns list items into paragraphs', () => {
    expect(commentQuoteParagraphs('<p>Needs:</p><ul><li>notice</li><li>a hearing</li></ul>'))
      .toEqual(['Needs:', 'notice', 'a hearing'])
  })

  it('counts each item of the editor\'s own list shape once: <li><p>', () => {
    expect(commentQuoteParagraphs('<p>Needs:</p><ul><li><p>notice</p></li><li><p>a hearing</p></li></ul>'))
      .toEqual(['Needs:', 'notice', 'a hearing'])
  })

  it('counts a nested list once, each item with only its own text', () => {
    expect(commentQuoteParagraphs('<p>Needs:</p><ul><li><p>notice</p></li><li><p>a hearing</p><ul><li><p>nested</p></li></ul></li></ul>'))
      .toEqual(['Needs:', 'notice', 'a hearing', 'nested'])
  })

  it('takes the own text of a bare <li> that has a nested list', () => {
    expect(commentQuoteParagraphs('<ul><li>outer<ul><li>inner</li></ul></li></ul>')).toEqual(['outer', 'inner'])
  })

  it('drops a quote the comment itself contains, so quotes never nest', () => {
    const html = `<blockquote data-comment-id="c0"><p>${mention('u9', 'Sofia Marino')}</p><p>Older point.</p></blockquote><p>My answer.</p>`
    expect(commentQuoteParagraphs(html)).toEqual(['My answer.'])
  })

  it('keeps a mention as plain text, so quoting never notifies the people it names', () => {
    expect(commentQuoteParagraphs(`<p>Ask ${mention('u9', 'Sofia Marino')} about it.</p>`))
      .toEqual(['Ask @Sofia Marino about it.'])
  })

  it('skips empty paragraphs', () => {
    expect(commentQuoteParagraphs('<p>One</p><p></p><p><br></p><p>Two</p>')).toEqual(['One', 'Two'])
  })

  it('reads a markdown (non-HTML) comment as its lines', () => {
    expect(commentQuoteParagraphs('Plain text\n\nsecond paragraph')).toEqual(['Plain text', 'second paragraph'])
  })
})

describe('replyQuoteFor', () => {
  let bodyA: HTMLElement
  let bodyB: HTMLElement
  const commentA = { id: 'ca', userId: 'u1', userName: 'Aaron Greer', content: '<p>Alpha one.</p><p>Alpha two.</p>' }

  beforeEach(() => {
    document.body.innerHTML = `
      <div id="a"><p>Alpha one.</p><p>Alpha two.</p></div>
      <div id="b"><p>Beta text here.</p></div>`
    bodyA = document.getElementById('a')!
    bodyB = document.getElementById('b')!
    window.getSelection()!.removeAllRanges()
  })

  it('quotes the whole comment with no selection', () => {
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() })).toEqual({
      commentId: 'ca', author: { id: 'u1', name: 'Aaron Greer' }, paragraphs: ['Alpha one.', 'Alpha two.'],
    })
  })

  it('quotes only the selected text when it is inside this comment', () => {
    const text = bodyA.querySelector('p')!.firstChild!
    window.getSelection()!.setBaseAndExtent(text, 0, text, 5)
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() }).paragraphs).toEqual(['Alpha'])
  })

  it('splits a selection across paragraphs into paragraphs', () => {
    const [p1, p2] = Array.from(bodyA.querySelectorAll('p'))
    window.getSelection()!.setBaseAndExtent(p1.firstChild!, 6, p2.firstChild!, 5)
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() }).paragraphs)
      .toEqual(['one.', 'Alpha'])
  })

  describe('with a list in the comment', () => {
    const list = { ...commentA, content: '<p>Needs:</p><ul><li><p>notice</p></li><li><p>a hearing</p><ul><li><p>nested</p></li></ul></li></ul>' }
    const whole = ['Needs:', 'notice', 'a hearing', 'nested']

    beforeEach(() => {
      document.body.innerHTML = '<div id="a"><p>Needs:</p><ul><li><p>notice</p></li><li><p>a hearing</p><ul><li><p>nested</p></li></ul></li></ul></div>'
      bodyA = document.getElementById('a')!
    })

    it('quotes the whole comment once per item', () => {
      expect(replyQuoteFor({ comment: list, body: bodyA, selection: window.getSelection() }).paragraphs).toEqual(whole)
    })

    it('quotes a selection across a flat list once per item', () => {
      const ps = bodyA.querySelectorAll('p')
      window.getSelection()!.setBaseAndExtent(ps[0].firstChild!, 0, ps[2].firstChild!, 3)
      expect(replyQuoteFor({ comment: list, body: bodyA, selection: window.getSelection() }).paragraphs)
        .toEqual(['Needs:', 'notice', 'a h'])
    })

    it('quotes a selection across a nested list once per item, with no item\'s text repeated', () => {
      const ps = bodyA.querySelectorAll('p')
      window.getSelection()!.setBaseAndExtent(ps[1].firstChild!, 0, ps[3].firstChild!, 6)
      expect(replyQuoteFor({ comment: list, body: bodyA, selection: window.getSelection() }).paragraphs)
        .toEqual(['notice', 'a hearing', 'nested'])
    })

    it('quotes a selection over the whole list element once per item', () => {
      window.getSelection()!.selectAllChildren(bodyA.querySelector('ul')!)
      expect(replyQuoteFor({ comment: list, body: bodyA, selection: window.getSelection() }).paragraphs)
        .toEqual(['notice', 'a hearing', 'nested'])
    })
  })

  it('quotes the whole comment when the selection is entirely inside a quote the comment contains', () => {
    document.body.innerHTML = '<div id="a"><blockquote data-comment-id="c0"><p>Older point.</p></blockquote><p>My answer.</p></div>'
    bodyA = document.getElementById('a')!
    const inside = bodyA.querySelector('blockquote p')!.firstChild!
    window.getSelection()!.setBaseAndExtent(inside, 0, inside, 5)
    const c = { ...commentA, content: '<blockquote data-comment-id="c0"><p>Older point.</p></blockquote><p>My answer.</p>' }
    expect(replyQuoteFor({ comment: c, body: bodyA, selection: window.getSelection() }).paragraphs).toEqual(['My answer.'])
  })

  it('quotes the whole comment when the selection is in a different comment', () => {
    const text = bodyB.querySelector('p')!.firstChild!
    window.getSelection()!.setBaseAndExtent(text, 0, text, 4)
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() }).paragraphs)
      .toEqual(['Alpha one.', 'Alpha two.'])
  })

  it('quotes the whole comment when the selection spans this comment and another', () => {
    window.getSelection()!.setBaseAndExtent(bodyA.querySelector('p')!.firstChild!, 0, bodyB.querySelector('p')!.firstChild!, 4)
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() }).paragraphs)
      .toEqual(['Alpha one.', 'Alpha two.'])
  })

  it('quotes the whole comment when the selection is only whitespace', () => {
    document.body.innerHTML = '<div id="a"><p>Alpha one.</p> <p>Alpha two.</p></div>'
    bodyA = document.getElementById('a')!
    window.getSelection()!.setBaseAndExtent(bodyA.childNodes[1], 0, bodyA.childNodes[1], 1)
    expect(replyQuoteFor({ comment: commentA, body: bodyA, selection: window.getSelection() }).paragraphs)
      .toEqual(['Alpha one.', 'Alpha two.'])
  })

  it('quotes the whole comment when the comment body is not on the page', () => {
    expect(replyQuoteFor({ comment: commentA, body: null, selection: null }).paragraphs).toEqual(['Alpha one.', 'Alpha two.'])
  })
})

// A comment holding a bill quote (#1347): the reply keeps the bill quote, which
// a posted reply quote shows as a chip, and still drops a reply quote it holds.
describe('commentQuoteParagraphs, bill quotes', () => {
  const billQuote = '<blockquote data-doc-id="9001" data-start="120" data-end="188" data-bill="HB 204" data-version="Introduced"><p>HB 204, Introduced</p><p>Each county shall have a drop box.</p></blockquote>'
  const kept = { billQuote: { docId: '9001', start: 120, end: 188, bill: 'HB 204', version: 'Introduced', text: 'Each county shall have a drop box.' } }

  it('keeps a bill quote, in its place, as a bill quote rather than text', () => {
    expect(commentQuoteParagraphs(`<p>Look here:</p>${billQuote}<p>This worries me.</p>`))
      .toEqual(['Look here:', kept, 'This worries me.'])
  })

  it('drops a reply quote and keeps a bill quote', () => {
    const html = `<blockquote data-comment-id="c0"><p>${mention('u9', 'Sofia Marino')}</p><p>Older point.</p></blockquote>${billQuote}<p>Mine.</p>`
    expect(commentQuoteParagraphs(html)).toEqual([kept, 'Mine.'])
  })

  it('drops a bill quote inside a reply quote with the reply quote', () => {
    const html = `<blockquote data-comment-id="c0"><p>${mention('u9', 'Sofia Marino')}</p>${billQuote}</blockquote><p>Mine.</p>`
    expect(commentQuoteParagraphs(html)).toEqual(['Mine.'])
  })

  it('drops a blockquote whose bill quote attributes are not whole, as any typed quote', () => {
    expect(commentQuoteParagraphs('<blockquote data-doc-id="9001" data-start="9" data-end="1" data-bill="HB 204"><p>q</p></blockquote><p>Mine.</p>')).toEqual(['Mine.'])
  })
})
