import { describe, it, expect } from 'vitest'
import { billHtmlToText } from './billHtmlToText'

describe('billHtmlToText numeric references', () => {
  it('turns a reference above U+10FFFF into a replacement character instead of throwing', () => {
    expect(billHtmlToText('a&#1114112;b')).toBe('a�b')
    expect(billHtmlToText('a&#x110000;b')).toBe('a�b')
    expect(billHtmlToText(`a&#${'9'.repeat(400)};b`)).toBe('a�b')
    expect(billHtmlToText(`a&#x${'f'.repeat(400)};b`)).toBe('a�b')
  })

  it('decodes valid references as before', () => {
    expect(billHtmlToText('&#8212; &#x2019; &#x10FFFF;')).toBe('— ’ \u{10FFFF}')
  })
})
