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
